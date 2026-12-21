import type { AuditOptions } from "../audit.ts";
import { runInventory } from "../run-inventory.ts";
import { requiredCases, testCases } from "./contract.ts";

export async function auditPhaseIV({ json, stages, checkout }: AuditOptions, testsOnly = false) {
  const inventory = testsOnly ? testCases : requiredCases;
  // Phase II already used the in-process runner during a release audit.
  const { cases, failures } = await runInventory(import.meta.dirname, inventory, stages, "process");
  const passed = failures.length === 0;
  if (json) {
    console.log(JSON.stringify({ ...checkout, stages, passed, cases, failures }, null, 2));
  } else {
    for (const failure of failures) console.error("FAIL", failure);
    const errors = new Map<string, number>();
    for (const { item, status, result } of cases) {
      if (status === "passed") console.log("PASS", item.name);
      else if (result?.error) errors.set(result.error, (errors.get(result.error) ?? 0) + 1);
    }
    for (const [error, count] of errors) console.error(count > 1 ? `(${count} cases) ${error}` : error);
    const count = cases.filter(item => item.status === "passed").length;
    const label = testsOnly ? "test prioritisation and discovery" : "Phase IV";
    console.log(count + "/" + cases.length + " required " + label + " cases passed.");
  }
  return passed;
}
