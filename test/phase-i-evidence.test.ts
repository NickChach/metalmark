import { expect, test } from "vitest";
import { contract } from "./acceptance/phase-i/contract.ts";
import { verifyEvidence } from "./acceptance/phase-i/verify-evidence.ts";

test("the Phase I gate rejects absent, skipped, duplicate and unregistered evidence", () => {
  const sources = contract.flatMap(claim => claim.cases.map(item => item.evidence));
  const acceptance = sources.flatMap(source => source.suite === "acceptance" ? [{ name: source.name, status: "passed" }] : []);
  const unit = sources.flatMap(source => source.suite === "vitest" ? [{ file: source.file, name: source.name, status: "passed" }] : []);
  expect(verifyEvidence(acceptance, unit).problems).toEqual([]);

  const missing = "depth-one.chain";
  const skippedUnit = "combines targets and applies the inclusive depth boundary";
  expect(verifyEvidence(
    [...acceptance.filter(result => result.name !== missing), { name: "unregistered", status: "passed" }],
    unit.map(result => result.name === skippedUnit ? { ...result, status: "skipped" } : result),
  ).problems).toEqual([
    "impact.depth-one.chain is missing",
    "impact.depth-one.inclusive-limit is skipped",
    "Unregistered acceptance case unregistered",
  ]);
  const duplicate = acceptance.find(result => result.name === missing)!;
  expect(verifyEvidence([...acceptance, duplicate], unit).problems).toContain("Duplicate results for impact.depth-one.chain");
});
