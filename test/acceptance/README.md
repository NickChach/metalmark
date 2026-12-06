# Phase I acceptance audit

Run `npm run audit:phase-i` from the repository root with the Node version in `.nvmrc` and the locked dependencies installed. The command typechecks the tests, runs the existing Vitest suite, builds the CLI, and checks its JSON output against independently specified expectations. After building, `node test/acceptance/phase-i.ts` runs the CLI matrix alone. It collects discrepancies from the fixture and exits with status 1 if any check fails.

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
