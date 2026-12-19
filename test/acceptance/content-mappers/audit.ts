import { createRequire } from "node:module";
import { join } from "node:path";
import type { AuditOptions } from "../audit.ts";
import { nodeCases } from "../node-cases.ts";
import { verifyCases } from "../verify-cases.ts";
import { requiredCases } from "./contract.ts";
import { vueDependencies } from "./project.ts";

export async function auditContentMappers({ json, stages, checkout }: AuditOptions) {
  const started = performance.now();
  const required = Object.entries(requiredCases).flatMap(([suite, names]) => names.map(name => ({ suite, name })));
  const failures = stages.filter(s => !s.passed).map(s => s.name + ": " + s.error);
  const observed = [];
  if (!failures.length) {
    const files = Object.keys(requiredCases).map(file => join(import.meta.dirname, file));
    for await (const result of nodeCases(files, message => failures.push(message))) observed.push(result);
  }
  const { cases, failures: caseFailures } = verifyCases(required, observed);
  failures.push(...caseFailures);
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
    console.log(cases.filter(c => c.status === "passed").length + "/" + required.length + " content mapper acceptance cases passed.");
  }
  return passed;
}
