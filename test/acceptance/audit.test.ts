import { expect, test } from "vitest";
import { auditPlan } from "./audit.ts";
import { runInventory } from "./run-inventory.ts";

test("the release audit builds the dashboard once and excludes opt-in suites", () => {
  const plan = auditPlan([], {});
  expect(plan.selected.map(audit => audit.name)).toEqual(["phase-i", "phase-ii", "phase-iii", "tests"]);
  expect(plan.build).toBe("build");
  expect(auditPlan(["phase-iii"], {}).build).toBe("build");
  expect(auditPlan(["visualiser"], { json: true }).build).toBe("build");
  for (const phase of ["phase-i", "phase-ii", "tests", "phase-iv", "content-mappers", "reporting", "bindings", "interfaces", "integrations", "dashboard", "cli"]) {
    const single = auditPlan([phase], { json: true });
    expect(single.selected.map(audit => audit.name)).toEqual([phase]);
    expect(single.build).toBe("build:cli");
  }
});

test("audit flags require a single supporting suite", () => {
  for (const phases of [[], ["phase-iii"]]) {
    expect(() => auditPlan(phases, { json: true })).toThrow(/--json requires/);
  }
  for (const phases of [[], ["phase-i"], ["tests"], ["content-mappers"], ["reporting"], ["bindings"], ["interfaces"], ["integrations"], ["dashboard"], ["visualiser"], ["cli"]]) {
    expect(() => auditPlan(phases, { "sign-off": true })).toThrow("--sign-off requires phase-ii.");
  }
  expect(auditPlan(["phase-ii"], { "sign-off": true, json: true }).selected).toHaveLength(1);
  expect(() => auditPlan(["unknown"], {})).toThrow(/Choose one/);
  expect(() => auditPlan(["phase-i", "tests"], {})).toThrow(/Choose one/);
});

test("failed preflight keeps required cases visible without running the inventory", async () => {
  const stages = [{ name: "build", passed: false, error: "compiler failure" }];
  const result = await runInventory(import.meta.dirname, { "missing.ts": ["needed"] }, stages, "none");
  expect(result.failures).toEqual(["build: compiler failure", "missing.ts / needed is missing"]);
  expect(result.cases.map(item => item.status)).toEqual(["missing"]);
});
