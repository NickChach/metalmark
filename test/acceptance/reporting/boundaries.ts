import assert from "node:assert/strict";
import { daggerwing } from "../daggerwing.ts";
import { test } from "node:test";
import { assertDetached } from "./detached.ts";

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
