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
  const registered = new Map<string, string>();
  const key = (suite: string, name: string) => JSON.stringify([suite, name]);
  const requirements = contract.flatMap(({ deliverable, suite, cases }) => {
    if (!cases.length) failures.push(`No cases for ${deliverable} in ${suite}`);
    return cases.map(name => ({ deliverable, suite, name }));
  });
  const cases = requirements.map(requirement => {
    const { suite, name } = requirement;
    const id = key(suite, name);
    if (registered.has(id)) failures.push(`Duplicate requirement ${suite} / ${name}`);
    const matches = observed.filter(result => result.suite === suite && result.name === name);
    const status = matches.length > 1 ? "duplicate" : matches[0]?.status ?? "missing";
    registered.set(id, status);
    if (status !== "passed") failures.push(`${suite} / ${name} is ${status}`);
    return { ...requirement, status, error: matches[0]?.error };
  });
  for (const { suite, name, error } of observed) {
    if (!registered.has(key(suite, name))) failures.push(`Unregistered case ${suite} / ${name}${error ? `: ${error}` : ""}`);
  }
  for (const item of [...defects, ...scopeDecisions]) {
    if (item.status === "open") failures.push(`${item.id} remains open`);
    else if (!item.evidence.length || item.evidence.some(([suite, name]) => registered.get(key(suite, name)) !== "passed")) {
      failures.push(`${item.id} lacks passing evidence`);
    }
  }
  return { cases, failures };
}
