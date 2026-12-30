import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { assertDetached } from "./detached.ts";

const root = resolve(import.meta.dirname, "../../..");
function daggerwing(command: string) {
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

const inspection = daggerwing("-inspect");

test("Reporting has a bound public interface and enforced dependencies", () => {
  const reports = inspection.interfaces.find((item: { id: string }) => item.id === "reports");
  assert.equal(reports?.component, "reporting");
  assert.deepEqual(reports.entryPoints, [{ file: "src/reporting.ts", state: "bound" }]);
  const check = daggerwing("-check");
  assert.deepEqual(check.findings, []);
  for (const id of ["reporting-dependencies", "reporting-entry"]) {
    const rule = check.results.find((item: { constraint: string }) => item.constraint === id);
    assert.equal(rule?.status, "satisfied", id);
    assert.equal(rule.coverage, "complete", id);
  }
});

test("internal resources cannot hide behind JSON serialisation", () => {
  const shared = { file: "app.ts" };
  assertDetached({ nodes: [shared, shared], diagnostics: undefined });
  for (const resource of [new Map(), new Set(), { dispose() {} }, { get checker() { return {}; } }]) {
    assert.throws(() => assertDetached({ graph: { resource } }), /report.graph.resource/);
  }
});

test("legacy report types and conversions leave the engine", () => {
  // A facade re-exporting the old implementation would still pass the CLI comparisons.
  const legacy = new Set(["GraphReport", "GitDiffReport", "SymbolReport", "graphReportFromContext", "graphDeltaReport"]);
  const remaining = [];
  for (const file of inspection.files) {
    if (file.ownership.candidates.includes("reporting")) continue;
    for (const declaration of file.declarations) {
      if (legacy.has(declaration.split("#")[1])) remaining.push(declaration);
    }
  }
  assert.deepEqual(remaining, []);
});
