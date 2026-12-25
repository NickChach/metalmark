import { cliAndReportClaims } from "./contract/cli-reports.ts";
import { acceptance, type Claim } from "./contract/evidence.ts";
import { projectClaims } from "./contract/project.ts";
import { relationshipClaims } from "./contract/relationships.ts";
import { traversalClaims } from "./contract/traversal.ts";

export { deliverables } from "./contract/evidence.ts";

export const contract: readonly Claim[] = [
  ...projectClaims,
  ...relationshipClaims,
  {
    id: "graph.gaps", deliverable: "unresolved", source: "Build the dependency graph",
    promise: "Known import and call gaps have source evidence without speculative targets.",
    cases: [
      acceptance("computed", "Computed loaders and callbacks appear once in source order.", "gaps.computed"),
      acceptance("literal", "Preserve classified literal edges and diagnostics with or without gap reporting.", "gaps.literal"),
      acceptance("inline", "Inline import types retain unresolved literal evidence.", "gaps.inline"),
      acceptance("ambient", "Declared ambient types resolve consistently across import forms.", "gaps.ambient"),
      acceptance("chained", "Distinct invocations sharing a start retain independent spans.", "gaps.chained"),
      acceptance("help", "Graph and experiment help explain evidence and limitations.", "gaps.help"),
      acceptance("scope", "Report unsupported calls and original MDX sites without generated or fenced code.", "gaps.scope"),
      acceptance("shadow", "Distinguish JavaScript loaders from shadowed calls and preserve impact.", "gaps.shadow"),
    ],
  },
  ...traversalClaims,
  ...cliAndReportClaims,
];
