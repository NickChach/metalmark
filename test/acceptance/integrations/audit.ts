import type { AuditOptions } from "../audit.ts";
import { runInventory } from "../run-inventory.ts";

const inventory = {
  "behaviour.ts": [
    "typescript preserves graph and calls reports",
    "mdx preserves graph and calls reports",
    "vue preserves graph and calls reports",
    "electron preserves graph and calls reports",
    "mixed preserves graph and calls reports",
    "only exact authored IPC registrations own calls in source order",
  ],
  "boundaries.ts": [
    "shared analysis can use integration entry points and integrations can use their own helpers",
    "private imports and dependencies between integrations fail at their source sites",
    "the analyser satisfies all four integration rules with complete coverage",
    "shared analysis calls each integration through a dedicated operation",
    "mapped handler relocation belongs to Electron without a reverse mapper import",
    "MDX helpers and re-exports cannot substitute for source preparation",
  ],
};

export async function auditIntegrations({ stages, json, checkout }: AuditOptions) {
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
