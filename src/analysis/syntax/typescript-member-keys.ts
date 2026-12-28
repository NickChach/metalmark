import { NodeFlags, type Expression, type Node } from "typescript/ast";
import { isComputedPropertyName, isIdentifier, isVariableDeclaration } from "typescript/ast/is";
import { SymbolFlags, type Project, type Type, type Checker } from "typescript/sync";
import { staticMemberAccess, unwrapExpression } from "./typescript-ast.ts";

// Escaped symbol names are snapshot-local. No compiler allocation IDs enter declaration names.
export function memberKeys({ checker, program }: Project) {
  const keys = new Map<Expression, { key: string; name: string } | undefined>();
  function origin(expression: Expression) {
    let value = unwrapExpression(expression);
    const seen = new Set<Node>();
    while (isIdentifier(value) && !seen.has(value)) {
      seen.add(value);
      const declaration = checker.getSymbolAtLocation(value)?.valueDeclaration?.resolve();
      if (!declaration || !isVariableDeclaration(declaration) || !(declaration.parent.flags & NodeFlags.Const)
        || !declaration.initializer) break;
      value = unwrapExpression(declaration.initializer);
    }
    return value;
  }

  function identify(expression: Expression) {
    const member = staticMemberAccess(origin(expression));
    if (!member) return;
    const receiver = origin(member.receiver);
    const access = staticMemberAccess(receiver);
    if (access) {
      if (checker.getSymbolAtLocation(origin(access.receiver))?.id !== checker.resolveName("globalThis", SymbolFlags.Value)?.id) return;
    } else if (!isIdentifier(receiver)) return;
    const symbol = checker.resolveName("Symbol", SymbolFlags.Value);
    if (!symbol || checker.getSymbolAtLocation(access?.name ?? receiver)?.id !== symbol.id
      || !symbol.declarations.every(d => program.getSourceFileMetadata(d.path)?.isDefaultLibrary)) return;
    const property = checker.getPropertyOfType(checker.getTypeOfSymbol(symbol), member.key);
    if (!property?.declarations.length || !property.declarations.every(d => program.getSourceFileMetadata(d.path)?.isDefaultLibrary)) return;
    const type = checker.getTypeOfSymbol(property);
    if (type.isUniqueESSymbolType()) return { key: type.escapedName, name: member.key };
  }

  function key(expression: Expression) {
    if (!keys.has(expression)) keys.set(expression, identify(expression));
    return keys.get(expression);
  }

  function name(node: Node) {
    if (!isComputedPropertyName(node)) return;
    const symbol = key(node.expression);
    if (symbol) return "[Symbol." + symbol.name + "]";
  }
  return { key, name };
}

export function semanticProperty(checker: Checker, type: Type, key: string) {
  return key.startsWith("__@") ? checker.getPropertiesOfType(type).find(p => p.name === key)
    : checker.getPropertyOfType(type, key);
}
