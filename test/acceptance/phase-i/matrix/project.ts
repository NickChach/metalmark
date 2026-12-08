import type { buildPhaseIFixture } from "./fixture.ts";

export interface Location { file: string; line: number; column: number }
export interface Edge { kind: string; from: string; to: string; evidence: Location[]; parallelEdges?: Edge[] }
export interface Dependent { id: string; targetId: string; distance: number; path: Edge[] }
interface SymbolNode extends Location { id: string; inferredType?: string }
export interface Diagnostic extends Location { code: string; severity: string; message: string }
export interface SymbolsReport { symbols: SymbolNode[]; parameterSignatures: unknown }
export interface GraphReport { nodes: SymbolNode[]; edges: Edge[]; parameterSignatures: unknown }

export interface MatrixProject {
  path: string;
  configPath: string;
  fixture: ReturnType<typeof buildPhaseIFixture>;
  check(name: string, passed: boolean, description: string): void;
  report<Report>(command: string, ...args: string[]): Report;
  clean<Report>(command: string, ...args: string[]): Report;
}
