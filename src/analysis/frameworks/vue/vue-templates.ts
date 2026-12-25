import { SyntaxKind, type Node } from "typescript/ast";
import {
  isAccessExpression, isBlock, isCallExpression, isExpressionStatement, isIdentifier, isNewExpression, isShorthandPropertyAssignment,
  isStringLiteralLikeNode, isTypeNode,
} from "typescript/ast/is";
import type { DependencyKind } from "../../../graph/dependency-graph.ts";
import type { TypeScriptProjectContext } from "../../../project/typescript-project.ts";
import { invocationTarget, isInvocation } from "../../relationships/calls/typescript-call-targets.ts";
import { accessKinds } from "../../relationships/values/typescript-value-access.ts";
import { outerExpression, staticMemberAccess, unwrapExpression, walkTypeScriptNodes } from "../../syntax/typescript-ast.ts";
import { pascalCase, type VueBindings, type VueTarget } from "./vue-bindings.ts";
import type { VueDocument } from "./vue-parser.ts";

export function templateDependencies(
  context: TypeScriptProjectContext, document: VueDocument, bindings: VueBindings,
  registered: ReadonlyMap<string, string | undefined>, props: VueTarget | undefined,
  emit: (kind: DependencyKind, to: string, offset: number) => void,
  unresolved: (offset: number, end: number) => void,
  dynamicImport: (offset: number, specifier?: string) => void,
  warn: (code: string, message: string, offset: number) => void,
) {
  const { syntax, template } = document;
  if (!template) return;
  if (!syntax) {
    warn("VUE_UNSUPPORTED_TEMPLATE", template.lang === "html"
      ? "Metalmark could not parse the Vue template. Template dependencies may be missing."
      : `Metalmark cannot analyse Vue templates written in ${template.lang}.`, template.offset);
    return;
  }
  for (const offset of syntax.unmapped) {
    warn("VUE_TEMPLATE_EXPRESSION", "Metalmark could not map this decoded Vue template expression.", offset);
  }
  for (const { name, offset } of syntax.tags) {
    // For a namespace component the member carries the default export binding.
    const member = offset + name.lastIndexOf(".") + 1;
    const target = bindings.get(member);
    const child = bindings.has(member) ? target?.componentId() : registered.get(pascalCase(name));
    if (child) emit("RENDERS", child, offset);
  }

  // Parse the original expressions together in one compiler request. The mapped
  // tree resolves names but can wrap a plain value in a synthetic invocation.
  let text = "";
  const parts = syntax.expressions.map(({ directive, offset, text: expression }) => {
    const start = text.length;
    // Parse binding patterns as parameters so declarations stay distinct from
    // references in default initializers and computed keys.
    if (directive === "pattern") {
      text += "(" + expression + ") => {};\n";
      return { start, end: text.length, delta: offset - start - 1, directive };
    }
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
    const at = (node: Node) => {
      const offset = node.getStart(source) + delta;
      return syntax.offsets.get(offset) ?? offset;
    };
    const body = isBlock(statement) && statement.statements.length === 1 ? statement.statements[0] : statement;
    const root = isExpressionStatement(body) && unwrapExpression(body.expression);
    let rendered = false;
    walkTypeScriptNodes([statement], node => {
      if (isTypeNode(node)) return [];
      if (isCallExpression(node) && node.expression.kind === SyntaxKind.ImportKeyword) {
        const argument = node.arguments[0];
        if (!argument) return;
        const value = unwrapExpression(argument);
        if (isStringLiteralLikeNode(value)) dynamicImport(at(value), value.text);
        else dynamicImport(at(node));
        return;
      }
      if (isInvocation(node)) {
        const callee = unwrapExpression(invocationTarget(node));
        const name = isIdentifier(callee) ? callee : staticMemberAccess(callee)?.name;
        const target = name && bindings.get(at(name));
        const kinds = isNewExpression(node) ? ["class", "variable", "property"] : ["function", "method", "variable", "property"];
        if (target?.allowsCall && kinds.includes(target.kind)) {
          emit("CALLS", target.id, at(node));
        } else {
          const last = node.end - 1 + delta;
          unresolved(at(node), (syntax.offsets.get(last) ?? last) + 1);
        }
      }
      const name = isAccessExpression(node) ? staticMemberAccess(node)?.name : isIdentifier(node) ? node : undefined;
      if (!name || !node.parent) return;
      if ("name" in node.parent && node.parent.name === node && !isShorthandPropertyAssignment(node.parent)) return;
      const target = bindings.get(at(name));
      // Vue exposes a prop directly as well as through the defineProps result.
      // Require the same declaration on both sides, even for same-named locals.
      if (isIdentifier(node) && props?.hasProperty(node.text, at(node))) {
        emit("READS", props.id, at(node));
      }
      if (!target) return;
      const outer = outerExpression(node);
      if (outer.parent && isInvocation(outer.parent) && invocationTarget(outer.parent) === outer) return;
      const child = directive === "component" && root === node && target.componentId();
      if (child) {
        rendered = true;
        emit("RENDERS", child, at(node));
      } else if (target.kind === "function" || target.kind === "method"
        || directive === "on" && node === root && target.isCallable()) {
        emit("REFERENCES", target.id, at(node));
      } else if (target.kind === "variable" || target.kind === "property" || target.kind === "enum-member") {
        for (const kind of accessKinds(node)) emit(kind, target.id, at(name));
        if (directive === "model" && node === root) emit("WRITES", target.id, at(name));
      }
    });
    if (directive === "component" && !rendered) {
      warn("VUE_DYNAMIC_COMPONENT", "Metalmark cannot determine which component this dynamic :is expression renders.",
        syntax.expressions[i].offset);
    }
  }
}
