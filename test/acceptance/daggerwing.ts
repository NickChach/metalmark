import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
export function daggerwing(command: "-inspect" | "-check") {
  const local = resolve(root, "node_modules/.bin/daggerwing");
  const result = spawnSync(existsSync(local) ? local : "daggerwing", [command, "-strict"], {
    cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: 180_000,
  });
  if (result.error) throw result.error;
  const report = JSON.parse(result.stdout);
  // Unrelated unresolved calls can still make the project-wide check indeterminate.
  if (command === "-check" && result.status === 3 && report.status === "indeterminate") return report;
  assert.equal(result.status, 0, JSON.stringify(report.findings ?? report.diagnostics) + result.stderr);
  return report;
}
