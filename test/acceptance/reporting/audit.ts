import type { AuditOptions } from "../audit.ts";
import { runInventory } from "../run-inventory.ts";
import { inventory } from "./contract.ts";

export async function auditReporting({ stages, json, checkout }: AuditOptions) {
  const { cases, failures } = await runInventory(import.meta.dirname, inventory, stages, "process");
  const passed = failures.length === 0;
  if (json) {
    console.log(JSON.stringify({ ...checkout, stages, passed, cases, failures }, null, 2));
  } else {
    for (const failure of failures) console.error("FAIL", failure);
    for (const { item, result } of cases) {
      if (result?.error) console.error(item.name, result.error);
    }
    console.log(cases.filter(c => c.status === "passed").length + "/" + cases.length + " MET-28 cases passed.");
  }
  return passed;
}
