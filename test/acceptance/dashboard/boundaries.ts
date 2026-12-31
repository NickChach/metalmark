import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runDaggerwing } from "../daggerwing.ts";

test("Dashboard allows only Application across components", () => {
  const policy = JSON.parse(readFileSync(new URL("../../../daggerwing.json", import.meta.url), "utf8"));
  const rule = policy.constraints.find((item: { id: string }) => item.id === "dashboard-dependencies");
  assert.equal(rule.type, "allow-only");
  assert.equal(rule.scope, "cross-component");
  assert.equal(rule.severity ?? "error", "error");
  assert.deepEqual(rule.from, { component: "dashboard" });
  assert.deepEqual(rule.to, { component: ["application"] });
  assert.equal(rule.relationships, undefined);
});

test("strict analysis confirms Dashboard and Application boundaries", () => {
  const { status, report, stderr } = runDaggerwing("-check");
  assert.ok([0, 1, 3].includes(status ?? -1), JSON.stringify(report.diagnostics) + stderr);
  const violations = report.findings.map((item: { source: { file: string }; target: { component: string } }) =>
    item.source.file + " -> " + item.target.component);
  assert.deepEqual([...new Set(violations)], []);
  for (const id of ["dashboard-dependencies", "dashboard-entry", "application-dependencies", "application-entry", "reporting-entry"]) {
    const result = report.results.find((item: { constraint: string }) => item.constraint === id);
    assert.equal(result?.status, "satisfied", id);
    assert.equal(result.coverage, "complete", id);
  }
  assert.ok(status === 0 || (status === 3 && report.status === "indeterminate"), report.status);
});
