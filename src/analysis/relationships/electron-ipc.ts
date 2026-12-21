import { NodeFlags, type CallExpression, type Expression, type Node } from "typescript/ast";
import {
  isArrowFunction, isBlock, isCallExpression, isExpressionStatement, isFunctionDeclaration, isFunctionExpression, isIdentifier,
  isImportDeclaration, isReturnStatement, isSpreadElement, isStringLiteralLikeNode, isVariableDeclaration,
  isVariableDeclarationList,
} from "typescript/ast/is";
import { SignatureKind, type Checker, type Program, type Symbol } from "typescript/sync";
import type { DependencyRelationship } from "../../graph/dependency-graph.ts";
import { fileNode, type FileNode } from "../../graph/source-identity.ts";
import type { TypeScriptDeclarationIndex } from "../symbols/typescript-declaration-index.ts";
import { compilerLocation } from "../source-mapping/source-locations.ts";
import { outerExpression, staticMemberAccess, unwrapExpression, walkTypeScriptNodes } from "../syntax/typescript-ast.ts";
import { isNamespaceReference, resolveAlias, resolveStaticMemberBinding } from "../syntax/typescript-bindings.ts";
import { channelId, handlerIdentities, type ChannelDirection } from "./electron-identity.ts";
import { ipcOwnership, ipcSiteOwners } from "./electron-ipc-ownership.ts";
import { collectElectronBridge, type BridgeNode } from "./electron-context-bridge.ts";
import { isTestSource } from "./typescript-tests.ts";

type Endpoint = { direction: ChannelDirection; role: "invoke" | "handle" | "send" | "listen"; consumes: boolean };
type ChannelNode = { id: string; kind: "ipc-channel"; name: string; direction: ChannelDirection; scope?: "test" };
type HandlerNode = { id: string; kind: "ipc-handler"; name: string; file: string; line: number; column: number };
export type IpcNode = ChannelNode | HandlerNode | BridgeNode;

function electronBindings(program: Program, checker: Checker, index: TypeScriptDeclarationIndex) {
  const renderer = new Set<number>();
  const main = new Set<number>();
  const webContentsSend = new Set<number>();
  const bridge = new Set<number>();
  const modules = new Map<number, Symbol>();
  for (const { source } of index.sourceFiles()) {
    for (const statement of source.statements) {
      if (!isImportDeclaration(statement) || !isStringLiteralLikeNode(statement.moduleSpecifier)
        || !/^electron(?:\/(?:main|renderer|common))?$/u.test(statement.moduleSpecifier.text)) continue;
      if (!program.getResolvedModuleFromModuleSpecifier(statement.moduleSpecifier)?.isExternalLibraryImport) continue;
      const binding = resolveAlias(checker, checker.getSymbolAtLocation(statement.moduleSpecifier));
      if (binding) modules.set(binding.id, binding);
    }
  }
  for (const module of modules.values()) {
    const exported = (name: string) => resolveAlias(checker, checker.getMemberInModuleExports(module, name));
    const rendererBinding = exported("ipcRenderer");
    const mainBinding = exported("ipcMain");
    const webContents = exported("WebContents");
    const bridgeBinding = exported("contextBridge");
    if (rendererBinding) renderer.add(rendererBinding.id);
    if (mainBinding) main.add(mainBinding.id);
    if (bridgeBinding) bridge.add(bridgeBinding.id);
    if (webContents) {
      const send = checker.getPropertyOfType(checker.getDeclaredTypeOfSymbol(webContents), "send");
      if (send) webContentsSend.add(send.id);
    }
  }
  return { renderer, main, webContentsSend, bridge };
}

function classifyCall(call: CallExpression, bindings: ReturnType<typeof electronBindings>, checker: Checker): Endpoint | undefined {
  const member = staticMemberAccess(unwrapExpression(call.expression));
  if (!member) return;
  const { receiver, key } = member;
  if (key !== "send" && key !== "invoke" && key !== "on" && key !== "once" && key !== "handle" && key !== "handleOnce") return;
  if (key === "send") {
    const method = resolveStaticMemberBinding(checker, member);
    if (method && bindings.webContentsSend.has(method.id)) return { direction: "event", role: "send", consumes: false };
  }

  const object = unwrapExpression(receiver);
  const access = staticMemberAccess(object);
  const binding = access ? resolveStaticMemberBinding(checker, access)
    : isIdentifier(object) ? resolveAlias(checker, checker.getSymbolAtLocation(object)) : undefined;
  if (!binding) return;
  if (bindings.renderer.has(binding.id)) {
    if (key === "invoke") return { direction: "invoke", role: "invoke", consumes: true };
    if (key === "send") return { direction: "send", role: "send", consumes: true };
    if (key === "on" || key === "once") return { direction: "event", role: "listen", consumes: true };
  }
  if (bindings.main.has(binding.id)) {
    if (key === "handle" || key === "handleOnce") return { direction: "invoke", role: "handle", consumes: false };
    if (key === "on" || key === "once") return { direction: "send", role: "listen", consumes: false };
  }
}

function registrationWrapper(node: Node, bindings: ReturnType<typeof electronBindings>, checker: Checker) {
  if (!isVariableDeclaration(node) || !node.parent || !isVariableDeclarationList(node.parent)
    || !(node.parent.flags & NodeFlags.Const)
    || !isIdentifier(node.name) || !node.initializer) return;
  const fn = unwrapExpression(node.initializer);
  if (!isArrowFunction(fn) && !isFunctionExpression(fn)) return;
  const { body, parameters } = fn;
  const statement = isBlock(body) && body.statements.length === 1 ? body.statements[0] : undefined;
  const expression = isBlock(body)
    ? statement && (isReturnStatement(statement) || isExpressionStatement(statement)) ? statement.expression : undefined
    : body;
  const call = expression && unwrapExpression(expression);
  if (!call || !isCallExpression(call)) return;
  const endpoint = classifyCall(call, bindings, checker);
  if (!endpoint || endpoint.consumes || endpoint.role === "send") return;
  const channel = call.arguments[0] && unwrapExpression(call.arguments[0]);
  if (!channel || !isIdentifier(channel)) return;
  const binding = checker.getSymbolAtLocation(channel);
  const parameter = parameters.findIndex(candidate => !candidate.dotDotDotToken
    && isIdentifier(candidate.name) && checker.getSymbolAtLocation(candidate.name)?.id === binding?.id);
  const wrapper = checker.getSymbolAtLocation(node.name);
  if (!binding || !wrapper || parameter < 0) return;
  const callbackParameters = new Set<number>();
  const listener = call.arguments[1];
  if (listener) {
    const parametersByBinding = new Map(parameters.flatMap((candidate, position) => {
      if (position === parameter || candidate.dotDotDotToken || !isIdentifier(candidate.name)) return [];
      const parameterBinding = checker.getSymbolAtLocation(candidate.name);
      return parameterBinding ? [[parameterBinding.id, position] as const] : [];
    }));
    walkTypeScriptNodes([listener], value => {
      if (!isIdentifier(value)) return;
      const reference = checker.getSymbolAtLocation(value);
      const position = reference && parametersByBinding.get(reference.id);
      if (position !== undefined) callbackParameters.add(position);
    });
  }
  const callback = callbackParameters.size === 1 ? [...callbackParameters][0] : undefined;
  return { id: wrapper.id, parameter, endpoint, declaration: node, body, callback };
}

function resolveCallback(expression: Expression, checker: Checker, index: TypeScriptDeclarationIndex) {
  const callback = unwrapExpression(expression);
  if (isArrowFunction(callback) || isFunctionExpression(callback)) return { declaration: callback };
  const member = staticMemberAccess(callback);
  const binding = isIdentifier(callback) ? resolveAlias(checker, checker.getSymbolAtLocation(callback))
    : member && resolveStaticMemberBinding(checker, member);
  if (member) {
    const method = index.resolveMember(binding, "method");
    if (method) return { owner: method };
    const property = index.resolveMember(binding, "property");
    if (property && checker.getSignaturesOfType(checker.getTypeAtLocation(callback), SignatureKind.Call).length) {
      return { owner: property };
    }
    if (!isNamespaceReference(member.receiver, checker)) return;
  }
  const handle = binding?.valueDeclaration;
  const declaration = handle?.resolve();
  if (declaration && isFunctionDeclaration(declaration) && declaration.body) return { declaration };
  if (!declaration || !isVariableDeclaration(declaration) || !declaration.initializer
    || !declaration.parent || !isVariableDeclarationList(declaration.parent)
    || !(declaration.parent.flags & NodeFlags.Const)) return;
  const initializer = unwrapExpression(declaration.initializer);
  if (isArrowFunction(initializer) || isFunctionExpression(initializer)) return { declaration: initializer };
}

export function collectElectronIpc(program: Program, checker: Checker, index: TypeScriptDeclarationIndex) {
  const relationships: DependencyRelationship[] = [];
  const nodes = new Map<string, FileNode | IpcNode>();
  const handlers = handlerIdentities();
  function isEventChannel(id: string) {
    const node = nodes.get(id);
    return node?.kind === "ipc-channel" && node.direction === "event";
  }
  const handlerOwnership = ipcOwnership(isEventChannel);
  const bridgeOwnership = ipcOwnership(isEventChannel);
  const ownership = {
    apply(edges: readonly DependencyRelationship[]) {
      // Copy bridge dependencies before attributing the original edges to handlers.
      return handlerOwnership.apply(bridgeOwnership.apply(edges));
    },
  };
  const bindings = electronBindings(program, checker, index);
  if (!bindings.main.size && !bindings.renderer.size && !bindings.webContentsSend.size && !bindings.bridge.size) {
    return { nodes: nodes.values(), relationships, ownership, relocateHandler: handlers.relocate };
  }
  const sources = new Map(Array.from(index.sourceFiles(), source => [source.source.path, source]));
  const wrappers = new Map<number, NonNullable<ReturnType<typeof registrationWrapper>>>();
  for (const { source } of index.sourceFiles()) {
    walkTypeScriptNodes([source], node => {
      const wrapper = registrationWrapper(node, bindings, checker);
      if (wrapper) wrappers.set(wrapper.id, wrapper);
    });
  }

  for (const info of sources.values()) {
    const { source, file } = info;
    const ownerFile = fileNode(file);
    const test = isTestSource(file, source, program);
    walkTypeScriptNodes([source], node => {
      if (!isCallExpression(node)) return;
      const callee = unwrapExpression(node.expression);
      const binding = isIdentifier(callee) && resolveAlias(checker, checker.getSymbolAtLocation(callee));
      const wrapper = binding ? wrappers.get(binding.id) : undefined;
      const endpoint = wrapper?.endpoint ?? classifyCall(node, bindings, checker);
      if (!endpoint) return;
      const argumentIndex = wrapper?.parameter ?? 0;
      if (node.arguments.slice(0, argumentIndex + 1).some(isSpreadElement)) return;
      const argument = node.arguments[argumentIndex];
      const channel = argument && unwrapExpression(argument);
      if (!channel || !isStringLiteralLikeNode(channel)) return;

      const { direction, role, consumes } = endpoint;
      const testEvent = test && direction === "event";
      const id = channelId(direction, channel.text, testEvent);
      nodes.set(id, { id, kind: "ipc-channel", name: channel.text, direction, ...(testEvent && { scope: "test" }) });
      const owners = ipcSiteOwners(node, info);
      if (owners.some(owner => owner.id === ownerFile.id)) nodes.set(ownerFile.id, ownerFile);
      const location = compilerLocation(source, channel, { syntax: node });
      const evidence = { file, ...location, ipc: { channel: channel.text, role } };
      if (!consumes && role !== "send") {
        const handler = handlers.register(file, direction, channel.text);
        nodes.set(handler, { id: handler, kind: "ipc-handler", name: channel.text, file, ...location });
        relationships.push({ kind: "IPC", from: id, to: handler, evidence });
        for (const owner of owners) relationships.push({ kind: "IPC", from: owner.id, to: handler, evidence });
        const listenerIndex = wrapper ? wrapper.callback : 1;
        const listener = listenerIndex === undefined || node.arguments.slice(0, listenerIndex + 1).some(isSpreadElement)
          ? undefined : node.arguments[listenerIndex];
        const resolved = listener && resolveCallback(listener, checker, index);
        if (resolved?.owner) {
          relationships.push({ kind: "IPC", from: handler, to: resolved.owner.id, evidence });
        }
        const callback = resolved?.declaration;
        const callbackSource = callback && sources.get(callback.getSourceFile().path);
        if (listener && callback && callbackSource) {
          const parent = outerExpression(callback).parent;
          const declaration = callbackSource.declarations.get(callback)
            ?? (parent && callbackSource.declarations.get(parent));
          if (declaration) {
            for (const owner of declaration) relationships.push({ kind: "IPC", from: handler, to: owner.id, evidence });
          } else {
            handlerOwnership.add(callbackSource.file, callbackSource.source, callback, handler,
              ipcSiteOwners(callback, callbackSource), callback !== unwrapExpression(listener));
          }
        }
        if (wrapper) {
          const wrapperSource = sources.get(wrapper.declaration.getSourceFile().path);
          if (wrapperSource) handlerOwnership.add(wrapperSource.file, wrapperSource.source, wrapper.body, handler,
            ipcSiteOwners(wrapper.body, wrapperSource), true);
        }
        return;
      }
      for (const owner of owners) {
        relationships.push({ kind: "IPC", from: consumes ? owner.id : id, to: consumes ? id : owner.id, evidence });
      }
    });
  }
  const bridge = collectElectronBridge(program, checker, index, bindings.bridge, bridgeOwnership);
  for (const node of bridge.nodes) nodes.set(node.id, node);
  relationships.push(...bridge.relationships);
  return { nodes: nodes.values(), relationships, ownership, relocateHandler: handlers.relocate };
}
