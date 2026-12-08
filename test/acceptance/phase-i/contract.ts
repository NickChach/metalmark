import { cliAndReportClaims } from "./contract/cli-reports.ts";
import type { Claim } from "./contract/evidence.ts";
import { projectClaims } from "./contract/project.ts";
import { relationshipClaims } from "./contract/relationships.ts";
import { traversalClaims } from "./contract/traversal.ts";

export { deliverables } from "./contract/evidence.ts";

export const contract: readonly Claim[] = [
  ...projectClaims,
  ...relationshipClaims,
  ...traversalClaims,
  ...cliAndReportClaims,
];
