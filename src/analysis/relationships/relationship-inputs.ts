import type { FileNode } from "../../graph/source-identity.ts";
import type { CompilerRelationship } from "./file-relationships.ts";
import type { PackageNode } from "./imports/typescript-imports.ts";

export type ChannelDirection = "invoke" | "send" | "event";
export type BridgeNode = { id: string; kind: "ipc-bridge"; name: string };
type ChannelNode = { id: string; kind: "ipc-channel"; name: string; direction: ChannelDirection; scope?: "test" };
export type HandlerNode = { id: string; kind: "ipc-handler"; name: string; file: string; line: number; column: number };
export type IpcNode = ChannelNode | HandlerNode | BridgeNode;

export type ModuleNode = FileNode | PackageNode | IpcNode;

export interface RelationshipInputs {
  relationships: readonly CompilerRelationship[];
  moduleNodes: readonly ModuleNode[];
  relocateHandler(id: string, file: string, originalOffset?: number): string;
}
