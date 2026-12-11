import { verifyCases } from "../verify-cases.ts";
import { contract } from "./contract.ts";
import { defects, scopeDecisions } from "./review.ts";

export interface AcceptanceResult {
  suite: string;
  name: string;
  status: "passed" | "failed" | "skipped" | "todo";
  error?: string;
}

export function verifyEvidence(observed: readonly AcceptanceResult[]) {
  const failures: string[] = [];
  const requirements = contract.flatMap(({ deliverable, suite, cases }) => {
    if (!cases.length) failures.push(`No cases for ${deliverable} in ${suite}`);
    return cases.map(name => ({ deliverable, suite, name }));
  });
  const evidence = verifyCases(requirements, observed);
  failures.push(...evidence.failures);
  const cases = evidence.cases.map(({ item, status, result }) => ({ ...item, status, error: result?.error }));
  for (const item of [...defects, ...scopeDecisions]) {
    if (item.status === "open") failures.push(`${item.id} remains open`);
    else if (!item.evidence.length || item.evidence.some(([suite, name]) => !evidence.passed(suite, name))) {
      failures.push(`${item.id} lacks passing evidence`);
    }
  }
  return { cases, failures };
}
