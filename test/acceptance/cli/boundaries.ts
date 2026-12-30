import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runDaggerwing } from "../daggerwing.ts";

test("CLI allows only Application and Dashboard and Application can dispatch experiments", () => {
  const policy = JSON.parse(readFileSync(new URL("../../../daggerwing.json", import.meta.url), "utf8"));
  for (const component of ["cli", "application"]) {
    const rule = policy.constraints.find((item: { id: string }) => item.id === component + "-dependencies");
    assert.equal(rule.type, "allow-only");
    assert.equal(rule.scope, "cross-component");
    assert.equal(rule.severity ?? "error", "error");
    assert.deepEqual(rule.from, { component });
    assert.equal(rule.relationships, undefined);
    if (component === "cli") assert.deepEqual(rule.to.component.toSorted(), ["application", "dashboard"]);
    else assert.ok(rule.to.component.includes("experiments"));
  }
});

test("strict analysis confirms workflow boundaries", () => {
  const { status, report, stderr } = runDaggerwing("-check");
  assert.ok([0, 1, 3].includes(status ?? -1), JSON.stringify(report.diagnostics) + stderr);
  const violations = report.findings.map((item: { source: { file: string }; target: { component: string } }) =>
    item.source.file + " -> " + item.target.component);
  assert.deepEqual([...new Set(violations)], []);
  for (const id of ["cli-dependencies", "application-dependencies", "application-entry", "dashboard-entry",
    "experiments-entry", "reporting-entry"]) {
    const result = report.results.find((item: { constraint: string }) => item.constraint === id);
    assert.equal(result?.status, "satisfied", id);
    assert.equal(result.coverage, "complete", id);
  }
  assert.ok(status === 0 || (status === 3 && report.status === "indeterminate"), report.status);
});
