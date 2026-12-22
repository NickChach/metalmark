import type { Expression, Node, SourceFile, VariableDeclaration } from "typescript/ast";
import {
  isCallExpression, isExportAssignment, isExpressionStatement, isIdentifier, isObjectBindingPattern,
  isImportDeclaration, isNamedImports, isObjectLiteralExpression, isPropertyAssignment, isPropertySignatureDeclaration,
  isShorthandPropertyAssignment, isStringLiteral, isTypeLiteralNode, isTypeReferenceNode, isVariableStatement,
} from "typescript/ast/is";
import { staticPropertyName, unwrapExpression, walkTypeScriptNodes } from "../../syntax/typescript-ast.ts";
import { bindingIdentifiers } from "../../syntax/typescript-binding-patterns.ts";
import { isTypeOnlyImport } from "../../syntax/typescript-imports.ts";
import { pascalCase, type VueBindings, type VueTarget } from "./vue-bindings.ts";

/** Only a static components option on the default export makes an Options API alias visible. */
export function registeredComponents(script: SourceFile, offset: number, bindings: VueBindings) {
  const registered = new Map<string, string | undefined>();
  const factories = new Set<string>();
  for (const statement of script.statements) {
    if (!isImportDeclaration(statement) || !isStringLiteral(statement.moduleSpecifier)
      || statement.moduleSpecifier.text !== "vue" || isTypeOnlyImport(statement)) continue;
    const imports = statement.importClause?.namedBindings;
    if (!imports || !isNamedImports(imports)) continue;
    for (const specifier of imports.elements) {
      if (!specifier.isTypeOnly && (specifier.propertyName ?? specifier.name).text === "defineComponent") {
        factories.add(specifier.name.text);
      }
    }
  }
  for (const statement of script.statements) {
    if (!isExportAssignment(statement) || statement.isExportEquals) continue;
    let options = unwrapExpression(statement.expression);
    if (isCallExpression(options) && isIdentifier(options.expression) && factories.has(options.expression.text)
      && options.arguments.length) options = unwrapExpression(options.arguments[0]);
    if (!isObjectLiteralExpression(options)) continue;
    for (const option of options.properties) {
      if (!("name" in option) || !staticPropertyName(option.name)) return new Map<string, string>();
      if (!isPropertyAssignment(option) || staticPropertyName(option.name)?.key !== "components") continue;
      const components = unwrapExpression(option.initializer);
      if (!isObjectLiteralExpression(components)) continue;
      for (const member of components.properties) {
        const name = "name" in member && staticPropertyName(member.name)?.key;
        if (!name) return new Map<string, string>();
        const value = isPropertyAssignment(member) ? unwrapExpression(member.initializer)
          : isShorthandPropertyAssignment(member) ? member.name : undefined;
        const target = value && isIdentifier(value) && bindings.get(offset + value.getStart(script));
        const key = pascalCase(name);
        registered.set(key, !registered.has(key) && target ? target.componentId() : undefined);
      }
    }
  }
  return registered;
}

// The mapper can move a defineProps type argument into a synthetic type alias.
// Recover the original owner from the setup declaration, keeping each inline
// member with its own destructured binding.
export function propDependencies(
  setup: SourceFile, offset: number, bindings: VueBindings, fileId: string,
  emit: (from: string, to: string, position: number) => void,
) {
  const at = (node: Node) => offset + node.getStart(setup);
  let props: VueTarget | undefined;
  function collect(expression: Expression, variable?: VariableDeclaration) {
    let call = unwrapExpression(expression);
    if (isCallExpression(call) && isIdentifier(call.expression) && call.expression.text === "withDefaults"
      && call.arguments.length) call = unwrapExpression(call.arguments[0]);
    if (!isCallExpression(call) || !isIdentifier(call.expression) || call.expression.text !== "defineProps"
      || !call.typeArguments?.length || bindings.get(at(call.expression))) return;
    const type = call.typeArguments[0];
    const pattern = variable?.name;
    if (pattern && isIdentifier(pattern)) props = bindings.get(at(pattern));
    function owners(key?: string) {
      if (!pattern) return [fileId];
      let names = [pattern];
      if (key !== undefined && isObjectBindingPattern(pattern)) {
        const explicit = pattern.elements.filter(e => !e.dotDotDotToken && staticPropertyName(e.propertyName ?? e.name)?.key === key);
        const matches = explicit.length ? explicit : pattern.elements.filter(e => e.dotDotDotToken);
        names = matches.flatMap(e => e.name ? [e.name] : []);
      }
      return names.flatMap(name => [...bindingIdentifiers(name)].flatMap(identifier => {
        const owner = bindings.get(at(identifier));
        return owner?.kind === "variable" ? [owner.id] : [];
      }));
    }
    function references(root: Node, ids: string[]) {
      walkTypeScriptNodes([root], node => {
        if (!isTypeReferenceNode(node)) return;
        const name = isIdentifier(node.typeName) ? node.typeName : node.typeName.right;
        const target = bindings.get(at(name));
        if (target && ["interface", "type-alias", "class", "enum"].includes(target.kind)) {
          for (const id of ids) emit(id, target.id, at(name));
        }
      });
    }
    if (isTypeLiteralNode(type) && pattern && isObjectBindingPattern(pattern)) {
      for (const member of type.members) {
        if (isPropertySignatureDeclaration(member)) references(member, owners(staticPropertyName(member.name)?.key));
      }
    } else references(type, owners());
  }
  for (const statement of setup.statements) {
    if (isExpressionStatement(statement)) collect(statement.expression);
    if (isVariableStatement(statement)) {
      for (const variable of statement.declarationList.declarations) {
        if (variable.initializer) collect(variable.initializer, variable);
      }
    }
  }
  return props;
}
