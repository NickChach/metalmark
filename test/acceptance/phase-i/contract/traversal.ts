import { acceptance, unit, type Claim } from "./evidence.ts";

const impactSource = "Find affected symbols or files";

export const traversalClaims: readonly Claim[] = [
  {
    id: "impact.depth-one",
    deliverable: "traversal",
    source: impactSource,
    promise: "With one target and --max-depth 1, return exactly its direct dependents at distance one.",
    cases: [
      acceptance("isolated", "An isolated symbol has an empty impact report.", "depth-one.isolated"),
      acceptance("chain", "For outer → middle → target, return only middle and its call site.", "depth-one.chain"),
      acceptance("siblings-and-cycle", "Return both direct callers, exclude the target even when it participates in a cycle.",
        "depth-one.siblings-and-cycle"),
      unit("inclusive-limit", "A hand-authored cyclic graph gives the expected set at each tested depth.",
        "graph/traversal/query-options", "combines targets and applies the inclusive depth boundary"),
    ],
  },
  {
    id: "impact.shortest-path",
    deliverable: "traversal",
    source: impactSource,
    promise: "Reverse edges reach dependents once with minimum distances, stable shortest paths and source evidence.",
    cases: [
      acceptance("transitive", "A two-hop call path reaches the original declaration across imports.", "traversal.transitive-path"),
      acceptance("getter", "Impact reaches a reader through the getter that calls the changed function.", "traversal.getter-reader"),
      acceptance("binding-isolation", "Impact on a computed key skips a sibling binding's consumer.", "traversal.binding-isolation"),
      acceptance("retarget-after-edit", "Changing a call removes the old edge and moves filtered caller impact.", "traversal.retargeted-call"),
      unit("cycle-and-tie", "The hand-authored cyclic graph yields the exact distances and expected tied path.", "graph/traversal/shortest-paths",
        "finds minimum distances and returns shortest paths in dependency direction through cycles"),
      unit("small-graph-oracle", "All three-node graphs agree with independently computed distances across targets, filters and depth limits.",
        "graph/traversal/oracle", "matches independent shortest distances for every directed graph on three nodes"),
      unit("parallel", "Keep parallel edges with their own evidence on the chosen route.", "graph/traversal/shortest-paths",
        "reports parallel edges on each selected hop with their own evidence"),
    ],
  },
  {
    id: "impact.options",
    deliverable: "traversal",
    source: impactSource,
    promise: "Filters, multiple targets, compact output and per-target traversal compose with depth and path selection.",
    cases: [
      unit("filtered-route", "Find the nearest allowed path with disallowed edge kinds removed.", "graph/traversal/shortest-paths",
        "finds the shortest available path using only the requested edge kinds"),
      unit("combined", "Choose the nearest target when more than one can be reached.", "graph/traversal/query-options",
        "picks the nearest of multiple targets when both paths are within reach"),
      unit("per-target", "Each target gets a separate traversal which can go through another selected target.", "graph/traversal/query-options",
        "reports each target independently, including paths through another selected target"),
      unit("compact", "Filters still apply to compact combined and per-target reports.", "graph/traversal/query-options",
        "filters edge kinds and omits paths in compact combined and per-target reports"),
      unit("cli-options", "The CLI passes the depth and kind filter into traversal and includes matching path evidence.", "cli/impact-options",
        "impact filters edge kinds and stops at the requested depth"),
      unit("cli-per-target", "The CLI serializes each requested target and its own dependents.", "cli/impact-options",
        "impact --per-target prints a JSON report for each requested symbol"),
    ],
  },
];
