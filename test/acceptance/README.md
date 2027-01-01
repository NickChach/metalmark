# Fresh npm installation

Run `npm run test:install` from the repository root with both sets of build dependencies installed.
The check runs `npm pack` with its normal build hook, installs the tarball in a temporary Git project and invokes
the executable in that project's `node_modules/.bin`. It verifies a caller, the dashboard homepage, the project graph
and a Git comparison after editing the callee. It needs npm registry access and an available loopback port.

The Ubuntu job runs alongside the full audit on pushes to `main`, pull requests targeting `main` and manual runs.
It uses a separate checkout because packaging rebuilds `dist`.

# Phase I acceptance audit

Run `npm run audit` from the repository root with the Node version in `.nvmrc` and the locked dependencies to run the release checks for Phases I–III and test prioritisation. It typechecks the source and tests and builds the CLI once. Install the visualiser dependencies and Chromium for the browser checks.

```sh
npm ci --prefix visualiser
npm exec -- playwright-core install --only-shell chromium
```

Run `npm run audit -- phase-i` to run Phase I alone. It runs Vitest and exercises the built CLI against independent expectations. It checks which required cases ran and fails on missing, skipped, duplicate, or failing evidence and on open sign-off items. After building, `node test/acceptance/phase-i/matrix/run.ts` runs the larger CLI fixture independently.

To keep a machine-readable record, send the JSON to a path outside the candidate checkout.

```sh
npm run --silent audit -- phase-i --json > /tmp/metalmark-phase-i.json
```

The report includes the Git revision and working-tree state, installed Node and TypeScript versions, stage results, required case IDs with their observed evidence, scope decisions, and defect records.

## Reviewing the contract

The [contract](phase-i/contract.ts) maps the seven deliverables in [roadmap §17](../../whitepaper.md#17-implementation-roadmap) to promises in the [root README](../../README.md). Each case identifies its expected behavior and points to evidence from a built-CLI fixture or a named Vitest test. Review both directions. Every promise needs coverage, and each required case needs a source and an independent expected answer. Record decisions about ambiguous promises in the [review record](phase-i/review.ts).

| Area | Input categories to examine | Implementation paths to review |
| --- | --- | --- |
| Ingestion and diagnostics | Root selection, inherited configs, project references, local versus external declarations, logical paths, clean and partial programs, compiler options that affect diagnostics | Compiler file metadata filters, config/program errors, solution-only warnings, diagnostic collection and deduplication |
| Symbols and signatures | Declaration and binding kinds, explicit versus inferred types, overload and implementation locations, member naming, constructor properties, callbacks, line shifts | Declaration indexing and representative selection, inferred type filtering, owner lookup, ID encoding |
| Unresolved relationships | Computed loaders, inline import types, callback ranges, independent call reasons and destinations, literal resolution, external packages, shadowing and CLI help | [Exact sites, retained edges, diagnostics, opt-in and deterministic reports](phase-i/unresolved.ts) |
| Relationships | Edge kind, import form, evidence location, declaration and owning scope, static syntax variants, unresolved and ambiguous targets | Syntax dispatch and early exits in the individual collectors. Check both false positives and omissions at shadowing, dynamic key, external target and callback boundaries. |
| Reverse traversal | Isolated nodes, chains, shared dependents, cycles, parallel edges, tied paths, target sets, depth and edge filters | Graph direction, visitation and route selection, per-target exclusions, filter application, path serialization |
| CLI and reports | Usable input, invalid options and missing inputs, clean and partial reports, unknown targets, repeated executions and controlled edits | Argument validation, build entry points, error exits, stable JSON ordering, agreement among reports |

Use the pinned compiler for diagnostics and resolution, source annotations for expected graph facts, and hand-authored graphs or an independent distance oracle for traversal. Apply representative syntax variants across multiple input categories. The matrix includes module-form variants and a controlled change to a callee. The traversal oracle enumerates every directed graph on three nodes across target sets, depth limits and relationship filters.

For each blocker, capture the failing case, trace the shared cause, add adjacent supported and excluded examples, and rerun the affected family after the fix. Record the regression case ID alongside the defect. When a blocker exposes an input category the contract missed, reopen the claims that depend on the same rule.

## Candidate decision

Run the gate on the exact clean candidate. Check that the applicable contract rows have passing evidence and the review record has no open items. Challenge the evidence with representative implementation faults in an isolated copy. Add a fresh source-derived fixture or real-project query whose expected answer was written before inspecting the tool output. Record the candidate revision, results and any remaining limits in the sign-off record. Reopen affected rows and rerun the gate whenever the candidate changes.

| Roadmap deliverable | Acceptance evidence |
| --- | --- |
| Project ingestion | The matrix checks inherited configuration, exact root and local file lists, and exclusion of external declarations. The project configuration and diagnostics suites cover path mappings, declaration files, project references, missing roots, and invalid configs. |
| Semantic symbol extraction | The matrix checks IDs and source locations for each indexed kind, stable IDs after a line shift, and an inferred field type. The symbol and parameter tests cover overloads, destructured bindings, default exports, parameter flags, and ownership. |
| Typed dependency graph | The matrix checks ten TypeScript relationship kinds. Positive cases specify the owner, target, kind, file, line, and column. Negative cases cover shadowing, ambiguous property declarations, write-only accesses, and unrelated bindings. Focused fixtures cover Electron channels, JSX in JavaScript, CommonJS, package subpaths, callback and test registration scopes, type queries, enum members, and inferred types. |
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

The MDX acceptance case exercises the built CLI on a project with an invalid document, a standalone document, and documents in
excluded directories. It checks dependency locations in the original document and follows reverse impact from a rendered component
through the document to its TypeScript importer. The contract also requires the Vitest evidence for mapped value relationships
and MDX-only projects.

## Findings at 70a7420

All 67 existing tests passed at that revision. The built CLI passed 228 of 244 acceptance checks. The 16 failures came from three issues.

| Trigger | Expected outcome | Observed outcome |
| --- | --- | --- |
| A variable stores `flag && price` | Impact on `price` includes the variable with a REFERENCES edge at the function name. | The graph omits the edge in all four files. |
| A destructuring declaration sets a default for one binding, as in `const { a = price, b: unrelated } = options` | Only the binding that takes the default references the function. | The graph also attributes the default to the sibling in all four files. |
| A named object type alias wraps its literal in parentheses, as in `type Wrapped = ({ count: number })` | The property has a stable symbol ID, and a read through a parameter of that type reaches the property. | The property node is absent in all four files, which also prevents the four expected READS paths. |

The fixes pass all 244 acceptance checks and all 68 Vitest tests. The added Vitest regression covers nested array and object defaults and the shared destructuring initializer.

# Phase II specification

Run `npm run audit -- phase-ii` to check the named cases in the [contract](phase-ii/contract.ts) against the built CLI and experiment API. The audit fails on missing, duplicate, skipped, unregistered or failing cases, or on open items and missing regression evidence in the [review record](phase-ii/review.ts). For the source-level experiment and CLI regression tests, run `npm test -- test/experiments test/cli`.

Run the sign-off gate on the exact candidate revision. This adds the full Vitest suite and requires a clean working tree at the same revision before and after the run. Save the report outside the checkout.

```sh
npm run --silent audit -- phase-ii --sign-off --json > /tmp/metalmark-phase-ii.json
```

The report records the revision, toolchain, acceptance results and review decisions. Use the same candidate review procedure as Phase I, including a fresh fixture with an independently specified outcome and a check that a representative regression fails the gate. Rerun sign-off for each candidate revision.

The [Phase II roadmap](../../whitepaper.md#phase-ii--counterfactual-refactoring) defines six deliverables.

| Deliverable | Observable behavior | Executable evidence |
| --- | --- | --- |
| Virtual filesystem overlay | An edit changes how an unchanged caller typechecks. Adding and removing files changes roots and imports. This includes files added through a dangling directory link, removal of the final matching root and replacement of a directory containing MDX. A disk edit to an inherited config invalidates the session even with the original mtime. | [Built experiment API](phase-ii/overlay.ts) |
| Hypothetical source transformations | Delete a function, change a return type or parameters, add or retype an interface property, remove a selected import, rename a function, or move it between modules. Rename and move exercise isolated and coordinated modes. Rejected targets, edits, binding conflicts and options produce a failing exit and an empty report stream. | [Transformation fixtures](phase-ii/fixtures/cases.ts), [built CLI tests](phase-ii/transformation-diagnostics.ts) and [input rejections](phase-ii/transformation-rejections.ts) |
| Baseline and modified compiler diagnostics | Report introduced errors at edited positions and resolved errors at baseline positions. Compare codes, locations, severity and the first line of each reported message with the pinned compiler. One edit can resolve and introduce errors. The comparison recognizes shifted pre-existing errors, including errors inside replacements, and reports an empty delta for a no-op. MDX type errors are mapped to the document even when the graph is unchanged. | [Pinned compiler comparison](phase-ii/transformation-diagnostics.ts), [MDX diagnostics](phase-ii/mdx-diagnostics.ts) |
| Complete transformed graphs | Compare expanded JSON to a separate hand-edited project for every transformation. Only the fixture configuration path differs. Compare every remaining field with the compact experiment report. Check evidence-only changes, repeatability, rejection and preservation of disk contents. | [Full graph tests](phase-ii/graph-comparison.ts) |
| Dependency graph comparison | Every shared transformation fixture checks the added and removed node IDs and typed edges in `graphDelta` against graphs from two physical fixtures, including when a project has errors. Hand-authored cases cover changes to call, import, type and test edges and the removal of files reached only through an import. | [Graph comparison tests](phase-ii/graph-comparison.ts) |
| Isolated refactoring experiments | Run a broken sibling and a clean move in the same session, replay the broken experiment, then recover the baseline. Verify the baseline and prior results still match their original snapshots. Check fixture paths, file bytes and symlink targets on disk. A CLI fixture with a top-level throw exercises analysis without executing the application. | [Session isolation](phase-ii/overlay.ts) and [built CLI tests](phase-ii/transformation-diagnostics.ts) |

Graph nodes use the existing IDs. A coordinated rename removes the old ID and adds the new one. Edges use their source, kind and target, so moving a surviving call down the file preserves its identity. The graph cases include changes to call, import, type and test relationships. Section 7.5 gives illustrative impact counts. The fixtures derive their expected results from the source in each case.

For a focused run, build with `npm run build` and pass the relevant suite to `node --test --test-isolation=none`. For example,
`node --test --test-isolation=none test/acceptance/phase-ii/graph-comparison.ts` runs the graph comparison suite.

## Phase III acceptance

Run `npm run audit -- phase-iii` to run the five Phase III suites. The [case inventory](phase-iii/contract.ts) requires every named case to run once and pass. The full build needs the visualiser dependencies and access to Google Fonts on a cold build. The browser cases use the root project's pinned `playwright-core`.

| Phase III deliverable | Acceptance evidence |
| --- | --- |
| Local web dashboard | Open the actual homepage over loopback. A temporary repository has two changed files. Select each change and check that the graph, evidence and diff describe that selection. [Browser cases](phase-iii/dashboard.mjs) |
| Interactive graph visualisation | Render a hand-authored report with four symbols and four directed edges, including two distinct relationships between one pair. Select different nodes, inspect the highlighted path, switch views and return to the changed declaration. [Browser cases](phase-iii/dashboard.mjs) |
| Dependency path inspection | Check the ordered hops, relationship kinds and source locations. Two calls on different lines and a parallel reference must all appear. Changing selection must remove the previous evidence. A separate built-CLI fixture checks source columns and accepts either shortest route through a diamond. [Browser cases](phase-iii/dashboard.mjs), [CLI cases](phase-iii/impact.ts) |
| Git snapshot graphs | [Materialised projects](phase-iii/git-graph.ts) verify revisions, staging, dirty files, proposals, retargeted project links, inherited settings, mapper permissions and diagnostics. Compare repository bytes including the index before and after selection. |
| Git diff integration | Compare HEAD with the working tree and index, a commit with its parent, two divergent branch tips, and a proposed patch with its baseline. Check symbol additions, edits and deletions, same-named exports, signature-only changes, a clean tree, line shifts, and paths lost or gained across snapshots. Compare HEAD, branch, index and working-tree state before and after each query. [Git cases](phase-iii/git-diff.ts) |
| Direct and transitive impact reporting | Check exact IDs and minimum distances through three hops, a shortcut, shared callers, repeated calls, an unreachable symbol and an isolated target. Check displayed counts and distance labels in the browser. [CLI cases](phase-iii/impact.ts), [browser cases](phase-iii/dashboard.mjs) |
| Circular dependency detection | Compare exact strongly connected components and their relationship kinds for overlapping loops, a self-call, mutually importing files, a component with both calls and references, outside callers, and a diamond with a same-depth edge. Remove a return edge and check the new result. In the live dashboard, inspect the members and relationship kind of a call cycle. [Cycle cases](phase-iii/cycles.ts), [browser cases](phase-iii/dashboard.mjs) |

The browser suite runs `npm pack --ignore-scripts` after the audit build and uses `tar` to unpack the distribution into a
temporary `node_modules/metalmark`. It links only the declared runtime dependencies from the checkout and starts the packaged
executable on an ephemeral loopback port. It checks the sample, request restrictions, recovery after a configuration error, and
real projects with pending changes, a clean Git checkout and no Git repository. The component cases supply a
[known comparison](phase-iii/workspace-fixture.ts) through browser request interception on the same production page.

The Git cases also redirect an import and swap two aliases in an unchanged caller. They distinguish whitespace and ordinary
comments from changes to statement boundaries, literal text, JSX content, suppression directives and variable binding keywords.
The dashboard cases check that clean reports have no warning and that diagnostics from both snapshots remain accessible when
there are no changed declarations.

### Interfaces under test

The [roadmap](../../whitepaper.md#phase-iii--interactive-analysis) defines the behaviors.

- The built CLI starts the local dashboard with `-visualiser` in the fixture directory. The explorer loads the project graph independently of the optional HEAD to working tree comparison.
- The built CLI receives `diff --project tsconfig.json --base <revision> --head <revision|INDEX|WORKTREE>` or `--patch <path>` in place of `--head`. The assertions read `changes[]` with declaration `id`, `status` (added, modified or deleted), and per-declaration `dependents[]` with `id` and minimum `distance`. Branch comparisons in this suite use the two named endpoints. A replaced declaration can be represented as a deletion and an addition.
- The built CLI receives `cycles --project tsconfig.json`. The assertions compare `cycles[]` with the member IDs and internal relationship kinds of each cyclic component. Component and member order are immaterial.

## Phase IV acceptance

Run the development audit from the repository root with the pinned Node version, root dependencies and Git.
It typechecks the project and builds the CLI. The fixtures use disposable local projects, Git repositories and cache directories.
No browser, remote repository or package installation is needed during the run.

```sh
npm run audit -- phase-iv
npm run --silent audit -- phase-iv --json > /tmp/metalmark-phase-iv.json
```

The audit exits nonzero while any required behaviour is missing. The [inventory](phase-iv/contract.ts) is maintained separately
from test registration. Each case must run once and pass. The runner also rejects unregistered observations, suite errors,
skips and TODOs. JSON reports include the checkout, build stages, case results and failures.
The release audit includes the [test prioritisation](phase-iv/prioritisation.ts) and [discovery](phase-iv/discovery.ts)
cases from this inventory. The other Phase IV areas remain opt-in during development.

For a focused run after building the CLI, use a suite path from the inventory.

```sh
node --test --test-isolation=none test/acceptance/phase-iv/prioritisation.ts
```

### Test prioritisation and accuracy

```sh
npm run audit -- tests
npm run --silent audit -- tests --json > /tmp/metalmark-tests.json
npm run --silent benchmark:accuracy
```

The first two commands run the v0.7.1 checks, including the benchmark. The last runs only the
[accuracy benchmark](../benchmarks/accuracy.ts) and prints JSON. It measures the following separately.

- Direct test files for `findDependents` in this checkout, using the test tsconfig and manually reviewed call sites.
  Update the reference list after inspecting any new, removed or renamed direct tests.
- File and distance pairs for a labelled Vitest and Playwright fixture, including aliases, skipped registrations and shadowing.
- Files that actually fail after changing each of two functions in a disposable Node project. The benchmark first checks
  that every generated test passes, predicts from the unmodified source, then executes all five files after each independent
  edit. Only this benchmark executes the fixed fixture tests. Metalmark itself never runs the target project's tests.

Precision divides correct predictions by all predictions. Recall divides correct predictions by expected results.
An empty denominator gives `null`. Each case lists missed and unexpected predictions, and any mismatch fails the run.
These small cases guard against regressions. Their results cannot establish accuracy on arbitrary projects.

### Phase IV interfaces

The [roadmap](../../whitepaper.md#phase-iv--advanced-intelligence) defines the six deliverables. The
[root README](../../README.md#cli-reference) documents implemented commands, including `-tests`. Other interfaces,
scoring rules and framework choices below are proposals encoded in the tests.

| Deliverable | Interface under test | Acceptance evidence |
| --- | --- | --- |
| [Historical instability](phase-iv/history.ts) | `-history -base <commit> -head <commit>` | Count semantic edits, reversions, additions and deletions. Compare commit evidence, distinct dependents across modules and file pairs changed together. Exclude line shifts, changes outside the range and pending edits. |
| [Structural Exposure Index](phase-iv/exposure.ts) | `-exposure` with optional `-base`, `-head` and `-coverage <file>` | Check exact component values and normalised scores on a diamond, repeated calls, cycles, an isolated symbol and a singleton. Check missing, measured and invalid coverage. |
| [Test prioritisation](phase-iv/prioritisation.ts) | `-tests -symbol <id>` or `-tests -base HEAD -head INDEX\|WORKTREE` | Rank direct and indirect tests, preserve each target and source location, and distinguish added paths from deleted ones. Keep diagnostics visible when analysis is incomplete. |
| [Incremental graph updates](phase-iv/incremental.ts) | `-graph -cache-dir <directory>` | Compare every graph field against a fresh process without a cache. Check reuse, same-size edits with restored timestamps, exported type changes, recovery, file creation and deletion, inherited path mappings, external declarations and distinct project roots. |
| [CI/CD integration](phase-iv/ci.ts) | `-ci -base <ref> -head <ref>` with optional `-fail-on new-errors` | Check JSON output and process status for clean, dirty, failing and invalid comparisons. Include impact and recommended tests. Existing or shifted errors must not break the build. Preserve the checkout. |
| [Framework-specific analysers](phase-iv/frameworks.ts) | `-graph`, `-impact` and proposed `-graph -framework next` | Exercise JSX aliases and shadowing, Electron channels, MDX source mapping, parameterised Vitest registrations and inferred Next.js App Router layout dependencies across route groups. Include unrelated and dynamic controls. |

### Interpreting the reports

- **History** uses a linear range from the exclusive base through the inclusive head. Each changed symbol lists the full commit IDs
  in chronological order and its distinct direct and indirect dependents at the head. File pairs are unordered, with sorted paths
  and at most one observation per commit. The tests compare consecutive edits even when the endpoint contents are identical.
- **Test recommendations** are advisory. Each file appears once, ordered by minimum distance then path. Reasons identify the
  target and explain the shortest path with typed edges and source locations. A deleted path uses the baseline, a new one the head.
  An empty result gives no guarantee that a change is safe.
- **Incremental reports** add an `incremental` object. Its `reusedFiles` and `rebuiltFiles` lists partition the current source files.
  The warm run must reuse files and a local edit must leave an unrelated file reusable. Cache work is checked independently
  of elapsed time. The remaining fields must equal the uncached graph, including diagnostics.
- **CI** writes a single JSON report with changes, dependents, tests, introduced diagnostics and an outcome. By default an analysis
  that completes exits 0. With the new-error policy a violation exits 2 and still emits the report. An invalid revision exits 1
  with an explanation on stderr and no report. All comparisons run locally.

### Provisional exposure calculation

The fixtures use the [whitepaper weights](../../whitepaper.md#84-structural-exposure-index) and a graph of function declarations.
For a project with N functions, count each other reachable dependent once at its shortest reverse distance. Direct dependents
have distance one. Indirect dependents have distance two or more. Divide each count by N − 1. Incoming harmonic centrality is the
sum of reciprocal distances divided by N − 1. All three terms are zero for a singleton.

The proposed score is the weighted mean of normalised direct count (25), indirect count (25), centrality (20), fraction of commits
changing the symbol (15) and one minus observed coverage (15). Coverage input is a JSON object mapping symbol IDs to fractions
between zero and one. Missing history or coverage is reported as `null` and its weight is omitted from both numerator and denominator.
Measured zero coverage retains its weight. Compare scores to within 0.000001. These weights still require empirical calibration.
The score measures relative structural exposure and carries no probability of regression.

## Content mapper acceptance

Run the opt-in [content mapper suite](content-mappers/contract.ts) against the built CLI with the pinned Node version,
Git, a free loopback port and the [prepared M1 dependencies](../feasibility/vue/README.md#reproduce).
Set `METALMARK_VUE_DEPS` to the trusted temporary directory containing `node_modules`. The suite checks
Vue 3.5.48, `@vue/content-mapper` 4.0.0-alpha.14 and the link to Metalmark's TypeScript installation.
Running this audit executes those packages and the controlled test mapper. It never installs dependencies.

```sh
export METALMARK_VUE_DEPS="$deps"
npm run audit -- content-mappers
npm run --silent audit -- content-mappers --json > /tmp/metalmark-content-mappers.json
```

The audit covers [execution and ingestion](../../vue_support_proposal.md#phase-2--content-mapper-execution-and-project-ingestion),
[generic source mapping](../../vue_support_proposal.md#phase-3--generic-source-mapping-infrastructure),
[generic dependency analysis](../../vue_support_proposal.md#phase-4--generic-dependency-analysis-integration),
[Vue semantics](../../vue_support_proposal.md#phase-5--vue-specific-semantic-analysis)
and [diagnostics and coverage](../../vue_support_proposal.md#phase-6--diagnostics-and-analysis-coverage).
It typechecks and builds the CLI, then checks each required case exactly once.
Missing dependencies, failed, missing, duplicate, skipped or unregistered cases and TODOs fail the audit.
The default release audit excludes content mappers. To validate just the fixture
expectations with the pinned compiler, run the following command.

```sh
node --test --test-isolation=none --test-name-pattern='compiler control' test/acceptance/content-mappers/{execution,ingestion,mapping,dependencies,vue,diagnostics}.ts
```

| Area | Required evidence |
| --- | --- |
| [Execution policy](content-mappers/execution.ts) | The fixture records process startup before any protocol request. Each CLI path must leave that record empty by default and actually transform a file when explicitly enabled. Tests cover both test-selection modes, both Git endpoints and an experiment on a native declaration. |
| [Failure handling](content-mappers/execution.ts) | Missing packages, invalid manifests and a process that exits during transformation must produce attributable failures. Unsupported CLI options cannot satisfy negative cases. A project setting or a Git patch cannot expand execution permission. |
| [Project ingestion](content-mappers/ingestion.ts) | Check package defaults, custom extensions, options, inherited and replaced registrations, original roots, imported non-roots, exclusions, solution references, native reports, and Vue with standalone MDX. Verify resolved dependencies in the augmented graph and unchanged fixture contents. |
| [Visualiser](content-mappers/dashboard.mjs) | Launch the built CLI with a temporary static index, query the real project and comparison workers over loopback, and try to elevate permissions through a request. No browser build is required. |

### M2 report contract

- Use `-run-external-code` or `--run-external-code` per invocation. Disabled mapper diagnostics should
  name the Metalmark flag. An experiment may instead explicitly refuse an incomplete comparison.
- With registered mappers, `-inspect` exposes a `contentMappers` array. Each entry identifies the
  `package`, its `version` when available, `status` (`active`, `disabled` or `failed`), `mappedSourceCount`,
  `mappedFiles` and `incompleteFiles`. File lists use original project-relative paths. Only successfully
  transformed inputs count. A source-level type error alone does not make the mapper fail.
- A mapper failure must identify the package in diagnostics or fail the command with an actionable
  error. A native project retains its existing reports. TypeScript's own `--runExternalCode` flag is
  used only for the independent compiler controls.

### Phase 3 — Generic source mapping

Run [Phase 3 alone](content-mappers/mapping.ts) with the same prepared Vue dependencies.

```sh
npm run build:cli
node --test --test-isolation=none test/acceptance/content-mappers/mapping.ts
```

The [controlled mapper fixture](content-mappers/mapping-project.ts) supplies generated TypeScript and
span tuples to the real compiler. The compiler control verifies the projections independently. The
assertions use one-based UTF-16 locations recorded against the original documents.

- `Card.panel` mixes LF, CRLF and an emoji. Its authored function has a helper-like name. Its generated
  prefix and suffix introduce ordinary-looking helpers, a wrapper and a resolvable package import.
  A second live snapshot shifts the original by three lines while compiler coordinates stay fixed.
- `Repeat.panel` has three calls. The first is emitted twice in the main output and once in a
  supplemental file. The third exists only in that file. Both reports must retain exactly three sites.
- `Fidelity.panel` contrasts a verified alias with competing whole-token targets, a split identifier,
  disabled capabilities and a mapped reference used in a generated invocation. Without independent
  evidence of ownership, the ambiguous and split tokens must not introduce dependencies. A separate
  fixture checks that a conflicting supplemental alias cannot override an exact reference.
- Empty and fully generated documents remain canonical inputs. An out-of-bounds mapping must report a
  failure on the original file. Native TypeScript locations remain unchanged.
- A partial projection uses lone CR line endings, a copied string inside a generated import, a generated
  initializer and an authored function header with a rewritten body. Adjacent copies preserve its call.
  An unresolved supplemental copy of an already resolved call must not create another report entry.
  When a file-scope copy repeats a call inside a function, both reports retain the function as its owner.
- The real Vue fixture checks the named script export and explicit imports in `ProductCard.vue`.

These cases exercise observable mapping behaviour without prescribing a registry API. The rename
control requires refusal for a disabled feature. Direct mapped edits, template semantics and full
historical comparisons belong to later phases. Missing behaviour fails the opt-in audit.

### Phase 4 — Generic dependency analysis

Run [Phase 4 alone](content-mappers/dependencies.ts) with the same prepared Vue dependencies and Git.

```sh
npm run build:cli
node --test --test-isolation=none test/acceptance/content-mappers/dependencies.ts
```

The [dependency fixtures](content-mappers/dependency-project.ts) exercise all eleven relationship kinds.
The compiler controls check that TypeScript accepts each project. Expected IDs, locations and paths come
from the authored scripts. The tests use Metalmark's existing escaped member IDs, so the interface
member `Props#item` appears as `Props%23item` after the file separator.

- A real Vue project imports a TypeScript utility and interface and exports a function back to TypeScript.
  The combined script must retain its setup declarations, signature owners and calls. Reverse impact
  must reach both the setup variable and the native caller. A shadowing parameter in another component
  must never link to the utility.
- A second Vue fixture keeps identically named script and setup declarations separate while grouping
  overloads. Setup statements retain their file-level reads, writes, function references and impact paths.
- Supplemental copies of authored operands inside generated tests, assignments and JSX must preserve
  the original calls, reads and references without creating tests, writes or renders. Anonymous types
  must hide generated member and parameter names while retaining identical authored spellings.
- A controlled mapper supplies an immutable function alias, a conditional choice, a generated type and
  a function emitted only in a supplemental file. Only a provable call may cross a hidden alias.
- A mapped TSX script exercises value access, inheritance, JSX, Electron IPC and cross-file cycles.
  Generated JSX, a second IPC handler and a recursive helper must contribute no application evidence.
- A mapped test calls a mapped function that calls a native utility. Both test-selection modes must
  explain that two-hop path and exclude an unrelated test and a generated shortcut. Temporary Git
  comparisons check original source lines and independent before/after positions as helpers change.
- A native function deletion is compared with TypeScript diagnostics from a separately edited copy.
  The experiment must report the original Vue call owners and leave the baseline files unchanged.

### Phase 5 — Vue-specific semantic analysis

Run [Phase 5 alone](content-mappers/vue.ts) with the same prepared Vue dependencies.

```sh
npm run build:cli
node --test --test-isolation=none test/acceptance/content-mappers/vue.ts
```

The [Vue fixtures](content-mappers/vue-project.ts) use the real mapper. The pinned compiler must accept
the application and report exactly one unknown global in a separate project. The cases use canonical
file nodes for template owners and rendered components. Evidence starts at the opening tag name or
expression token in the original document, using one-based UTF-16 coordinates.

- Follow `App.vue` through `ProductList.vue` and `ProductCard.vue` to `PriceLabel.vue`. Check local
  registration, aliases, kebab-case tags, namespace imports and re-exports. Repeated tags retain
  separate sites. A registered static tag still renders inside a same-named loop, while a dynamic
  `:is` expression uses the loop variable. Follow immutable component aliases. Exclude mutable
  or conditional choices, closing tags, imports alone, native elements, strings, comments and unresolved globals.
- Compare graph edges with resolved and unresolved calls. A bare handler contributes a reference,
  an explicit invocation contributes a call, and generated helpers contribute neither. Check imported
  handlers exposed through `methods` and `setup()`, including aliases and shadowed loop variables.
- Check imported and inline props, defaults, destructuring, nested property reads, child bindings
  and both access kinds for `v-model`. Compare implicit and explicit prop reads, shorthand attribute
  bindings and literal bracket access. Follow reactive values from an aliased composable into a
  computed callback, a condition, an attribute and a loop.
- Exclude `IMPORTS` when tracing the utility, props and composable back to rendering parents.
  An unrestricted impact query also checks the path to the smoke test that imports the root.
  This checks graph connectivity only. Test prioritisation belongs to Phase 9.
- Repeat discovery with external execution disabled and with a controlled non-Vue mapper handling
  Vue-shaped documents. Neither may infer Vue template relationships from markup alone.

These are required development cases. Missing Vue relationships fail the opt-in audit.

### Phase 6 — Diagnostics and analysis coverage

Run [Phase 6 alone](content-mappers/diagnostics.ts) with Git and the same prepared Vue dependencies.

```sh
npm run build:cli
node --test --test-isolation=none test/acceptance/content-mappers/diagnostics.ts
```

The [diagnostic fixtures](content-mappers/diagnostic-project.ts) check the pinned compiler independently
of Metalmark. One temporary project supplies a manifest that hides the TypeScript AST API from the Vue
mapper. This elicits a real `vue7` diagnostic without changing the installed compiler.

- Check TypeScript errors in native code, script setup and two template calls after an emoji. Compare
  original one-based UTF-16 locations across repeated runs and keep usable calls, impact and test results.
- Attribute `vue1` to the configuration and `vue7` to the affected component. Preserve custom mapper
  prefixes and distinct sites outside copied spans, including files discovered only through MDX.
  Retain inherited mapper option errors even when the compiler supplies no file location.
- Check that failed initialisation, rejected mappings and failed Vue transforms cannot inflate the
  mapped file count. A valid sibling must remain mapped.
- Report incomplete coverage for a runtime component choice and a mapper that copies authored code
  without providing mappings. Both fixtures compile cleanly. The reports must retain supported
  evidence and distinguish Metalmark warnings from compiler errors.
- Check both dynamic component spellings and shorthand `:is` against static bindings. Warn at an
  external template's `src` attribute while preserving nearby inline render evidence.
- Compare test selection with full and partial mappings. A copied function or body missing from
  every projection must trigger a warning. A mapped copy repeated in a comment must stay clean.
- Exercise disabled, unavailable and crashed mappers, rejection of an experiment after failed startup,
  and Git test selection when only one snapshot registers a mapper. Existing execution and mapping
  cases also check refusal of unmappable edits.
- Compare clean native impact and test reports with and without execution permission.


### Call evidence checks

The [call fixtures](../analysis/relationships/calls/call-destination.test.ts) specify expected destinations and scoped IDs independently.
Check the entire exclusive range when comparing chained calls. Compare the same revision and dependencies with both analysers using
`-graph -revision <commit> -include-unresolved`. Count invocation sites separately from owner relationships and grouped edges. Check
lost and newly attributed relationships by caller, target and location. A resolved site can have multiple owners. An unsupported site
can still have an identifiable destination. Recheck ordinary graph output with unresolved reporting disabled.

The [factory fixtures](../analysis/relationships/calls/factory-calls.test.ts) exercise immutable copies, private callers, returned
closures and mutations. The revision and experiment cases also check the source coordinates of a supplied callback's contract.
The JSX cases check direct and conditional callbacks, injected props and stored functions. Merged ambient declarations must
remain distinguishable from a shadowing local binding, regardless of which overload TypeScript selects.
Keep competing signatures separate from selected signatures and both separate from identified destinations.
For computed access, compare identical and different values under the same union of keys. When a helper changes a
member, check the original binding, an alias, a forwarded argument and an unaffected instance. Test calls before and
after an opaque use separately, including callbacks that could run later and operations in a loop.

Run `node test/benchmarks/call-coverage.ts` at the repository root for a JSON breakdown of Metalmark's own TypeScript sources.
Pass the path to another Metalmark checkout's `tsconfig.json` to hold the analysed sources fixed while changing the analyser.
The benchmark parses each source independently, checks that each invocation has a recorded start or a full unresolved range,
and matches the caller, callee and location of each relationship in the two CLI reports. It requires a diagnostic-free native
project with the same invocation inventory in both commands. Projects with mapper-generated code or recognised CommonJS loaders
can have different inventories. `localOrLibrary` counts local sites and identified non-local destinations once each.
`dynamicEvidence` counts signature coverage within dynamic calls. Use the labelled fixtures to check the accuracy of new edges.

# MET-28 reporting acceptance

Run `npm run audit -- reporting` or `npm run --silent audit -- reporting --json` with Git and Daggerwing available.
This opt-in suite typechecks the project and builds the CLI. It expects Reporting to be implemented before it passes.

The [scenario inventory](reporting/fixtures.ts) covers the nine JSON commands. The visualiser starts a server and has
separate browser checks. The [expected documents](reporting/expected/) capture the built CLI at d83af70 before MET-28.
Only the temporary project path, repository directory name and Git tree ID are supplied by the fixture. Review changes
to these documents as public API changes. The audit never regenerates them.
The [type check](reporting/report-types.ts) compiles each fixture as a TypeScript literal against its exported
report type. Register new scenarios there so omitted keys and literal discriminants are checked alongside the CLI output.

The architecture cases require a bound Reporting entry point, complete Reporting rules and no confirmed violations.
Other rules may remain indeterminate. A child process uses Node's module mocks to observe exported converter functions
without prescribing their names. For each scenario a converter must return the complete public report before CLI
emission. The observer rejects internal objects such as graph maps even when JSON would hide them. The relocation
check tracks the original report declarations by name. Review newly named types and conversions for ownership too.

# MET-29 shared binding acceptance

Run `npm run audit -- bindings` or `npm run --silent audit -- bindings --json`. This opt-in audit leaves the release suite unchanged.

The [fixture](bindings/behaviour.ts) imports two functions with the same name. It checks reference locations for an alias,
indexed access, a binding declaration and a nested assignment. Coordinated rename must match the graph of a manually
edited project, preserve the other function and local names, introduce no diagnostics and leave the input files intact.

The [boundary checks](bindings/boundaries.ts) use the built CLI on Metalmark itself. They check imports from Experiments
and compare resolved call targets for `assignmentPropertyBinding` and `readAssignmentProperties`. Both consumers must
reach the same implementations outside the collectors. Value reference collection and binding stay in the collectors.
If these operations are renamed, update the declaration names in the checks.

# MET-30 component interfaces

Run `npm run audit -- interfaces` or `npm run --silent audit -- interfaces --json` with Daggerwing available.
This opt-in suite checks the [consumer list](interfaces/entry-points.ts) independently of the policy. It uses
the existing component permissions, including the CLI as a consumer with no incoming imports.

Document public modules and permitted consumers in [daggerwing.json](../../daggerwing.json). Start each interface description
with `Available to cli, reporting.` using the applicable comma-separated component IDs, then explain its purpose.
The audit derives consumers from all components, dependency restrictions and entry rules before comparing them
with the documented list and independent expectations. The CLI component description records that it has no incoming
dependencies. The audit checks the effective permissions of each public file against the expected consumers.
Overlapping entry rules must all permit the import. Strict inspection checks unique ownership, and the built CLI
graph covers cross-component imports, including type-only imports and re-exports. Unrelated indeterminate calls
can remain, but every entry rule must be satisfied with complete coverage.

Review the public surface for intent as well. In particular, check that Experiments can use MET-29's shared
semantics without exposing relationship collector internals. Run `npm run audit -- bindings` for those behaviours.

## MET-31 entry-point enforcement

The same interfaces audit runs Daggerwing validation and checks that cross-component direction rules and cycle
detection retain the default relationships. Cycle detection must cover all components and treat cycles as errors.
The [isolated fixtures](interfaces/enforcement.ts) copy the policy into temporary TypeScript projects. Each permitted
consumer imports and re-exports values and types from its public modules. The audit checks the built Metalmark CLI
graph for each occurrence by import kind, target, source file, line and column before checking Daggerwing permissions.
The private fixture repeats those operations against internal modules and modules reserved for other consumers.
Every violation must match the expected rule, target, source file, line and column.

At `3f08ffd`, validation and strict inspection passed. All 11 entry rules had complete coverage across 10 interfaces
and 26 permitted consumer-to-component pairs. The fixtures accepted 140 public imports and re-exports and reported
all 140 private ones at the expected locations.

Strict checking returned exit 3 with zero violations on both `3f08ffd` and the `e131c3e` baseline. A separate
comparison found identical status and coverage for all 19 constraints. No unresolved calls were added or removed
when matched by constraint, source location, caller and reason.

The repeatable audit allows fewer unresolved calls than the baseline of 109 for
`analysis-dependencies`, 8 for `change-and-experiment-dependencies` and 117 for `component-acyclicity`.
It rejects additional partial rules, higher counts, unresolved relationships other than calls and any findings.
The counts compare coverage per rule and do not identify substitutions of individual call sites.

# MET-33 CLI workflow delegation

Run `npm run audit -- cli` or `npm run --silent audit -- cli --json` with Git and Daggerwing available.
This opt-in suite typechecks the project and builds the CLI. It should fail until all analytical commands
delegate to Application.

[Command tests](cli/commands.ts) compare global and per-command help, command discovery, invalid flags,
missing projects, stderr and exit codes. [Workflow tests](cli/workflows.ts) cover every analytical command,
including historical graphs, both test selection modes, impact errors and all seven experiment transformations.
They reuse the [Reporting baselines](reporting/expected/) and add [help and experiment fixtures](cli/expected/)
captured at `8c73aff`. Each case checks stdout byte for byte before checking delegation.

A [process-local observer](cli/observe.ts) wraps the built Reporting and Application exports without naming
individual functions. It checks that Application returns the report produced by Reporting, directly or in a
result's `report` field, and that the CLI emits that report. A failure at this step means the wire format
matched but the observer could not confirm the handoff.

[Boundary tests](cli/boundaries.ts) check the permitted destinations and require complete Daggerwing coverage
for the CLI and Application dependency rules and the relevant entry points. Run the interfaces audit for the
full consumer matrix, forbidden imports and project-wide coverage limits.

# MET-34 Dashboard workflow delegation

Run `npm run audit -- dashboard` or `npm run --silent audit -- dashboard --json` with Git, Daggerwing
and a free loopback port. This opt-in audit builds the CLI and uses a temporary index page to start
the built Dashboard server without a visualiser build.

[Endpoint tests](dashboard/endpoints.ts) request both APIs for a changed working tree, a repository
without a commit and sample mode. The expected responses use the [Reporting fixtures](reporting/expected/)
and check the extra file nodes, unresolved calls, comparison details and unavailable Git message.
Sample mode must return the sample marker for the project and HTTP 404 for the comparison.

The [worker observer](dashboard/observe.ts) records Application results separately for each request.
The worker must receive the finished response from Application, directly or in a result's `report`
field. For available reports it also checks that Reporting produced the result.
[Boundary tests](dashboard/boundaries.ts) check the Application-only policy and its enforcement.

# MET-35 TypeScript analyser integrations

Run `npm run audit -- integrations` or `npm run --silent audit -- integrations --json` with Daggerwing
available. This opt-in audit typechecks the project and builds the CLI.

[Boundary tests](integrations/boundaries.ts) keep all three integrations inside Analysis. Shared code
must call the designated operations in `src/analysis/frameworks/mdx.ts`, `vue.ts` and `electron.ts`.
A negative control restores document collection to shared orchestration through a re-export while
leaving the MDX input check in place. The audit rejects this even though the helper call resolves.
The mapper must delegate handler relocation to Electron without a reverse import, including type-only
imports. The policy also covers the existing MDX and Electron helper paths. Temporary projects exercise
permitted and private imports and dependencies in both directions between integrations. Each forbidden
runtime import and type re-export must fail under the expected rule at the expected line.

[Behaviour tests](integrations/behaviour.ts) compare graph and calls reports with [fixtures](integrations/fixtures.ts)
captured at `f03361e`. Only the temporary config path is checked separately. Review these ordering requirements
alongside the results when changing the pipeline.

- Plain TypeScript retains the original declaration, caller and evidence without any mapper.
- MDX preparation adds projected sources before collection. Remapping restores authored paths and positions
  afterwards. A malformed sibling still contributes a file node and a diagnostic.
- Electron assigns calls to handlers in compiler coordinates before source projection. The calls report
  retains handler identities while only the graph emits IPC edges. A separate mapper fixture checks
  reversed and repeated registrations and a generated listener around an authored call.
- Vue reconciles projected relationships with authored template syntax. The local mapper fixture supplies
  a reference in generated code and a call in the template. The mixed fixture also relocates an Electron
  handler to its Vue source and keeps the neighbouring script and template calls separate.

The Vue fixture uses the repository's mapper protocol fixture and a parser stub for one template.
The content-mappers audit covers the full Vue toolchain. These checks cover observable results and static
boundaries. Review the shared orchestration for remaining framework-specific decisions during implementation.

# MET-36 Relationship collection and source projection

Run `npm run audit -- integrations` for the combined MET-35 and MET-36 checks. To run just the
[projection cases](integrations/projection.ts), use `node test/acceptance/integrations/projection.ts`.

The tests inspect compiler inputs before projection and compare them with authored locations afterwards.
A supplemental file puts the same function on a different line from both its original document and an
unmapped TypeScript control. Its signature, caller ID and declaration syntax must agree through graph
assembly. The mixed Vue fixture checks that Electron already owns the callback before projection and
that template reconciliation adds exactly one call. An invalid MDX argument places a semantic diagnostic
and its enclosing call at distinct columns in the original expression.

The [boundary checks](integrations/boundaries.ts) use Metalmark's graph of this checkout. Graph
input collection must retain declaration syntax collection and stay independent of the projection
modules. Graph assembly and calls must each reach the shared relationship projector directly or
through source-mapping functions. This permits separate entry points for the two workflows.

The [handoff checks](integrations/handoff.ts) compile a temporary TypeScript consumer against the
same operations as the behavioural tests. Collection must produce valid projector input. No branch
of the projected result may remain assignable to that input, including when no files are mapped.
A syntax check also catches direct calls to the individual implementation and unresolved-call
mapping callbacks in the graph and calls consumers. Metalmark can miss these returned callbacks.
The syntax check covers direct property calls only.

The signature regressions compare nested call evidence before and after projection against an
unmapped TypeScript control. Both the graph and calls workflows must restore the authored positions
of selected signatures and competing candidates. If a candidate exists only in generated code,
the report must omit the entire candidate set to avoid implying that the remaining choices are exhaustive.

# Visualiser report contracts (MET-37)

Run `npm run audit -- visualiser` with the visualiser dependencies and Chromium used by Phase III.
Add `--json` for the case inventory. This opt-in audit builds the production visualiser and reuses
the Phase III dashboard cases for live projects, comparisons, sample data and impact navigation.

Run `node test/acceptance/visualiser/contracts.ts` for the type and dependency checks alone.
They check the public dashboard types, reject private report-model imports and follow local runtime
imports from client components to shared graph algorithms. This checks source dependencies and
does not inspect the contents of third-party bundles.
