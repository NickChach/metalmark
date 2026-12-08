# Phase I acceptance audit

Run `npm run audit:phase-i` from the repository root with the Node version in `.nvmrc` and the locked dependencies. The command typechecks the tests, runs Vitest, builds the CLI, and exercises the built CLI against independent expectations. It checks which required cases ran and fails on missing, skipped, duplicate, or failing evidence and on open sign-off items. After building, `node test/acceptance/phase-i.ts` runs the larger CLI fixture independently.

To keep a machine-readable record, send the JSON to a path outside the candidate checkout.

```sh
npm run --silent audit:phase-i -- --json > /tmp/metalmark-phase-i.json
```

The report includes the Git revision and working-tree state, installed Node and TypeScript versions, stage results, required case IDs with their observed evidence, scope decisions, and defect records.

## Reviewing the contract

The [contract](phase-i/contract.ts) maps the six deliverables in [roadmap §17](../../whitepaper.md#17-implementation-roadmap) to promises in the [root README](../../README.md). Each case identifies its expected behavior and points to evidence from a built-CLI fixture or a named Vitest test. Review both directions. Every promise needs coverage, and each required case needs a source and an independent expected answer. Record decisions about ambiguous promises in the [review record](phase-i/review.ts).

| Area | Input categories to examine | Implementation paths to review |
| --- | --- | --- |
| Ingestion and diagnostics | Root selection, inherited configs, project references, local versus external declarations, logical paths, clean and partial programs, compiler options that affect diagnostics | Compiler file metadata filters, config/program errors, solution-only warnings, diagnostic collection and deduplication |
| Symbols and signatures | Declaration and binding kinds, explicit versus inferred types, overload and implementation locations, member naming, constructor properties, callbacks, line shifts | Declaration indexing and representative selection, inferred type filtering, owner lookup, ID encoding |
| Relationships | Edge kind, import form, evidence location, declaration and owning scope, static syntax variants, unresolved and ambiguous targets | Syntax dispatch and early exits in the individual collectors. Check both false positives and omissions at shadowing, dynamic key, external target and callback boundaries. |
| Reverse traversal | Isolated nodes, chains, shared dependents, cycles, parallel edges, tied paths, target sets, depth and edge filters | Graph direction, visitation and route selection, per-target exclusions, filter application, path serialization |
| CLI and reports | Usable input, invalid options and missing inputs, clean and partial reports, unknown targets, repeated executions and controlled edits | Argument validation, build entry points, error exits, stable JSON ordering, agreement among reports |

Use the pinned compiler for diagnostics and resolution, source annotations for expected graph facts, and hand-authored graphs or an independent distance oracle for traversal. Apply representative syntax variants across multiple input categories. The matrix includes module-form variants and a controlled change to a callee. The traversal oracle enumerates every directed graph on three nodes across target sets, depth limits and relationship filters.

For each blocker, capture the failing case, trace the shared cause, add adjacent supported and excluded examples, and rerun the affected family after the fix. Record the regression case ID alongside the defect. When a blocker exposes an input category the contract missed, reopen the claims that depend on the same rule.

## Candidate decision

Run the gate on the exact clean candidate. Check that the applicable contract rows have passing evidence and the review record has no open items. Challenge the evidence with representative implementation faults in an isolated copy. Add a fresh source-derived fixture or real-project query whose expected answer was written before inspecting the tool output. Record the candidate revision, results and any remaining limits in the sign-off record. Reopen affected rows and rerun the gate whenever the candidate changes.

| Roadmap deliverable | Acceptance evidence |
| --- | --- |
| Project ingestion | The matrix checks inherited configuration, exact root and local file lists, and exclusion of external declarations. The project-ingestion tests cover path mappings, declaration files, project references, missing roots, and invalid configs. |
| Semantic symbol extraction | The matrix checks IDs and source locations for each indexed kind, stable IDs after a line shift, and an inferred field type. The symbol and parameter tests cover overloads, destructured bindings, default exports, parameter flags, and ownership. |
| Typed dependency graph | The matrix checks all ten relationship kinds. Positive cases specify the owner, target, kind, file, line, and column. Negative cases cover shadowing, ambiguous property declarations, stored callbacks, write-only accesses, and unrelated bindings. The relationship-specific tests extend this to JSX in JavaScript, CommonJS, package subpaths, callback and test registration scopes, type queries, enum members, and inferred types. |
| Reverse traversal | The matrix checks direct impact with evidence, parallel edges when present, and a two-hop call path through each module form. The traversal tests exercise cycles, ties, multiple targets, per-target traversal, edge filters, depth limits, and compact reports. |
| CLI | The matrix invokes the built inspect, symbols, calls, graph, and impact commands against a temporary project. The CLI tests cover partial and unsuccessful analyses including syntax errors, unresolved imports, solution-only configs, and unknown targets with diagnostics. |
| Machine-readable reports | The matrix parses JSON, checks graph endpoints and call-site agreement, compares parameter signatures across reports, and verifies that a signature edit produces a diagnostic on the expected caller line. CLI and graph tests also check ordering and evidence aggregation. |

The matrix repeats representative cases in four files using named imports, renamed imports, namespace imports, and imports through a re-export. Existing tests cover additional combinations, including default imports and bracket notation. The acceptance boundary follows the root README, including its exclusions for runtime dispatch, dynamic member keys, and unsupported Vitest registrations.

The built CLI checks also cover constructor parameter properties, signed numeric method names, enum and object property initializer dependencies, JSX binding defaults, and calls in computed class member names and parameter decorators.

The matrix checks function values in JSX props, calls in immediately invoked functions and accessors, tagged templates,
indexed access types, implicit enum dependency chains, and isolation between computed destructuring keys and sibling bindings.

The built CLI compares plain and type-asserted literal keys across the four module forms. It checks source-derived call sites,
member identity, relationship kinds and locations, and filtered writer results, with a runtime-key negative control. It also checks
repeatability and follows a real callee change through the graph and filtered impact.

The diagnostic comparison uses the pinned `tsc --noEmit` on a loaded dependency declaration with `skipLibCheck` on and off.
The CLI must report the same error when checking is enabled, keep the declaration outside the local source inventory, and
return a clean report after the error is removed.

## Findings at 70a7420

All 67 existing tests passed at that revision. The built CLI passed 228 of 244 acceptance checks. The 16 failures came from three issues.

| Trigger | Expected outcome | Observed outcome |
| --- | --- | --- |
| A variable stores `flag && price` | Impact on `price` includes the variable with a REFERENCES edge at the function name. | The graph omits the edge in all four files. |
| A destructuring declaration sets a default for one binding, as in `const { a = price, b: unrelated } = options` | Only the binding that takes the default references the function. | The graph also attributes the default to the sibling in all four files. |
| A named object type alias wraps its literal in parentheses, as in `type Wrapped = ({ count: number })` | The property has a stable symbol ID, and a read through a parameter of that type reaches the property. | The property node is absent in all four files, which also prevents the four expected READS paths. |

The fixes pass all 244 acceptance checks and all 68 Vitest tests. The added Vitest regression covers nested array and object defaults and the shared destructuring initializer.

# Phase II specification

Run `npm run spec:phase-ii` from the repository root. It typechecks the tests, builds the CLI, runs the experiment-session and CLI tests, then exercises the built CLI on temporary TypeScript projects. A missing graph comparison makes the command exit unsuccessfully. The [Phase II roadmap](../../whitepaper.md#phase-ii--counterfactual-refactoring) defines five deliverables.

| Deliverable | Observable behavior | Executable evidence |
| --- | --- | --- |
| Virtual filesystem overlay | A virtual edit changes what unchanged callers see. Additions and deletions affect glob discovery and import resolution, including across symlinks. Changes to observed disk inputs invalidate the baseline. | [Session tests](../experiments/typescript-experiments.test.ts) |
| Hypothetical source transformations | Delete a function, change a return type or parameters, edit an interface property, remove a selected import, rename a function, or move it between modules. Rename and move exercise both isolated and coordinated semantics. Conflicting bindings, invalid edits and incompatible options produce a failing exit and an empty report stream. | [Transformation fixtures](../fixtures/phase-ii-transformations.ts) and [CLI acceptance tests](phase-ii-transformations.ts) |
| Baseline and modified compiler diagnostics | Report introduced errors at edited positions and resolved errors at baseline positions. One edit can do both. Pre-existing errors can shift, and a no-op has an empty diagnostic delta even when the baseline has errors. | [Pinned compiler comparison](phase-ii-transformations.ts) and [CLI diagnostic payloads](../cli/cli.test.ts) |
| Dependency graph comparison | Every successful transformation reports the added and removed node IDs and typed edges in `graphDelta`, including for partially compiling projects. Compare the virtual result to ordinary graphs of two physical fixtures. Three cases also specify exact identities by hand. | [Graph comparison specs](phase-ii-graph-comparison.ts) |
| Isolated refactoring experiments | Sibling experiments can modify the same source independently. Replay an experiment after a sibling move, then recover the baseline. The CLI must preserve fixture paths and file contents on success and rejection. A fixture with a top-level throw exercises analysis without executing the application. | [Session isolation](../experiments/typescript-experiments.test.ts), [CLI acceptance tests](phase-ii-transformations.ts) |

Graph nodes use the existing IDs. A coordinated rename removes the old ID and adds the new one. Edges use their source, kind and target, so moving a surviving call down the file preserves its identity. The graph cases include changes to call, import, type and test relationships. Section 7.5 gives illustrative impact counts. The fixtures derive their expected results from the source in each case.

For a focused run, use `npm run audit:phase-ii-transformations` for the transformation and diagnostic checks, or `npm run spec:phase-ii-graph` for graph comparison.
