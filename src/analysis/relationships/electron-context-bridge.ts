import type { Expression, Node } from "typescript/ast";
import {
  isAccessExpression, isCallExpression, isIdentifier, isInterfaceDeclaration, isObjectLiteralExpression, isStringLiteralLikeNode,
  isVariableDeclaration,
} from "typescript/ast/is";
import type { Checker, Program } from "typescript/sync";
import type { DependencyRelationship } from "../../graph/dependency-graph.ts";
import { escapeIdComponent, fileNode, type FileNode } from "../../graph/source-identity.ts";
import type { SourceDeclarations, TypeScriptDeclarationIndex } from "../symbols/typescript-declaration-index.ts";
import { sourceLocation, staticMemberAccess, unwrapExpression, walkTypeScriptNodes } from "../syntax/typescript-ast.ts";
import { resolveAlias, resolveStaticMemberBinding } from "../syntax/typescript-bindings.ts";
import type { ipcOwnership } from "./electron-ipc-ownership.ts";

export type BridgeNode = { id: string; kind: "ipc-bridge"; name: string };

function expressionBinding(expression: Expression, checker: Checker) {
  const value = unwrapExpression(expression);
  if (isIdentifier(value)) return resolveAlias(checker, checker.getSymbolAtLocation(value));
  const member = staticMemberAccess(value);
  return member && resolveStaticMemberBinding(checker, member);
}

function enclosingOwners(node: Node, info: SourceDeclarations) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    const owners = info.declarations.get(parent);
    if (owners) return owners;
  }
  return [fileNode(info.file)];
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
    const id = `ipc-bridge:${escapeIdComponent(name)}`;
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
        ownership.add(file, source, value, id, enclosingOwners(value, info), true);
        return;
      }
      const evidence = { file, ...sourceLocation(source, name), bridge: { name: name.text, role: "expose" as const } };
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
    walkTypeScriptNodes([source], node => {
      if (!isAccessExpression(node)) return;
      const member = staticMemberAccess(node);
      if (!member || !isGlobalReceiver(member.receiver, program, checker)) return;
      // Keep an unmatched renderer access when the application declares the Window extension.
      // Other custom globals, including test-only main-process state, need a known exposure.
      const declaredWindowProperty = resolveStaticMemberBinding(checker, member)?.declarations.some(handle => {
        if (!sources.has(handle.path)) return false;
        const owner = handle.resolve()?.parent;
        return !!owner && isInterfaceDeclaration(owner) && owner.name.text === "Window";
      });
      if (!exposed.has(member.key) && !declaredWindowProperty) return;
      const id = bridge(member.key);
      const evidence = {
        file, ...sourceLocation(source, member.name), bridge: { name: member.key, role: "access" as const },
      };
      for (const owner of enclosingOwners(node, info)) {
        if (owner.kind === "file") nodes.set(owner.id, owner);
        relationships.push({ kind: "IPC", from: owner.id, to: id, evidence });
      }
    });
  }
  return { nodes: nodes.values(), relationships };
}
