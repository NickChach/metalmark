import type { ProjectEdit } from "../project.ts";

export interface ExperimentCase extends ProjectEdit {
  name: string;
  reportFields: Record<string, string>;
  introduced?: string[];
  resolved?: string[];
  shiftedDiagnostics?: [before: string, after: string][];
}

export const fn = "export function getUser(): string {\n  return 'Ada';\n}";
export const userFunction = "function:user.ts#getUser";
export const symbol = ["--symbol", userFunction];
