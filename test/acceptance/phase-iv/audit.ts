import { join } from "node:path";
import type { AuditOptions } from "../audit.ts";
import { nodeCases } from "../node-cases.ts";
import { verifyCases } from "../verify-cases.ts";
import { requiredCases, testCases } from "./contract.ts";

export async function auditPhaseIV({ json, stages, checkout }: AuditOptions, testsOnly = false) {
  const inventory = testsOnly ? testCases : requiredCases;
  const required = Object.entries(inventory).flatMap(([suite, names]) => names.map(name => ({ suite, name })));
  const failures = stages.filter(stage => !stage.passed).map(stage => stage.name + ": " + stage.error);
  const observed = [];
  if (!failures.length) {
    const files = Object.keys(inventory).map(suite => join(import.meta.dirname, suite));
    // Phase II already used the in-process runner during a release audit.
    for await (const result of nodeCases(files, message => failures.push(message), "process")) observed.push(result);
  }
  const evidence = verifyCases(required, observed);
  failures.push(...evidence.failures);
  const passed = failures.length === 0;
  if (json) {
    console.log(JSON.stringify({ ...checkout, stages, passed, cases: evidence.cases, failures }, null, 2));
  } else {
    for (const failure of failures) console.error("FAIL", failure);
    const errors = new Map<string, number>();
    for (const { item, status, result } of evidence.cases) {
      if (status === "passed") console.log("PASS", item.name);
      else if (result?.error) errors.set(result.error, (errors.get(result.error) ?? 0) + 1);
    }
    for (const [error, count] of errors) console.error(count > 1 ? `(${count} cases) ${error}` : error);
    const count = evidence.cases.filter(item => item.status === "passed").length;
    const label = testsOnly ? "test prioritisation and discovery" : "Phase IV";
    console.log(count + "/" + required.length + " required " + label + " cases passed.");
  }
  return passed;
}
