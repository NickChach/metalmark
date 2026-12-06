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

export const deliverables = ["ingestion", "symbols", "relationships", "traversal", "cli", "reports"] as const;

interface Claim {
  id: string;
  deliverable: typeof deliverables[number];
  source: string;
  promise: string;
  cases: readonly ContractCase[];
}

function acceptance(id: string, expectation: string, name: string): ContractCase {
  return { id, expectation, evidence: { suite: "acceptance", name } };
}

function unit(id: string, expectation: string, file: string, name: string): ContractCase {
  return { id, expectation, evidence: { suite: "vitest", file: `test/${file}.test.ts`, name } };
}

const moduleForms = ["named", "alias", "namespace", "barrel"];

function acrossModules(prefix: string, expectation: string) {
  return moduleForms.map(form => acceptance(form, expectation, `${prefix}.${form}.tsx`));
}

const graphSource = "Build the dependency graph";
const impactSource = "Find affected symbols or files";
const symbolSource = "List symbols";
const projectSource = "Inspect a TypeScript project";

const relationships = [
  ["CALLS", "Resolve direct calls, constructions and tags at supported execution sites. Respect shadowing and stored callback boundaries.", [
    acceptance("function-construction", "New expressions reach named JavaScript functions across direct, aliased and namespace imports, excluding shadowed parameters.",
      "calls.function-construction"),
    unit("overload", "The compiler-selected signature identifies the correct declaration across files.",
      "analysis/relationships/calls/typescript-calls",
      "uses the selected signature when ambient overloads live in different files"),
    unit("method", "Instance, inherited, this and super calls resolve to their declared methods.",
      "analysis/relationships/calls/typescript-calls",
      "traces class method calls to their declared targets and through their bodies"),
    unit("scope", "Skip shadowed and external targets and nested execution scopes.", "analysis/relationships/calls/typescript-calls",
      "respects shadowing, nested execution scopes and the local project boundary"),
  ]],
  ["IMPORTS", "Link static ES loads and re-exports, literal dynamic loads, CommonJS loads and import-equals to files or package identities.", [
    unit("resolution", "Group subpaths, resolve local mappings and retain literal relative fallbacks with their evidence.",
      "analysis/relationships/typescript-imports",
      "tracks package subpaths, local files, and import evidence through file-level impact"),
    unit("path-mapped-package", "Direct and path-mapped imports to the same installed package share an ID.",
      "analysis/relationships/typescript-imports",
      "groups path-mapped external imports with direct imports of the same installed package"),
    unit("require", "Distinguish literal CommonJS loads from computed or shadowed ones.", "analysis/relationships/typescript-imports",
      "resolves literal dynamic imports and CommonJS loads in the project snapshot"),
    unit("import-equals", "Classify runtime and type-only import-equals by their syntax.", "analysis/relationships/typescript-imports",
      "tracks runtime and type-only import-equals declarations"),
  ]],
  ["REFERENCES", "Trace a local named function taken as a value through supported value contexts and to the appropriate owner.", [
    unit("value-contexts", "An imported function used in arguments, properties and returns retains its original identity.",
      "analysis/typescript-graph",
      "traces passing, storing and returning a function through its imported name"),
    unit("namespace-binding", "A static namespace destructuring binding reaches the export.",
      "analysis/relationships/values/typescript-variable-dependencies",
      "reads a namespace export when assigning it to a local binding"),
  ]],
  ["RENDERS", "Trace local JSX component declarations from the enclosing symbol, with source evidence at the tag.", [
    unit("tsx", "Resolve the local component in the supported import forms and skip intrinsic and out-of-scope tags.",
      "analysis/relationships/typescript-jsx-dependencies",
      "resolves TSX component bindings and traces render paths with one location per tag"),
    unit("jsx", "Recognize components in JavaScript when JSX files are in the project.", "analysis/relationships/typescript-jsx-dependencies",
      "finds render dependencies in JavaScript projects with JSX enabled"),
  ]],
  ["READS", "Trace reads of indexed values and statically named, uniquely resolved properties, including destructured source properties.", [
    unit("property-identity", "Distinct receivers of the same declared property share its graph ID.",
      "analysis/relationships/values/typescript-variable-dependencies",
      "traces writes and reads through different receivers to one declared property"),
    unit("binding", "Map static destructuring keys to source properties.", "analysis/relationships/values/typescript-variable-dependencies",
      "resolves static object binding keys to the source property"),
    acceptance("enum-chain", "Implicit members depend on the preceding value, and an explicit value resets the chain.", "traversal.enum-chain"),
  ]],
  ["WRITES", "Trace assignments and mutations with the correct write and read distinction, property identity, and owner.", [
    unit("access-modes", "Assignment, compound assignment, and receiver reads have distinct effects.",
      "analysis/relationships/values/typescript-variable-dependencies",
      "distinguishes reads, writes, and assignments to properties of a variable"),
    unit("private-key", "Public quoted names and private names resolve to their own members.",
      "analysis/relationships/values/typescript-variable-dependencies",
      "keeps private and quoted public member keys distinct"),
  ]],
  ["TYPE_DEPENDS_ON", "Trace explicit and supported inferred type dependencies with declaration or reference evidence.", [
    unit("explicit", "Annotations, type arguments, and type declarations reach local types.",
      "analysis/relationships/types/typescript-type-dependencies",
      "resolves explicit type references and follows them alongside calls"),
    unit("queries", "Type queries and asserted named bases resolve to the original declarations.",
      "analysis/relationships/types/typescript-type-dependencies",
      "tracks dependencies from type queries and asserted named bases"),
    unit("returns", "Inferred function and method returns reach the named types they expose.",
      "analysis/relationships/types/typescript-type-dependencies",
      "finds local type dependencies through inferred return types"),
    unit("getter", "An inferred getter's shared property has a dependency on its return type.",
      "analysis/relationships/types/typescript-type-dependencies",
      "includes inferred getters in type impact for their shared property nodes"),
    unit("signature", "Anonymous inferred call and construct signatures retain dependencies from inputs and outputs.",
      "analysis/relationships/types/typescript-type-dependencies",
      "tracks parameter and return types inside inferred callable properties"),
    unit("recursive", "Independent instantiations of recursive signatures still reach distinct targets.",
      "analysis/relationships/types/typescript-type-dependencies",
      "follows independent instantiations of a recursive callable type"),
  ]],
  ["EXTENDS", "Trace direct named class and interface bases, including declaration-only classes, while preserving type dependencies on arguments.", [
    unit("heritage-arguments", "Named bases and their type arguments contribute different edge kinds.",
      "analysis/relationships/types/typescript-type-dependencies",
      "traces enum members, named bases, and implemented types through aliases"),
  ]],
  ["IMPLEMENTS", "Trace direct named local types from class implements clauses, including abstract classes.", []],
  ["TESTS", "Trace supported Vitest registrations and direct invocations inside inline test callbacks, with call-site evidence.", [
    unit("registration-boundary", "Named and namespace bindings, nested suites and .only work with supported callbacks. Excluded registrations are absent.",
      "analysis/relationships/typescript-tests", "traces direct calls in Vitest callbacks to test files through impact"),
  ]],
] as const;

export const contract: readonly Claim[] = [
  {
    id: "ingestion.files",
    deliverable: "ingestion",
    source: projectSource,
    promise: "Report the selected config chain, roots, and compiler-loaded local files with config-relative paths.",
    cases: [
      acceptance("configured", "An inherited config selects exact roots and follows imports while excluding external declarations.", "ingestion.configured-files"),
      unit("path-mapping", "Paths and included local declaration files match the configured program.", "project/project-ingestion",
        "ingestion honors inherited configuration and lists files reached through imports"),
      ...[false, true].map(preserve => unit(`preserve-symlinks-${preserve}`, "Keep the logical paths selected by the compiler.",
        "project/project-ingestion",
        `tracks each compiler path to a directory symlink target with preserveSymlinks=${preserve}`)),
    ],
  },
  {
    id: "ingestion.config-boundaries",
    deliverable: "ingestion",
    source: projectSource,
    promise: "Expose direct project references and reject invalid configs and missing configured files with compiler diagnostics.",
    cases: [
      unit("references", "List direct references and analyze a referenced config separately.", "project/project-ingestion",
        "ingestion reports direct project references in a solution config"),
      unit("invalid-config", "Report a TypeScript error for an invalid config.", "project/project-ingestion",
        "ingestion reports TypeScript diagnostics for invalid configuration"),
      ...["missing.ts", "missing"].map(file => unit(file.endsWith(".ts") ? "missing-with-extension" : "missing-without-extension",
        "Reject a missing root with its compiler diagnostic.",
        "project/project-ingestion", `ingestion rejects a missing configured file ${file}`)),
    ],
  },
  {
    id: "symbols.declarations",
    deliverable: "symbols",
    source: symbolSource,
    promise: "Index supported top-level declarations, member declarations, and individual bindings with source-derived IDs and locations.",
    cases: [
      ...acrossModules("symbols.declarations", "Check declaration kinds, IDs, positions and representative inferred types."),
      unit("bindings", "Destructuring produces separate declarations for the names introduced.", "analysis/symbols/typescript-symbols",
        "extracts named top-level declarations and individual destructured bindings"),
      unit("overload", "Report the implementation location for a same-file overloaded function.", "analysis/symbols/typescript-symbols",
        "overloads produce one symbol located at the implementation when present"),
      unit("method-overload", "Distinguish static and instance declaration locations.", "analysis/symbols/typescript-symbols",
        "distinguishes static methods from instance overloads and locates their implementations"),
      unit("escaped-ids", "Names and source paths containing separators keep distinct IDs.", "analysis/typescript-graph",
        "preserves distinct symbol IDs for enum members and file paths with separators"),
      acceptance("line-shift", "Adding a line shifts only locations in that module and leaves IDs intact.", "symbols.line-shift"),
    ],
  },
  {
    id: "symbols.signatures",
    deliverable: "symbols",
    source: symbolSource,
    promise: "Report compiler-resolved parameter types and flags at supported callable declarations with their location and owner IDs.",
    cases: [
      ...acrossModules("symbols.parameters", "Report the shadowing callable's name, type, flags, location and owner."),
      unit("callable-kinds", "Cover declarations, overloads, callables and nested callbacks.", "analysis/symbols/typescript-parameters",
        "reports parameter types for callable declarations regardless of return annotations or symbol indexing"),
      unit("binding-owners", "A signature in a binding default belongs to the supplied bindings.", "analysis/symbols/typescript-parameters",
        "attributes parameter signatures in destructuring defaults to the affected bindings"),
    ],
  },
  ...relationships.map(([kind, promise, cases]): Claim => ({
    id: `graph.${kind}`, deliverable: "relationships", source: graphSource, promise,
    cases: [...acrossModules(`relationships.${kind}`, "Check exact owner, target, relationship kind and evidence in graph and impact."), ...cases],
  })),
  {
    id: "graph.key-equivalence",
    deliverable: "relationships",
    source: graphSource,
    promise: "Static literal keys retain identity through parentheses and type-only syntax. Computed runtime keys remain outside static resolution.",
    cases: [
      acceptance("assertion-parity", "Replacing plain keys with asserted literals preserves IDs, edge identities and the filtered writer set.",
        "relationships.literal-keys"),
      unit("wrappers", "Wrapped and optional literal accesses resolve to the same declaration.",
        "analysis/relationships/values/typescript-variable-dependencies",
        "finds value dependencies through wrapped and optional literal keys"),
    ],
  },
  {
    id: "impact.depth-one",
    deliverable: "traversal",
    source: impactSource,
    promise: "With one target and --max-depth 1, return exactly its direct dependents at distance one.",
    cases: [
      {
        id: "isolated",
        expectation: "An isolated symbol has an empty impact report.",
        evidence: { suite: "acceptance", name: "depth-one.isolated" },
      },
      {
        id: "chain",
        expectation: "For outer → middle → target, return only middle and its call site.",
        evidence: { suite: "acceptance", name: "depth-one.chain" },
      },
      {
        id: "siblings-and-cycle",
        expectation: "Return both direct callers, exclude the target even when it participates in a cycle.",
        evidence: { suite: "acceptance", name: "depth-one.siblings-and-cycle" },
      },
      {
        id: "inclusive-limit",
        expectation: "A hand-authored cyclic graph gives the expected set at each tested depth.",
        evidence: {
          suite: "vitest",
          file: "test/graph/dependency-traversal.test.ts",
          name: "combines targets and applies the inclusive depth boundary",
        },
      },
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
      unit("cycle-and-tie", "The hand-authored cyclic graph yields the exact distances and expected tied path.", "graph/dependency-traversal",
        "finds minimum distances and returns shortest paths in dependency direction through cycles"),
      unit("small-graph-oracle", "All three-node graphs agree with independently computed distances across targets, filters and depth limits.",
        "graph/dependency-traversal-oracle", "matches independent shortest distances for every directed graph on three nodes"),
      unit("parallel", "Keep parallel edges with their own evidence on the chosen route.", "graph/dependency-traversal",
        "reports parallel edges on each selected hop with their own evidence"),
    ],
  },
  {
    id: "impact.options",
    deliverable: "traversal",
    source: impactSource,
    promise: "Filters, multiple targets, compact output and per-target traversal compose with depth and path selection.",
    cases: [
      unit("filtered-route", "Find the nearest allowed path with disallowed edge kinds removed.", "graph/dependency-traversal",
        "finds the shortest available path using only the requested edge kinds"),
      unit("combined", "Choose the nearest target when more than one can be reached.", "graph/dependency-traversal",
        "picks the nearest of multiple targets when both paths are within reach"),
      unit("per-target", "Each target gets a separate traversal which can go through another selected target.", "graph/dependency-traversal",
        "reports each target independently, including paths through another selected target"),
      unit("compact", "Filters still apply to compact combined and per-target reports.", "graph/dependency-traversal",
        "filters edge kinds and omits paths in compact combined and per-target reports"),
      unit("cli-options", "The CLI passes the depth and kind filter into traversal and includes matching path evidence.", "cli/cli",
        "impact filters edge kinds and stops at the requested depth"),
      unit("cli-per-target", "The CLI serializes each requested target and its own dependents.", "cli/cli",
        "impact --per-target prints a JSON report for each requested symbol"),
    ],
  },
  {
    id: "cli.calls",
    deliverable: "cli",
    source: "Resolve calls",
    promise: "The built calls command emits caller ID, target ID and one-based source evidence for each supported call site.",
    cases: acrossModules("cli.calls", "Check each annotated call site and respect the fixture's negative controls."),
  },
  {
    id: "cli.invalid-input",
    deliverable: "cli",
    source: impactSource,
    promise: "Reject missing inputs, invalid traversal options and unknown targets on clean projects with exit status one.",
    cases: [
      acceptance("no-project", "Require a tsconfig path for project commands.", "cli.no-project"),
      acceptance("no-symbol", "Require a target ID for impact.", "cli.no-symbol"),
      acceptance("invalid-depth", "Reject a negative depth before running traversal.", "cli.invalid-depth"),
      acceptance("invalid-kind", "Reject an unknown edge filter before running traversal.", "cli.invalid-kind"),
      acceptance("unknown-target", "Explain the failed lookup when the configured project has no diagnostics.", "cli.unknown-target"),
    ],
  },
  {
    id: "cli.partial-results",
    deliverable: "cli",
    source: projectSource,
    promise: "Usable partial reports include compiler diagnostics. A failed target lookup with diagnostics produces a structured error and exit status one.",
    cases: [
      unit("partial", "A known target yields a report including syntax and unresolved-import diagnostics.", "cli/cli",
        "impact includes syntax and unresolved import errors in a partial report"),
      unit("solution", "The solution warning survives a failed lookup and accompanies the structured error.", "cli/cli",
        "solution config reports why the graph is empty and why impact cannot resolve a target"),
    ],
  },
  {
    id: "reports.diagnostics",
    deliverable: "reports",
    source: projectSource,
    promise: "Diagnostics reflect the configured program, use config-relative locations, and clear after the underlying error is fixed.",
    cases: [
      acceptance("checked-declaration", "With skipLibCheck false, match the pinned compiler's declaration diagnostic.", "diagnostics.skip-lib-check.false"),
      acceptance("skipped-declaration", "With skipLibCheck true, match the compiler's empty diagnostics.", "diagnostics.skip-lib-check.true"),
      acceptance("recovery", "Removing a declaration error clears the diagnostics.", "diagnostics.recovery"),
      ...acrossModules("diagnostics.signature-change", "After a signature change, the expected call site receives a diagnostic."),
      unit("deduplication", "A diagnostic reported by overlapping compiler passes appears once.", "project/project-ingestion",
        "ingestion lists each overlapping compiler diagnostic once"),
      ...["declaration", "composite"].map(option => unit(option, "Report errors discovered during declaration checking.",
        "project/project-ingestion",
        `ingestion reports declaration diagnostics with {"${option}":true}`)),
    ],
  },
  {
    id: "reports.integrity",
    deliverable: "reports",
    source: graphSource,
    promise: "Machine-readable reports agree on symbol identity, call sites and parameter signatures, preserve evidence and repeat for identical input.",
    cases: [
      acceptance("graph", "Graph nodes include all symbols, have unique IDs, and contain every endpoint.", "reports.graph-integrity"),
      acceptance("parameters", "Graph and symbols reports return identical parameter signatures.", "reports.parameter-agreement"),
      acceptance("calls", "Graph call sites and the calls report match in both directions.", "reports.call-agreement"),
      acceptance("target-ids", "The impact report identifies the requested target.", "reports.targets"),
      acceptance("repeatability", "Unchanged input yields identical graph data.", "reports.repeatability"),
      unit("aggregation", "A dependency edge aggregates multiple sites, retains self-dependencies and keeps isolated symbols.",
        "analysis/typescript-graph",
        "builds one typed edge per dependency and preserves call sites, recursion and isolated symbols"),
      unit("order", "Evidence sorts by file, line, and column.",
        "graph/dependency-graph", "sorts evidence on a shared edge by file, line, and column"),
    ],
  },
];
