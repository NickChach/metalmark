import { verifyCases } from "../verify-cases.ts";
import { contract, deliverables } from "./contract.ts";

export interface AcceptanceResult { name: string; status: string; error?: string; assertions?: number }
interface UnitResult extends AcceptanceResult { file: string }

export function verifyEvidence(acceptance: readonly AcceptanceResult[], unit: readonly UnitResult[]) {
  const problems: string[] = [];
  const claims = new Set<string>();
  const caseIds = new Set<string>();
  for (const deliverable of deliverables) {
    if (!contract.some(claim => claim.deliverable === deliverable)) problems.push(`No claims for ${deliverable}`);
  }
  const requirements = contract.flatMap(claim => {
    if (claims.has(claim.id)) problems.push(`Duplicate claim ${claim.id}`);
    claims.add(claim.id);
    if (!claim.cases.length) problems.push(`Claim ${claim.id} has no cases`);
    return claim.cases.map(item => {
      const id = `${claim.id}.${item.id}`;
      if (caseIds.has(id)) problems.push(`Duplicate case ${id}`);
      caseIds.add(id);
      const { evidence } = item;
      const suite = evidence.suite === "acceptance" ? "acceptance" : evidence.file;
      return { id, deliverable: claim.deliverable, expectation: item.expectation, evidence, suite, name: evidence.name };
    });
  });
  const observed = [
    ...acceptance.map(result => ({ ...result, suite: "acceptance" })),
    ...unit.map(result => ({ ...result, suite: result.file })),
  ];
  const checked = verifyCases(requirements, observed, {
    label: item => item.id,
    // Phase I deliberately claims only a subset of the full Vitest run.
    unexpected: result => result.suite === "acceptance" ? `Unregistered acceptance case ${result.name}` : undefined,
  });
  problems.push(...checked.failures);
  const cases = checked.cases.map(({ item: { id, deliverable, expectation, evidence }, status, result }) => ({
    id, deliverable, expectation, evidence, status, assertions: result?.assertions, error: result?.error,
  }));
  return { cases, problems };
}
