import { SyntaxKind, type Expression, type Node } from "typescript/ast";
import {
  isAccessExpression, isBinaryExpression, isBindingElement, isCallExpression, isIdentifier, isInterfaceDeclaration,
  isObjectBindingPattern, isObjectLiteralExpression, isParameterDeclaration, isStringLiteralLikeNode, isVariableDeclaration,
} from "typescript/ast/is";
import type { Checker, Program, Symbol } from "typescript/sync";
import type { DependencyRelationship } from "../../graph/dependency-graph.ts";
import { fileNode, type FileNode } from "../../graph/source-identity.ts";
import type { TypeScriptDeclarationIndex } from "../symbols/typescript-declaration-index.ts";
import { compilerLocation } from "../source-mapping/source-locations.ts";
import { staticMemberAccess, unwrapExpression, walkTypeScriptNodes } from "../syntax/typescript-ast.ts";
import { resolveAlias, resolveStaticMemberBinding } from "../syntax/typescript-bindings.ts";
import { bridgeId } from "./electron-identity.ts";
import { ipcSiteOwners, type ipcOwnership } from "./electron-ipc-ownership.ts";
import { accessKinds } from "./values/typescript-value-access.ts";
import { assignmentPropertyBinding } from "./values/typescript-value-bindings.ts";
import { destructuredPropertyName, readAssignmentProperties } from "./values/typescript-value-destructuring.ts";

export type BridgeNode = { id: string; kind: "ipc-bridge"; name: string };

function expressionBinding(expression: Expression, checker: Checker) {
  const value = unwrapExpression(expression);
  if (isIdentifier(value)) return resolveAlias(checker, checker.getSymbolAtLocation(value));
  const member = staticMemberAccess(value);
  return member && resolveStaticMemberBinding(checker, member);
}

function isGlobalReceiver(expression: Expression, program: Program, checker: Checker) {
  const receiver = unwrapExpression(expression);
  if (!isIdentifier(receiver) || (receiver.text !== "window" && receiver.text !== "globalThis")) return false;
  const binding = checker.getSymbolAtLocation(receiver);
  if (!binding) return false;
  return binding.declarations.length
    ? binding.declarations.every(handle => program.getSourceFileMetadata(handle.path)?.isDefaultLibrary)
    : receiver.text === "globalThis";
}

export function collectElectronBridge(
  program: Program, checker: Checker, index: TypeScriptDeclarationIndex, bindings: ReadonlySet<number>,
  ownership: ReturnType<typeof ipcOwnership>,
) {
  const relationships: DependencyRelationship[] = [];
  const nodes = new Map<string, FileNode | BridgeNode>();
  if (!bindings.size) return { nodes: nodes.values(), relationships };
  const sources = new Map(Array.from(index.sourceFiles(), info => [info.source.path, info]));
  const exposed = new Set<string>();

  function bridge(name: string) {
    const id = bridgeId(name);
    nodes.set(id, { id, kind: "ipc-bridge", name });
    return id;
  }
  function addFile(file: string) {
    const owner = fileNode(file);
    nodes.set(owner.id, owner);
    return owner.id;
  }

  for (const info of sources.values()) {
    const { source, file } = info;
    walkTypeScriptNodes([source], node => {
      if (!isCallExpression(node)) return;
      const method = staticMemberAccess(unwrapExpression(node.expression));
      if (method?.key !== "exposeInMainWorld") return;
      const binding = expressionBinding(method.receiver, checker);
      if (!binding || !bindings.has(binding.id)) return;
      const [name, value] = node.arguments.map(unwrapExpression);
      if (!name || !isStringLiteralLikeNode(name) || !value) return;
      const id = bridge(name.text);
      exposed.add(name.text);
      if (isObjectLiteralExpression(value)) {
        ownership.add(file, source, value, id, ipcSiteOwners(value, info), true);
        return;
      }
      const evidence = { file, ...compilerLocation(source, name, { syntax: node }), bridge: { name: name.text, role: "expose" as const } };
      const handle = expressionBinding(value, checker)?.valueDeclaration;
      const owner = handle && (index.resolveVariable(handle) ?? index.resolveDeclaration(handle)?.symbol);
      relationships.push({ kind: "IPC", from: id, to: owner?.id ?? addFile(file), evidence });
      const declaration = handle?.resolve();
      if (!declaration || !isVariableDeclaration(declaration) || !declaration.initializer) return;
      const object = unwrapExpression(declaration.initializer);
      if (!isObjectLiteralExpression(object)) return;
      const objectSource = sources.get(object.getSourceFile().path);
      for (const property of object.properties) {
        for (const member of objectSource?.declarations.get(property) ?? []) {
          relationships.push({ kind: "IPC", from: id, to: member.id, evidence });
        }
      }
    });
  }

  for (const info of sources.values()) {
    const { source, file } = info;
    function addRead(site: Node, name: Node, key: string, resolveBinding: () => Symbol | undefined) {
      if (!exposed.has(key)) {
        // Keep unmatched reads of properties declared by the application's Window extension.
        const declaredWindowProperty = resolveBinding()?.declarations.some(handle => {
          if (!sources.has(handle.path)) return false;
          const owner = handle.resolve()?.parent;
          return !!owner && isInterfaceDeclaration(owner) && owner.name.text === "Window";
        });
        if (!declaredWindowProperty) return;
      }
      const id = bridge(key);
      const evidence = {
        file, ...compilerLocation(source, name), bridge: { name: key, role: "access" as const },
      };
      for (const owner of ipcSiteOwners(site, info)) {
        if (owner.kind === "file") nodes.set(owner.id, owner);
        relationships.push({ kind: "IPC", from: owner.id, to: id, evidence });
      }
    }

    walkTypeScriptNodes([source], node => {
      if (isAccessExpression(node)) {
        const member = staticMemberAccess(node);
        if (member && isGlobalReceiver(member.receiver, program, checker) && accessKinds(node).includes("READS")) {
          addRead(node, member.name, member.key, () => resolveStaticMemberBinding(checker, member));
        }
        return;
      }
      if (isBinaryExpression(node) && node.operatorToken.kind === SyntaxKind.EqualsToken) {
        const pattern = unwrapExpression(node.left);
        const receiver = node.right;
        if (!isObjectLiteralExpression(pattern) || !isGlobalReceiver(receiver, program, checker)) return;
        for (const { expression, name, key, path } of readAssignmentProperties(pattern)) {
          if (path.length === 0) addRead(expression, name, key, () => assignmentPropertyBinding(checker, receiver, path, key));
        }
        return;
      }
      if (!isVariableDeclaration(node) && !isParameterDeclaration(node) && !isBindingElement(node)) return;
      const { name: pattern, initializer: receiver } = node;
      if (!receiver || !pattern || !isObjectBindingPattern(pattern) || !isGlobalReceiver(receiver, program, checker)) return;
      for (const element of pattern.elements) {
        const member = !element.dotDotDotToken && destructuredPropertyName(element.propertyName ?? element.name);
        if (member) addRead(element, member.name, member.key, () => assignmentPropertyBinding(checker, receiver, [], member.key));
      }
    });
  }
  return { nodes: nodes.values(), relationships };
}
