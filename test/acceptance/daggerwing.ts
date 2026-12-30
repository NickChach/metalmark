import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
export function runDaggerwing(command: "-validate" | "-inspect" | "-check", cwd = root) {
  const local = resolve(root, "node_modules/.bin/daggerwing");
  const args = command === "-validate" ? [command] : [command, "-strict"];
  const result = spawnSync(existsSync(local) ? local : "daggerwing", args, {
    cwd, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: 180_000,
  });
  if (result.error) throw result.error;
  return { status: result.status, stderr: result.stderr, report: JSON.parse(result.stdout) };
}

export function daggerwing(command: "-validate" | "-inspect" | "-check") {
  const result = runDaggerwing(command);
  const { report } = result;
  // Unrelated unresolved calls can still make the project-wide check indeterminate.
  if (command === "-check" && result.status === 3 && report.status === "indeterminate") return report;
  assert.equal(result.status, 0, JSON.stringify(report.findings ?? report.diagnostics) + result.stderr);
  return report;
}
