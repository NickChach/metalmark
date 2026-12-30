import type { AuditOptions } from "../audit.ts";
import { runInventory } from "../run-inventory.ts";

const inventory = {
  "enforcement.ts": [
    "rejects missing public import evidence even when the target still has other imports",
    "all permitted consumers can import and re-export public values and types",
    "private imports and re-exports fail at the exact site under the expected entry rule",
  ],
  "entry-points.ts": [
    "rejects restricted or warning-only cycle detection",
    "the policy validates and preserves default dependency and cycle relationships",
    "strict checking stays within the MET-31 coverage baseline",
    "strict inspection binds every public module to exactly one owner",
    "architecture documentation matches public modules and permitted consumers",
    "each reusable component declares public modules for its consumers",
    "the CLI has no public interface or incoming imports",
    "rejects unused Dashboard access to Experiments",
    "rejects missing and incorrect documented consumers",
    "Project enters Graph only through source identity",
    "dashboard server and reporting retain their single entry points",
    "all cross-component imports use permitted public modules",
    "strict checking enforces every entry rule with complete coverage",
  ],
};

export async function auditInterfaces({ stages, json, checkout }: AuditOptions) {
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
