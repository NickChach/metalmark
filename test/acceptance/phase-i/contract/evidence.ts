interface AcceptanceEvidence {
  suite: "acceptance";
  name: string;
}

interface UnitEvidence {
  suite: "vitest";
  file: string;
  name: string;
}

interface ContractCase {
  id: string;
  expectation: string;
  evidence: AcceptanceEvidence | UnitEvidence;
}

export const deliverables = ["ingestion", "symbols", "relationships", "unresolved", "traversal", "cli", "reports"] as const;

export interface Claim {
  id: string;
  deliverable: typeof deliverables[number];
  source: string;
  promise: string;
  cases: readonly ContractCase[];
}

export function acceptance(id: string, expectation: string, name: string): ContractCase {
  return { id, expectation, evidence: { suite: "acceptance", name } };
}

export function unit(id: string, expectation: string, file: string, name: string): ContractCase {
  return { id, expectation, evidence: { suite: "vitest", file: `test/${file}.test.ts`, name } };
}

const moduleForms = ["named", "alias", "namespace", "barrel"];

export function acrossModules(prefix: string, expectation: string) {
  return moduleForms.map(form => acceptance(form, expectation, `${prefix}.${form}.tsx`));
}
