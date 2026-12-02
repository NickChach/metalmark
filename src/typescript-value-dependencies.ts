import { SyntaxKind, type Node } from "typescript/ast";
import {
  isAccessExpression, isArrayLiteralExpression, isArrowFunction, isAssignmentOperator, isBinaryExpression, isBindingElement,
  isCallExpression, isConditionalExpression, isDeleteExpression, isExportAssignment, isForInStatement, isForOfStatement,
  isNewExpression, isObjectLiteralExpression, isParameterDeclaration, isPostfixUnaryExpression, isPrefixUnaryExpression,
  isPropertyAssignment, isPropertyDeclaration, isReturnStatement, isShorthandPropertyAssignment, isSpreadAssignment,
  isSpreadElement, isVariableDeclaration,
} from "typescript/ast/is";
import { type Checker, IndexKind, type Symbol, SymbolFlags, type Type } from "typescript/sync";
import type { DependencyRelationship } from "./dependency-graph.ts";
import { fileNode, type FileNode } from "./source-identity.ts";
import { isExpressionWrapper, sourceLocation } from "./typescript-ast.ts";
import { isNamespaceReference, resolveAlias } from "./typescript-bindings.ts";
import type { TypeScriptDeclarationIndex } from "./typescript-declaration-index.ts";
import { collectValueReferences, type ValueReference } from "./typescript-value-references.ts";

type AccessKind = "READS" | "WRITES";

function accessKinds(expression: Node): readonly AccessKind[] {
  for (let child = expression; child.parent; child = child.parent) {
    const parent = child.parent;
    if (isBinaryExpression(parent) && parent.left === child && isAssignmentOperator(parent.operatorToken.kind)) {
      return parent.operatorToken.kind === SyntaxKind.EqualsToken ? ["WRITES"] : ["READS", "WRITES"];
    }
    if (isAccessExpression(expression) && isDeleteExpression(parent) && parent.expression === child) return ["WRITES"];
    if ((isForInStatement(parent) || isForOfStatement(parent)) && parent.initializer === child) {
      return ["WRITES"];
    }
    if ((isPrefixUnaryExpression(parent) || isPostfixUnaryExpression(parent))
      && (parent.operator === SyntaxKind.PlusPlusToken || parent.operator === SyntaxKind.MinusMinusToken)) {
      return ["READS", "WRITES"];
    }

    // These nodes can enclose a target inside a destructuring assignment.
    if (isArrayLiteralExpression(parent) || isObjectLiteralExpression(parent)) continue;
    if (isPropertyAssignment(parent) && parent.initializer === child) continue;
    if ((isSpreadAssignment(parent) || isSpreadElement(parent) || isExpressionWrapper(parent))
      && parent.expression === child) {
      continue;
    }
    break;
  }
  return ["READS"];
}

function outerExpression(expression: Node): Node {
  let value = expression;
  while (value.parent && isExpressionWrapper(value.parent) && value.parent.expression === value) value = value.parent;
  return value;
}

function isFunctionValue(expression: Node): boolean {
  const value = outerExpression(expression);
  const parent = value.parent;
  if (!parent) return false;
  if (isShorthandPropertyAssignment(value)) return accessKinds(value)[0] === "READS";
  if (isShorthandPropertyAssignment(parent)) return parent.objectAssignmentInitializer === value;
  if (isCallExpression(parent) || isNewExpression(parent)) return parent.expression !== value;
  if (isVariableDeclaration(parent) || isParameterDeclaration(parent) || isBindingElement(parent)
    || isPropertyAssignment(parent) || isPropertyDeclaration(parent)) {
    return parent.initializer === value;
  }
  if (isBinaryExpression(parent)) {
    const operator = parent.operatorToken.kind;
    return operator === SyntaxKind.QuestionQuestionToken || operator === SyntaxKind.BarBarToken
      || (parent.right === value && (operator === SyntaxKind.AmpersandAmpersandToken || isAssignmentOperator(operator)));
  }
  if (isConditionalExpression(parent)) return parent.whenTrue === value || parent.whenFalse === value;
  return isExportAssignment(parent) || isReturnStatement(parent) || isArrayLiteralExpression(parent)
    || (isArrowFunction(parent) && parent.body === value);
}

function* bindValueReferences(references: readonly ValueReference[], checker: Checker) {
  const ordinary = references.filter(({ kind }) => kind === "name" || kind === "member");
  const bindings = ordinary.length ? checker.getSymbolAtLocation(ordinary.map(({ name }) => name)) : [];
  let position = 0;
  for (const reference of references) {
    let binding: Symbol | undefined;
    switch (reference.kind) {
      case "destructured":
        binding = checker.getPropertyOfType(checker.getTypeAtLocation(reference.pattern), reference.key);
        break;
      case "assignment-property": {
        let type: Type | undefined = checker.getTypeAtLocation(reference.source);
        for (const segment of reference.path) {
          const receiver: Type = checker.getNonNullableType(type);
          type = checker.getTypeOfPropertyOfType(receiver, String(segment));
          if (!type && typeof segment === "number") type = checker.getIndexTypeOfType(receiver, IndexKind.Number);
          if (!type) break;
        }
        if (type) binding = checker.getPropertyOfType(checker.getNonNullableType(type), reference.key);
        break;
      }
      case "shorthand":
        binding = checker.getShorthandAssignmentValueSymbol(reference.expression);
        break;
      case "name":
      case "member":
        binding = bindings[position++];
    }
    const target = resolveAlias(checker, binding);
    if (target) yield { reference, target };
  }
}

function resolveValueRelationship(
  reference: ValueReference,
  target: Symbol,
  checker: Checker,
  index: TypeScriptDeclarationIndex,
) {
  const { name, expression } = reference;
  const receiver = reference.kind === "member" ? reference.receiver : undefined;
  const destructured = reference.kind === "destructured" || reference.kind === "assignment-property";
  let kinds: readonly (AccessKind | "REFERENCES")[];
  const targetIds = new Set<string>();

  if (target.flags & SymbolFlags.EnumMember) {
    if (!destructured && !accessKinds(expression).includes("READS")) return;
    kinds = ["READS"];
    for (const handle of target.declarations) {
      const declaration = index.resolveDeclaration(handle);
      if (declaration?.symbol.kind !== "enum-member") continue;
      targetIds.add(declaration.symbol.id);
      if (declaration.enumOwner) targetIds.add(declaration.enumOwner.id);
    }
  } else if (target.flags & SymbolFlags.Function) {
    if (!destructured && !isFunctionValue(expression)) return;
    if (receiver && !isNamespaceReference(receiver, checker)) return;
    kinds = ["REFERENCES"];
    for (const handle of target.declarations) {
      const symbol = index.resolveDeclaration(handle)?.symbol;
      if (symbol?.kind === "function") targetIds.add(symbol.id);
    }
  } else if (target.flags & SymbolFlags.Class) {
    const value = outerExpression(expression);
    const access = value.parent;
    if (!access || !isAccessExpression(access) || access.expression !== value) return;
    kinds = ["READS"];
    for (const handle of target.declarations) {
      const symbol = index.resolveDeclaration(handle)?.symbol;
      if (symbol?.kind === "class") targetIds.add(symbol.id);
    }
  } else if ((receiver || destructured) && (target.flags & SymbolFlags.Property)) {
    kinds = destructured ? ["READS"] : accessKinds(expression);
    const properties = target.declarations.map(handle => index.resolveDeclaration(handle)?.symbol);
    const property = properties[0];
    if (property?.kind !== "property" || properties.some(candidate => candidate?.id !== property.id)) return;
    targetIds.add(property.id);
  } else if (target.flags & SymbolFlags.Variable) {
    if (receiver && !isNamespaceReference(receiver, checker)) return;
    kinds = accessKinds(expression);
    for (const handle of target.declarations) {
      const variable = index.resolveVariable(handle);
      if (variable) targetIds.add(variable.id);
    }
  } else {
    return;
  }
  if (!targetIds.size) return;

  const location = kinds[0] === "REFERENCES" && !destructured ? expression : name;
  return { kinds, targetIds, location };
}

export function collectTypeScriptValueRelationships(checker: Checker, index: TypeScriptDeclarationIndex) {
  const nodes: FileNode[] = [];
  const relationships: DependencyRelationship[] = [];
  for (const indexedSource of index.sourceFiles()) {
    const { source, file } = indexedSource;
    const ownerFile = fileNode(file);
    const references = collectValueReferences(indexedSource, ownerFile);
    let hasFileEdges = false;
    for (const { reference, target } of bindValueReferences(references, checker)) {
      const relationship = resolveValueRelationship(reference, target, checker, index);
      if (!relationship) continue;
      const { kinds, targetIds, location } = relationship;
      const evidence = { file, ...sourceLocation(source, location) };
      for (const { id: from } of reference.owners) {
        if (from === ownerFile.id) hasFileEdges = true;
        for (const to of targetIds) {
          for (const kind of kinds) relationships.push({ from, kind, to, evidence });
        }
      }
    }
    if (hasFileEdges) nodes.push(ownerFile);
  }
  return { nodes, relationships };
}
