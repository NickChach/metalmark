import {
  SyntaxKind, type Expression, type Node, type ObjectBindingPattern, type ShorthandPropertyAssignment,
} from "typescript/ast";
import {
  isAccessExpression, isArrayLiteralExpression, isArrowFunction, isAssignmentOperator, isBinaryExpression, isBindingElement,
  isCallExpression, isComputedPropertyName, isConditionalExpression, isDeleteExpression, isExportAssignment,
  isExpressionWithTypeArguments, isForInStatement, isForOfStatement, isHeritageClause, isIdentifier, isMethodDeclaration,
  isNewExpression, isNumericLiteral, isObjectBindingPattern, isObjectLiteralExpression,
  isPostfixUnaryExpression, isPrefixUnaryExpression, isPropertyAssignment, isPropertyDeclaration, isReturnStatement,
  isShorthandPropertyAssignment, isSpreadAssignment, isSpreadElement, isStringLiteralLikeNode, isTypeNode,
  isVariableDeclaration,
} from "typescript/ast/is";
import { type Checker, SymbolFlags } from "typescript/sync";
import type { DependencyRelationship } from "./dependency-graph.ts";
import { fileNode, type FileNode } from "./source-identity.ts";
import { isExpressionWrapper, staticMemberAccess, walkTypeScriptNodes } from "./typescript-ast.ts";
import { isNamespaceReference, resolveAlias } from "./typescript-bindings.ts";
import { bindingIdentifiers, type TopLevelSymbol, type TypeScriptDeclarationIndex } from "./typescript-declarations.ts";

interface ValueReference {
  name: Node;
  expression: Node;
  owners: readonly (TopLevelSymbol | FileNode)[];
  receiver?: Expression;
  shorthand?: ShorthandPropertyAssignment;
  destructured?: { pattern: ObjectBindingPattern; key: string };
}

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

function isFunctionValue(expression: Node): boolean {
  let value = expression;
  while (value.parent && isExpressionWrapper(value.parent) && value.parent.expression === value) value = value.parent;
  const parent = value.parent;
  if (!parent) return false;
  if (isShorthandPropertyAssignment(value)) return accessKinds(value)[0] === "READS";
  if (isCallExpression(parent) || isNewExpression(parent)) return parent.expression !== value;
  if (isVariableDeclaration(parent) || isPropertyAssignment(parent) || isPropertyDeclaration(parent)) {
    return parent.initializer === value;
  }
  if (isBinaryExpression(parent)) return parent.right === value && isAssignmentOperator(parent.operatorToken.kind);
  if (isConditionalExpression(parent)) return parent.whenTrue === value || parent.whenFalse === value;
  return isExportAssignment(parent) || isReturnStatement(parent) || isArrayLiteralExpression(parent)
    || (isArrowFunction(parent) && parent.body === value);
}

function isWithinBindingPattern(pattern: Node, root: Node): boolean {
  for (let current = pattern; ; ) {
    if (current === root) return true;
    const binding = current.parent;
    if (!binding || !isBindingElement(binding) || binding.name !== current || !binding.parent) return false;
    current = binding.parent;
  }
}

export function collectTypeScriptValueRelationships(checker: Checker, index: TypeScriptDeclarationIndex) {
  const nodes: FileNode[] = [];
  const relationships: DependencyRelationship[] = [];
  for (const { source, file, declarations } of index.sourceFiles()) {
    const ownerFile = fileNode(file);
    const scopes: [Node, ValueReference["owners"]][] = [];
    for (const [root, owners] of declarations) {
      const { kind } = owners[0];
      if (kind === "function" || kind === "variable" || kind === "class" || kind === "enum") {
        scopes.push([root, owners]);
      } else if (kind === "method" && root.parent) {
        // A method's accesses also affect its enclosing class.
        scopes.push([root, [...owners, ...(declarations.get(root.parent) ?? [])]]);
      }
    }
    for (const statement of source.statements) {
      const executable = statement.kind === SyntaxKind.Block
        || (statement.kind > SyntaxKind.VariableStatement && statement.kind <= SyntaxKind.LastStatement);
      if (executable || isExportAssignment(statement)) scopes.push([statement, [ownerFile]]);
    }
    const references: ValueReference[] = [];
    let hasFileEdges = false;
    for (const [root, owners] of scopes) {
      const sharedBinding = owners.length > 1 && isVariableDeclaration(root) ? root.name : undefined;
      walkTypeScriptNodes([root], node => {
        if (node !== root && isMethodDeclaration(node) && declarations.has(node)) return [];
        if (isExpressionWithTypeArguments(node)) return [node.expression];
        if (isTypeNode(node) || (isHeritageClause(node) && node.token === SyntaxKind.ImplementsKeyword)) return [];
        if (isBindingElement(node) && !node.dotDotDotToken && node.parent && isObjectBindingPattern(node.parent)) {
          const property = node.propertyName ?? node.name;
          const computed = property && isComputedPropertyName(property);
          const name = computed ? property.expression : property;
          if (name && ((!computed && isIdentifier(name)) || isStringLiteralLikeNode(name) || isNumericLiteral(name))) {
            let bindingOwners = owners;
            if (sharedBinding && node.name && isWithinBindingPattern(node.parent, sharedBinding)) {
              const names = new Set(Array.from(bindingIdentifiers(node.name), identifier => identifier.text));
              bindingOwners = owners.filter(owner => names.has(owner.name));
            }
            references.push({
              name, expression: node, owners: bindingOwners, destructured: { pattern: node.parent, key: name.text },
            });
          }
        } else if (isAccessExpression(node)) {
          const access = staticMemberAccess(node);
          if (access) references.push({ ...access, expression: node, owners });
        } else if (isIdentifier(node) && node.parent) {
          const parent = node.parent;
          if (isShorthandPropertyAssignment(parent) && parent.name === node) {
            references.push({ name: node, expression: parent, owners, shorthand: parent });
          } else if (!("name" in parent && parent.name === node)
            && !("propertyName" in parent && parent.propertyName === node)) {
            references.push({ name: node, expression: node, owners });
          }
        }
      });
    }
    if (!references.length) continue;

    const bindings = checker.getSymbolAtLocation(references.map(({ name }) => name));
    for (const [position, { name, expression, owners, receiver, shorthand, destructured }] of references.entries()) {
      const binding = destructured ? checker.getPropertyOfType(checker.getTypeAtLocation(destructured.pattern), destructured.key)
        : shorthand ? checker.getShorthandAssignmentValueSymbol(shorthand) : bindings[position];
      const target = resolveAlias(checker, binding);
      if (!target) continue;

      let kinds: readonly (AccessKind | "REFERENCES")[];
      const ids = new Set<string>();
      if (target.flags & SymbolFlags.Function) {
        if (!isFunctionValue(expression) || (receiver && !isNamespaceReference(receiver, checker))) continue;
        kinds = ["REFERENCES"];
        for (const handle of target.declarations) {
          const symbol = index.resolveDeclaration(handle)?.symbol;
          if (symbol?.kind === "function") ids.add(symbol.id);
        }
      } else if ((receiver || destructured) && (target.flags & SymbolFlags.Property)) {
        kinds = destructured ? ["READS"] : accessKinds(expression);
        const properties = target.declarations.map(handle => index.resolveDeclaration(handle)?.symbol);
        const property = properties[0];
        if (property?.kind !== "property" || properties.some(candidate => candidate?.id !== property.id)) continue;
        ids.add(property.id);
      } else if (target.flags & SymbolFlags.Variable) {
        if (receiver && !isNamespaceReference(receiver, checker)) continue;
        kinds = accessKinds(expression);
        for (const handle of target.declarations) {
          const variable = index.resolveVariable(handle);
          if (variable) ids.add(variable.id);
        }
      } else {
        continue;
      }
      if (!ids.size) continue;
      const location = kinds[0] === "REFERENCES" ? expression : name;
      const { line, character } = source.getLineAndCharacterOfPosition(location.getStart(source));
      const evidence = { file, line: line + 1, column: character + 1 };
      for (const { id: from } of owners) {
        if (from === ownerFile.id) hasFileEdges = true;
        for (const to of ids) {
          for (const kind of kinds) relationships.push({ from, kind, to, evidence });
        }
      }
    }
    if (hasFileEdges) nodes.push(ownerFile);
  }
  return { nodes, relationships };
}
