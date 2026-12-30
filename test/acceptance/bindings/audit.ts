import type { AuditOptions } from "../audit.ts";
import { runInventory } from "../run-inventory.ts";

const inventory = {
  "behaviour.ts": [
    "references distinguish aliases, indexed accesses and destructured keys by declaration",
    "coordinated rename matches a manual edit and preserves unrelated bindings",
  ],
  "boundaries.ts": [
    "Experiments does not import relationship collectors",
    "rename and value collectors call the same semantic operations",
    "value reference collection and binding remain in the collector",
  ],
};

export async function auditBindings({ stages, json, checkout }: AuditOptions) {
  const { cases, failures } = await runInventory(import.meta.dirname, inventory, stages, "none");
  const passed = failures.length === 0;
  if (json) {
    console.log(JSON.stringify({ ...checkout, stages, passed, cases, failures }, null, 2));
  } else {
    for (const { item, status, result } of cases) console.log(status, item.name, result?.error ?? "");
    for (const failure of failures) console.error("FAIL", failure);
  }
  return passed;
}
