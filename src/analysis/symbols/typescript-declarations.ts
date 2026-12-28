import { NodeFlags } from "typescript/ast";
import type { ArrowFunction, DefaultKeyword, FunctionExpression, Identifier, Node, SourceFile, Statement } from "typescript/ast";
import {
  isArrowFunction, isFunctionExpression, isIdentifier, isVariableDeclaration, isPropertyAssignment, isClassLikeDeclaration, isModuleDeclaration, isMethodDeclaration,
  isClassDeclaration, isDefaultKeyword, isEnumDeclaration, isExportAssignment, isFunctionDeclaration, isInterfaceDeclaration,
  isTypeAliasDeclaration, isVariableStatement,
} from "typescript/ast/is";
import {
  directInvocation, isDirectlyReturned, isReturnedObjectMember, outerExpression,
  sourceLocation, unwrapExpression, walkTypeScriptNodes,
} from "../syntax/typescript-ast.ts";
import { bindingIdentifiers, bindingSiteOwners } from "../syntax/typescript-binding-patterns.ts";
import { memberDeclarations, memberName, type MemberDeclaration } from "./typescript-member-declarations.ts";

type TopLevelKind = "function" | "variable" | "class" | "enum" | "interface" | "type-alias";

export interface TopLevelDeclaration {
  kind: TopLevelKind | MemberDeclaration["kind"];
  name: string;
  file: string;
  line: number;
  column: number;
  hasImplementation: boolean;
}

interface LocatedDeclaration extends TopLevelDeclaration {
  scoped?: true;
  node: Node;
  nameNode: Node;
}

interface NamedDeclaration {
  kind: TopLevelKind;
  node: Node;
  names: Iterable<Identifier | DefaultKeyword>;
}

function* namedTopLevelDeclarations(statements: readonly Statement[]): Iterable<NamedDeclaration> {
  for (const node of statements) {
    if (isFunctionDeclaration(node) || isClassDeclaration(node)) {
      const name = node.name?.text ? node.name : node.modifiers?.find(isDefaultKeyword);
      if (name) {
        yield { kind: isFunctionDeclaration(node) ? "function" : "class", node, names: [name] };
      }
    } else if (isEnumDeclaration(node) && node.name.text) {
      yield { kind: "enum", node, names: [node.name] };
    } else if (isInterfaceDeclaration(node) && node.name.text) {
      yield { kind: "interface", node, names: [node.name] };
    } else if (isTypeAliasDeclaration(node) && node.name.text) {
      yield { kind: "type-alias", node, names: [node.name] };
    } else if (isVariableStatement(node)) {
      for (const declaration of node.declarationList.declarations) {
        yield { kind: "variable", node: declaration, names: bindingIdentifiers(declaration.name) };
      }
    }
  }
}

export function* locatedDeclarations(
  sourceFile: SourceFile, file: string, statements: readonly Statement[] = sourceFile.statements,
  symbolName?: (node: Node) => string | undefined,
): Iterable<LocatedDeclaration> {
  function describe(kind: TopLevelDeclaration["kind"], name: string, node: Node, nameNode: Node, hasImplementation = false) {
    return {
      node,
      nameNode,
      kind,
      name,
      file,
      ...sourceLocation(sourceFile, nameNode),
      hasImplementation,
    };
  }

  for (const { kind, node, names } of namedTopLevelDeclarations(statements)) {
    const hasImplementation = isFunctionDeclaration(node) && node.body !== undefined;
    for (const name of names) {
      yield describe(kind, isDefaultKeyword(name) ? "default" : name.text, node, name, hasImplementation);
    }
    for (const member of memberDeclarations(node, symbolName)) {
      yield describe(member.kind, member.name, member.node, member.nameNode, member.hasImplementation);
    }
  }
}

export function collectTopLevelDeclarations(sourceFile: SourceFile, file: string): TopLevelDeclaration[] {
  return Array.from(locatedDeclarations(sourceFile, file), ({ node, nameNode, ...declaration }) => declaration);
}

// Index named callable values without turning every local binding into a graph node.
export function indexedDeclarations(source: SourceFile, file: string, statements: readonly Statement[],
  callbackName: (fn: ArrowFunction | FunctionExpression) => string | undefined, symbolName?: (node: Node) => string | undefined) {
  const result = Array.from(locatedDeclarations(source, file, statements, symbolName));
  const owners = new Map<Node, { name: string }[]>();
  for (const entry of result) {
    const entries = owners.get(entry.node);
    if (entries) entries.push(entry);
    else owners.set(entry.node, [entry]);
  }
  const used = new Set(result.map(entry => entry.kind + ":" + entry.name));
  const scopes = new Map<Node, Map<string, string>>();

  function add(kind: TopLevelDeclaration["kind"], node: Node, nameNode: Node, local: string) {
    let owner = node.parent;
    while (owner && !owners.has(owner)) owner = owner.parent;
    const candidates = owner ? owners.get(owner)! : [];
    const enclosing = candidates.length > 1 && owner && isVariableDeclaration(owner)
      ? bindingSiteOwners(node, owner, candidates) : candidates;
    const base = (enclosing.length === 1 ? enclosing[0].name : "<file>") + "::" + local;
    // Overloads share a lexical scope. Disjoint blocks with the same spelling do not.
    const scope = isArrowFunction(node) || isFunctionExpression(node) ? node : node.parent!;
    const names = scopes.get(scope) ?? new Map<string, string>();
    scopes.set(scope, names);
    const key = kind + ":" + base;
    let name = names.get(key);
    if (!name) {
      name = base;
      for (let i = 2; used.has(kind + ":" + name); i++) name = base + "#" + i;
      names.set(key, name);
      used.add(kind + ":" + name);
    }
    owners.set(node, [{ name }]);
    result.push({ scoped: true, kind, name, node, nameNode, file, ...sourceLocation(source, nameNode),
      hasImplementation: !isFunctionDeclaration(node) || !!node.body });
  }

  walkTypeScriptNodes(statements, node => {
    if (isModuleDeclaration(node) || (isClassLikeDeclaration(node) && !owners.has(node))) return [];
    if (owners.has(node)) return;
    if (isFunctionDeclaration(node) && node.name) {
      add("function", node, node.name, node.name.text);
    } else if (isArrowFunction(node) || isFunctionExpression(node)) {
      const parent = outerExpression(node).parent;
      const local = parent && isExportAssignment(parent) && !parent.isExportEquals ? "default"
        : isDirectlyReturned(node) ? "<return>" : directInvocation(node) ? "<iife>" : callbackName(node);
      if (local && parent && isVariableDeclaration(parent)) add("variable", parent, parent.name, local);
      else if (local) add("function", node, isFunctionExpression(node) && node.name || node, local);
    } else if (isPropertyAssignment(node) && isReturnedObjectMember(node)) {
      const key = memberName(node.name, symbolName);
      const value = unwrapExpression(node.initializer);
      if (key !== undefined && (isArrowFunction(value) || isFunctionExpression(value))) {
        add("property", node, node.name, "<return>." + key);
      }
    } else if (isMethodDeclaration(node) && isReturnedObjectMember(node)) {
      const key = memberName(node.name, symbolName);
      if (key !== undefined) add("method", node, node.name, "<return>." + key);
    } else if (isVariableDeclaration(node) && isIdentifier(node.name) && node.initializer
      && (node.parent.flags & NodeFlags.Const)) {
      const value = unwrapExpression(node.initializer);
      if (isArrowFunction(value) || isFunctionExpression(value)) {
        add("variable", node, node.name, node.name.text);
      }
      for (const member of memberDeclarations(node, symbolName)) {
        if (member.kind !== "method") {
          if (!isPropertyAssignment(member.node)) continue;
          const initializer = unwrapExpression(member.node.initializer);
          if (!isArrowFunction(initializer) && !isFunctionExpression(initializer)) continue;
        }
        add(member.kind, member.node, member.nameNode, member.name);
      }
    }
  });
  return result;
}
