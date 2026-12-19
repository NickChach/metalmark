import { resolve } from "node:path";

export interface ProjectRequest {
  readonly configFile: string;
  readonly runExternalCode: boolean;
}

// Direct API callers that supply only a path never grant execution permission.
export type ProjectInput = string | ProjectRequest;

export function projectRequest(input: ProjectInput): ProjectRequest {
  return typeof input === "string"
    ? { configFile: resolve(input), runExternalCode: false }
    : { configFile: resolve(input.configFile), runExternalCode: input.runExternalCode === true };
}
