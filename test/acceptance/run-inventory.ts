import { join } from "node:path";
import type { AuditStage } from "./audit.ts";
import { nodeCases } from "./node-cases.ts";
import { verifyCases } from "./verify-cases.ts";

export async function runInventory(
  directory: string,
  inventory: Readonly<Record<string, readonly string[]>>,
  stages: readonly AuditStage[],
  isolation: "none" | "process",
) {
  const required = Object.entries(inventory).flatMap(([suite, names]) => names.map(name => ({ suite, name })));
  const failures = stages.filter(stage => !stage.passed).map(stage => stage.name + ": " + stage.error);
  const observed = [];
  if (!failures.length) {
    const files = Object.keys(inventory).map(suite => join(directory, suite));
    for await (const result of nodeCases(files, message => failures.push(message), isolation)) observed.push(result);
  }
  const evidence = verifyCases(required, observed);
  return { cases: evidence.cases, failures: [...failures, ...evidence.failures] };
}
