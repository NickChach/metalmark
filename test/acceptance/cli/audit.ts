import type { AuditOptions } from "../audit.ts";
import { runInventory } from "../run-inventory.ts";

const inventory = {
  "commands.ts": ["command discovery and help", "command help and analytical command coverage", "invalid flags and missing project"],
  "workflows.ts": [
    "inspect", "symbols", "calls", "calls-expanded", "graph", "graph-expanded", "graph-revision",
    "impact", "impact-filtered", "cycles", "tests", "tests-changes", "diff",
    "experiment", "experiment-expanded", "graph-empty", "impact-unknown", "impact-diagnostics",
    "return-type", "parameters", "interface-property", "remove-import", "rename", "move-to",
  ],
  "boundaries.ts": [
    "CLI allows only Application and Dashboard and Application can dispatch experiments",
    "strict analysis confirms workflow boundaries",
  ],
};

export async function auditCli({ stages, json, checkout }: AuditOptions) {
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
