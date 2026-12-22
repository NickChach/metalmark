import type { Node } from "typescript/ast";
import {
  isBlock, isCallExpression, isExpressionStatement, isIdentifier, isPropertyAccessExpression, isShorthandPropertyAssignment,
  isTypeNode,
} from "typescript/ast/is";
import type { DependencyKind } from "../../../graph/dependency-graph.ts";
import type { TypeScriptProjectContext } from "../../../project/typescript-project.ts";
import { accessKinds } from "../../relationships/values/typescript-value-access.ts";
import { outerExpression, unwrapExpression, walkTypeScriptNodes } from "../../syntax/typescript-ast.ts";
import { pascalCase, type VueBindings } from "./vue-bindings.ts";
import { templateSyntax, type VueDocument } from "./vue-parser.ts";

export function templateDependencies(
  context: TypeScriptProjectContext, document: VueDocument, bindings: VueBindings,
  registered: ReadonlyMap<string, string | undefined>,
  emit: (kind: DependencyKind, to: string, offset: number) => void,
  unresolved: (offset: number) => void,
  warn: (code: string, message: string, offset: number) => void,
) {
  const { parser, template } = document;
  if (!template) return;
  const syntax = templateSyntax(parser, template);
  if (!syntax) {
    warn("VUE_UNSUPPORTED_TEMPLATE", template.lang === "html"
      ? "Metalmark could not parse the Vue template. Template dependencies may be missing."
      : `Metalmark cannot analyse Vue templates written in ${template.lang}.`, template.offset);
    return;
  }
  for (const { name, offset, local } of syntax.tags) {
    if (local) continue;
    // For a namespace component the member carries the default export binding.
    const member = offset + name.lastIndexOf(".") + 1;
    const target = bindings.get(member);
    const child = target?.kind === "component" ? target.id
      : !bindings.has(member) && registered.get(pascalCase(name));
    if (child) emit("RENDERS", child, offset);
  }

  // Parse the original expressions together in one compiler request. The mapped
  // tree resolves names but can wrap a plain value in a synthetic invocation.
  let text = "";
  const parts = syntax.expressions.map(({ directive, offset, text: expression }) => {
    const start = text.length;
    const handler = directive === "on";
    text += handler ? "{" + expression + "\n}\n" : "(" + expression + "\n);\n";
    return { start, end: text.length, delta: offset - start - 1, directive };
  });
  if (!text) return;
  using parsed = context.createSourceFile("template.ts", text);
  const source = parsed.sourceFile;
  if (source.statements.length !== parts.length) {
    warn("VUE_TEMPLATE_EXPRESSION", "Metalmark could not separate the Vue template expressions.", template.offset);
    return;
  }
  for (const [i, statement] of source.statements.entries()) {
    const { start, end, delta, directive } = parts[i];
    if (statement.getStart(source) !== start || statement.end > end) {
      warn("VUE_TEMPLATE_EXPRESSION", "Metalmark could not analyse this Vue template expression.", syntax.expressions[i].offset);
      continue;
    }
    const at = (node: Node) => node.getStart(source) + delta;
    const body = isBlock(statement) && statement.statements.length === 1 ? statement.statements[0] : statement;
    const root = isExpressionStatement(body) && unwrapExpression(body.expression);
    let rendered = false;
    walkTypeScriptNodes([statement], node => {
      if (isTypeNode(node)) return [];
      if (isCallExpression(node)) {
        const callee = unwrapExpression(node.expression);
        const name = isPropertyAccessExpression(callee) ? callee.name : callee;
        const target = isIdentifier(name) && bindings.get(at(name));
        if (target && target.allowsCall && ["function", "method", "variable", "property"].includes(target.kind)) {
          emit("CALLS", target.id, at(node));
        } else unresolved(at(node));
      }
      if (!isIdentifier(node) || !node.parent) return;
      const parent = node.parent;
      const member = isPropertyAccessExpression(parent) && parent.name === node;
      if (!member && "name" in parent && parent.name === node && !isShorthandPropertyAssignment(parent)) return;
      const target = bindings.get(at(node));
      if (!target) return;
      const value = member ? parent : node;
      const outer = outerExpression(value);
      if (outer.parent && isCallExpression(outer.parent) && outer.parent.expression === outer) return;
      if (directive === "component" && root === value && target.kind === "component") {
        rendered = true;
        emit("RENDERS", target.id, at(value));
      } else if (target.kind === "function" || target.kind === "method"
        || directive === "on" && value === root && target.isCallable()) {
        emit("REFERENCES", target.id, at(value));
      } else if (target.kind === "variable" || target.kind === "property" || target.kind === "enum-member") {
        for (const kind of accessKinds(value)) emit(kind, target.id, at(node));
        if (directive === "model" && value === root) emit("WRITES", target.id, at(node));
      }
    });
    if (directive === "component" && !rendered) {
      warn("VUE_DYNAMIC_COMPONENT", "Metalmark cannot determine which component this dynamic :is expression renders.",
        syntax.expressions[i].offset);
    }
  }
}
