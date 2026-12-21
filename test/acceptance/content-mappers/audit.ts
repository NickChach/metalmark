import { createRequire } from "node:module";
import type { AuditOptions } from "../audit.ts";
import { runInventory } from "../run-inventory.ts";
import { requiredCases } from "./contract.ts";
import { vueDependencies } from "./project.ts";

export async function auditContentMappers({ json, stages, checkout }: AuditOptions) {
  const started = performance.now();
  const { cases, failures } = await runInventory(import.meta.dirname, requiredCases, stages, "none");
  const versions = { node: process.version, typescript: createRequire(import.meta.url)("typescript/package.json").version };
  try {
    Object.assign(versions, vueDependencies().versions);
  } catch (error) {
    failures.push(String(error));
  }
  const passed = failures.length === 0;
  if (json) {
    console.log(JSON.stringify({ ...checkout, versions, stages, passed, cases, failures,
      elapsedMs: Math.round(performance.now() - started) }, null, 2));
  } else {
    for (const { item, status, result } of cases) {
      if (status === "passed") console.log("PASS", item.name);
      else if (result?.error) console.error(item.name, result.error);
    }
    for (const failure of failures) console.error("FAIL", failure);
    console.log(cases.filter(c => c.status === "passed").length + "/" + cases.length + " content mapper acceptance cases passed.");
  }
  return passed;
}
