import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { runCli } from "../fixtures/run-cli.ts";

const cliPath = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));
export const experimentTimeoutMs = 15_000;

export function runProjectCli(directory: string, command: string, args: readonly string[]) {
  const timeout = command === "experiment" ? experimentTimeoutMs : 10_000;
  return runCli(cliPath, directory, [command, "--project", "tsconfig.json", ...args], timeout);
}

export function runProjectCommand<Report = unknown>(
  directory: string,
  command: string,
  args: readonly string[] = [],
  status = 0,
): Report {
  const result = runProjectCli(directory, command, args);
  expect(result.status, result.stderr || result.stdout).toBe(status);
  expect(result.stderr).toBe("");
  return JSON.parse(result.stdout);
}
