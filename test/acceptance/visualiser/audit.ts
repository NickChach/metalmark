import { join } from "node:path";
import type { AuditOptions } from "../audit.ts";
import { requiredCases } from "../phase-iii/contract.ts";
import { runInventory } from "../run-inventory.ts";

export async function auditVisualiser({ stages, json, checkout }: AuditOptions) {
  const model = await runInventory(import.meta.dirname, {
    "contracts.ts": [
      "visualiser typechecks with no unused contract imports",
      "report model uses both public dashboard contracts",
      "report model has no private engine or server imports",
      "client shares graph traversal and cycles without loading compiler or server modules",
    ],
  }, stages, "process");
  const browser = await runInventory(join(import.meta.dirname, "../phase-iii"), {
    "dashboard.mjs": requiredCases["dashboard.mjs"],
  }, stages, "process");
  const cases = [...model.cases, ...browser.cases];
  const failures = [...new Set([...model.failures, ...browser.failures])];
  const passed = failures.length === 0;
  if (json) {
    console.log(JSON.stringify({ ...checkout, stages, passed, cases, failures }, null, 2));
  } else {
    for (const { item, status, result } of cases) console.log(status, item.name, result?.error ?? "");
    for (const failure of failures) console.error("FAIL", failure);
  }
  return passed;
}
