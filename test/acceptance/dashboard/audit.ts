import type { AuditOptions } from "../audit.ts";
import { runInventory } from "../run-inventory.ts";

const inventory = {
  "endpoints.ts": [
    "sample mode returns the sample marker and no comparison",
    ...["committed", "unborn"].flatMap(mode => [
      mode + " project preserves graph data and files without declarations",
      mode + " comparison preserves the dashboard response",
      mode + " worker obtains the finished project response through Application",
      mode + " worker obtains the finished comparison response through Application",
    ]),
  ],
  "boundaries.ts": [
    "Dashboard allows only Application across components",
    "strict analysis confirms Dashboard and Application boundaries",
  ],
};

export async function auditDashboard({ stages, json, checkout }: AuditOptions) {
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
