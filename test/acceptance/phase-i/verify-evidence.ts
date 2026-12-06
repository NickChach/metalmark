import { contract, deliverables } from "./contract.ts";

export interface AcceptanceResult { name: string; status: string; error?: string; assertions?: number }
interface UnitResult extends AcceptanceResult { file: string }

export function verifyEvidence(acceptance: readonly AcceptanceResult[], unit: readonly UnitResult[]) {
  const problems: string[] = [];
  const claims = new Set<string>();
  const caseIds = new Set<string>();
  const requiredAcceptance = new Set<string>();
  for (const deliverable of deliverables) {
    if (!contract.some(claim => claim.deliverable === deliverable)) problems.push(`No claims for ${deliverable}`);
  }
  const cases = contract.flatMap(claim => {
    if (claims.has(claim.id)) problems.push(`Duplicate claim ${claim.id}`);
    claims.add(claim.id);
    if (!claim.cases.length) problems.push(`Claim ${claim.id} has no cases`);
    return claim.cases.map(item => {
      const id = `${claim.id}.${item.id}`;
      if (caseIds.has(id)) problems.push(`Duplicate case ${id}`);
      caseIds.add(id);
      const { evidence } = item;
      if (evidence.suite === "acceptance") requiredAcceptance.add(evidence.name);
      const matches = evidence.suite === "acceptance"
        ? acceptance.filter(result => result.name === evidence.name)
        : unit.filter(result => result.file === evidence.file && result.name === evidence.name);
      if (matches.length > 1) problems.push(`Duplicate results for ${id}`);
      const status = matches.length === 1 ? matches[0].status : "missing";
      if (status !== "passed") problems.push(`${id} is ${status}`);
      return { id, deliverable: claim.deliverable, expectation: item.expectation, evidence, status,
        assertions: matches[0]?.assertions, error: matches[0]?.error };
    });
  });
  for (const { name } of acceptance) {
    if (!requiredAcceptance.has(name)) problems.push(`Unregistered acceptance case ${name}`);
  }
  return { cases, problems };
}
