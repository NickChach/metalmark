# Metalmark — Content Mapper Support Implementation Plan

December 2026

---

## 1. Objective

Extend Metalmark's compiler-backed analysis engine to support projects containing non-native TypeScript source formats through TypeScript
7.1's content mapper infrastructure, with Vue single-file components (SFCs) as the first supported framework.

The implementation should allow developers working on Vue projects to use Metalmark's existing capabilities, including symbol discovery,
dependency analysis, change impact assessment, counterfactual refactoring, Git comparisons and test prioritisation.

The architectural objective is to establish a reusable foundation for subsequent framework integrations, including Svelte, Astro and Ember.

This belongs under **Phase IV — Advanced Intelligence**, specifically the framework-specific analysers deliverable in
[the Metalmark whitepaper](./whitepaper.md#17-implementation-roadmap). It also establishes useful foundations for Phase V without
introducing a general-purpose language extension system prematurely.

---

## 2. Scope

### 2.1 Initial framework support

The first implementation should target Vue 3 projects using TypeScript.

| Feature                                 | Initial scope                          |
| --------------------------------------- | -------------------------------------- |
| Vue single-file components              | Supported                              |
| `<script lang="ts">`                    | Supported                              |
| `<script setup lang="ts">`              | Supported                              |
| Combined script and script setup blocks | Supported                              |
| TypeScript expressions inside templates | Supported where statically resolvable  |
| Local component imports                 | Supported                              |
| Static component rendering              | Supported                              |
| Typed props                             | Supported                              |
| Imported composables                    | Supported                              |
| Event handler references                | Supported                              |
| Template expressions and function calls | Supported                              |
| JavaScript-based Vue components         | Subsequent extension                   |
| Dynamic component resolution            | Limited to statically provable targets |
| Nuxt automatic imports                  | Deferred                               |
| Custom template preprocessors           | Deferred                               |
| CSS and scoped-style dependencies       | Deferred                               |
| Vue 2                                   | Deferred                               |

These are proposed acceptance targets. The actual capabilities of the Vue mapper must be established during the initial feasibility
investigation.

### 2.2 Architectural boundaries

The following principles should govern the implementation.

- Continue using the standard TypeScript compiler and its public API.
- Delegate framework source translation to registered content mappers.
- Keep framework-specific knowledge outside the generic dependency graph engine.
- Preserve original source identities and locations throughout public reports.
- Maintain existing TypeScript and MDX behaviour.
- Preserve Metalmark's non-destructive experimentation model.
- Require explicit permission before executing external mapper processes.
- Avoid introducing mandatory framework dependencies into Metalmark's runtime package.

### 2.3 Existing functionality to preserve

The implementation must retain compatibility with:

- Existing CLI commands and arguments.
- Existing symbol identifiers.
- Existing dependency relationship kinds.
- Existing JSON report structures, allowing documented additive extensions.
- Native TypeScript and JavaScript projects.
- Project references and configuration inheritance.
- Electron analysis.
- Existing MDX analysis.
- Virtual filesystem experiments.
- Git snapshot comparisons.
- Test prioritisation.
- The visualiser.

---

## 3. Current architecture assessment

The existing architecture is already well positioned for this work.

| Existing subsystem                                                          | Responsibility                          | Required extension                                    |
| --------------------------------------------------------------------------- | --------------------------------------- | ----------------------------------------------------- |
| [TypeScript project](./src/project/typescript-project.ts)                   | Compiler lifecycle and project loading  | Mapper execution policy and mapped source discovery   |
| [Project files](./src/project/project-files.ts)                             | Physical and virtual source access      | Original mapped-source access                         |
| [Project diagnostics](./src/project/typescript-project-diagnostics.ts)      | Compiler diagnostic collection          | Mapper diagnostics and coverage reporting             |
| [Declaration index](./src/analysis/symbols/typescript-declaration-index.ts) | Symbol indexing and resolution          | Generated declaration handling                        |
| [Graph inputs](./src/analysis/graph/graph-inputs.ts)                        | Relationship collection                 | Mapped-source normalisation                           |
| [TypeScript graph](./src/analysis/graph/typescript-graph.ts)                | Graph construction                      | Integration with mapped sources and MDX               |
| [MDX analysis](./src/analysis/mdx)                                          | Existing source projection              | Shared mapping responsibilities                       |
| [Experiment engine](./src/experiments/transformations/engine)               | Virtual transformations and comparisons | Original-coordinate editing and diagnostic comparison |
| [Git analysis](./src/analysis/git)                                          | Snapshot and declaration comparisons    | Mapped component changes                              |
| [Test prioritisation](./src/analysis/test-prioritisation.ts)                | Affected-test discovery                 | Traversal through framework dependencies              |
| [Dashboard](./src/dashboard)                                                | Visualiser report generation            | Mapper configuration and coverage information         |

### 3.1 Confirmed integration issues

The earlier feasibility experiment established five concrete findings.

1. Metalmark explicitly disables external code execution when creating the TypeScript API client.
2. Existing relationship collectors can recover imports and function calls from a mapped source.
3. Existing graph evidence uses generated TypeScript coordinates.
4. Generated helper declarations can enter the public symbol inventory.
5. The synthetic compiler program used for MDX augmentation loses content mapper configuration.

The current source review also identified three additional considerations.

- `-symbols` and `-calls` have independent collection paths. Graph normalisation alone would leave these commands inconsistent.
- Git comparisons currently derive changes from indexed declarations. Template-only modifications require additional change detection.
- The diagnostic formatter currently assigns a `TS` prefix to compiler diagnostics. TypeScript 7.1 exposes custom diagnostic sources for
  content mappers, which must be preserved.

These findings establish the starting point for the implementation.

---

## 4. Proposed architecture

### 4.1 High-level design

```text
                    Project Configuration
                             │
                    Execution Policy
                             │
                 TypeScript Compiler API
                             │
          ┌──────────────────┼──────────────────┐
          │                  │                  │
    Native Sources      Vue Mapper       Other Mappers
          │                  │                  │
          └──────────────────┼──────────────────┘
                             │
                   Compiler Snapshot
                             │
                  Source Mapping Registry
                             │
             ┌───────────────┴───────────────┐
             │                               │
      Generic TypeScript              Framework-Specific
          Analysis                        Analysis
             │                               │
             └───────────────┬───────────────┘
                             │
                Source Evidence Normalisation
                             │
                     Dependency Graph
                             │
        ┌──────────┬─────────┼─────────┬──────────┐
        │          │         │         │          │
      Impact     Tests      Diff   Experiments   UI
```

The implementation should introduce three primary responsibilities.

### A. Content mapper integration

Responsible for allowing TypeScript to discover and execute registered content mappers under an explicit execution policy.

### B. Source mapping

Responsible for maintaining the relationship between original source documents and their compiler-generated representations.

### C. Framework-specific analysis

Responsible for identifying framework semantics that cannot be reliably recovered through generic TypeScript analysis.

These responsibilities should remain independent. Adding another framework should require minimal changes to the first two.

---

## 5. Proposed source organisation

The following is a proposed organisation based on the existing repository structure. Individual files should only be introduced when their
responsibilities justify them.

```text
src/
├── project/
│   ├── typescript-project.ts
│   ├── typescript-project-diagnostics.ts
│   ├── project-files.ts
│   └── content-mappers/
│       ├── execution-policy.ts
│       ├── mapped-sources.ts
│       └── mapper-diagnostics.ts
│
├── analysis/
│   ├── source-mapping/
│   │   ├── source-mapping.ts
│   │   ├── source-locations.ts
│   │   ├── mapped-declarations.ts
│   │   └── mapped-relationships.ts
│   │
│   ├── frameworks/
│   │   └── vue/
│   │       ├── vue-components.ts
│   │       ├── vue-templates.ts
│   │       ├── vue-bindings.ts
│   │       └── vue-relationships.ts
│   │
│   ├── mdx/
│   ├── graph/
│   ├── relationships/
│   ├── symbols/
│   └── git/
│
├── experiments/
│   ├── filesystem/
│   └── transformations/
│       └── engine/
│           └── mapped-source-edits.ts
│
└── graph/
```

The existing `graph` directory should remain independent of TypeScript content mapper APIs and Vue-specific implementation details.

The framework integration should initially use internal interfaces. Designing a public third-party analyser plugin API can remain a separate
Phase V concern.

---

# 6. Implementation phases

## Phase 1 — Feasibility and compatibility investigation

### Objective

Establish the exact behaviour of TypeScript 7.1.2 and the real Vue content mapper before committing to the mapping architecture.

The earlier experiment established compiler feasibility using a purpose-built mapper. The real Vue mapper introduces additional complexity
through its generated service scripts, framework helpers and template transformations.

### 6.1 Establish a reference Vue project

Prepare an isolated fixture containing:

- A TypeScript application entry point.
- A root Vue component.
- Multiple nested Vue components.
- Shared TypeScript utility functions.
- A composable.
- Shared interfaces and type aliases.
- Typed component props.
- Template expressions.
- Event handlers.
- Unit tests.
- A standalone MDX document.
- An intentionally invalid component.

The fixture should include both positive and negative dependency cases.

### 6.2 Investigate the compiler representation

For each Vue source file, establish:

- Its canonical source filename.
- Its virtual filename.
- Its generated TypeScript text.
- Its original text.
- Its source mapping segments.
- The content mapper identity.
- Whether supplemental source files are generated.
- How symbols and aliases resolve.
- How template expressions appear in the generated syntax tree.
- How script setup declarations are represented.
- How generated component exports are represented.
- Which positions TypeScript diagnostics use.
- Whether source mappings remain stable after unrelated edits.

The Vue mapper currently produces TypeScript service scripts through `@vue/language-core` and supports dynamic project configuration. Its
configuration and mapping behaviour should be verified against a pinned version.
[Vue content mapper documentation](https://www.npmjs.com/package/@vue/content-mapper)

### 6.3 Investigate compiler API compatibility

Test the following independently:

- Configured project creation.
- Snapshot updates.
- In-memory file overlays.
- Modified configuration overlays.
- Added and removed Vue files.
- Module resolution.
- Project references.
- Mapper process disposal.
- Repeated project creation.
- Git snapshot filesystem callbacks.
- Mixed Vue and MDX projects.

### 6.4 Establish a compatibility record

Record the tested versions of:

- Node.js.
- TypeScript.
- Vue.
- Vue content mapper.
- Relevant Vue language tooling.

The mapper is currently distributed through prerelease versions. Compatibility must be established against a specific tested release.

### Acceptance criteria

- The real Vue mapper successfully loads through Metalmark's existing TypeScript API.
- A Vue component can resolve a TypeScript function.
- A TypeScript module can resolve a Vue component.
- A template expression can produce an attributable compiler diagnostic.
- Original source positions can be recovered.
- A virtual TypeScript change affects an unchanged Vue component.
- Known unsupported constructs are documented.
- Mapper process lifetime and resource behaviour are understood.

**Exit condition:** A verified description of the real mapper's behaviour and a defensible decision about which Vue semantics can be derived
directly from it.

---

## Phase 2 — Content mapper execution and project ingestion

### Objective

Allow Metalmark to analyse projects containing registered content mappers while preserving its existing execution behaviour by default.

### 6.5 Introduce an execution policy

Add a shared project analysis option controlling external code execution.

The proposed public CLI option is `-run-external-code`.

| Project configuration  | Execution permission | Expected behaviour                        |
| ---------------------- | -------------------- | ----------------------------------------- |
| No mappers             | Disabled             | Existing analysis                         |
| No mappers             | Enabled              | Existing analysis                         |
| Registered mapper      | Disabled             | Report incomplete mapper coverage         |
| Registered mapper      | Enabled              | Execute the configured mapper             |
| Missing mapper         | Enabled              | Report mapper resolution failure          |
| Invalid mapper         | Enabled              | Report configuration or execution failure |
| Mapper process failure | Enabled              | Report failed or incomplete analysis      |

The option must propagate consistently through every command that opens a compiler project.

This includes `-inspect`, `-symbols`, `-calls`, `-graph`, `-impact`, `-cycles`, `-tests`, `-diff`, `-experiment` and `-visualiser`.

### 6.6 Preserve TypeScript's configuration semantics

Metalmark should delegate mapper registration and file eligibility to TypeScript wherever possible.

This includes:

- Mapper packages.
- Default extensions.
- Explicit extensions.
- Mapper-specific options.
- Inclusion and exclusion patterns.
- Inherited configurations.
- Project references.
- Files included through imports.
- Multiple registered mappers.

Metalmark should avoid maintaining a separate implementation of TypeScript's configuration resolution rules.

### 6.7 Extend project inspection

The inspection report should expose additional information when content mappers are relevant.

| Information                       | Purpose                                                 |
| --------------------------------- | ------------------------------------------------------- |
| Mapper identity                   | Identify the active package and version where available |
| Execution status                  | Distinguish active, disabled and failed mappers         |
| Original source inventory         | Identify the files included in analysis                 |
| Mapped source count               | Quantify mapper participation                           |
| Unsupported or incomplete sources | Communicate analysis limitations                        |
| Mapper diagnostics                | Explain configuration or execution failures             |

A source file appearing in TypeScript's source inventory does not establish that it was successfully transformed. The previous experiment
demonstrated this when mapper execution was disabled.

### 6.8 Preserve configuration during augmentation

Rework the existing `withAdditionalSources` implementation so that adding virtual sources retains the configured project's mapper
registrations.

The first approach to validate is the in-memory configuration overlay that succeeded in the earlier experiment.

It must preserve:

- Existing root files.
- Existing inclusion and exclusion behaviour.
- Compiler options.
- Inherited configuration.
- Project references.
- Mapper configuration.
- Virtual source additions.

The configuration on disk must remain untouched.

### Acceptance criteria

- External mapper execution remains disabled by default.
- All applicable CLI commands honour the same execution policy.
- Disabled mappers produce actionable diagnostics.
- Successfully mapped files appear under their original names.
- Mapper failures cannot produce misleading clean reports.
- Mixed Vue and MDX projects retain both source types.
- Projects without content mappers retain existing behaviour.

---

## Phase 3 — Generic source mapping infrastructure

### Objective

Provide a reusable mechanism for relating compiler-generated syntax, symbols and evidence to original source documents.

This is the most important architectural phase.

### 6.9 Introduce a source mapping registry

Each compiler snapshot should maintain its own mapping registry.

For each relevant source, the registry should establish:

- Original file identity.
- Compiler source identity.
- Original text.
- Generated text.
- Mapper identity.
- Available span mappings.
- Associated supplemental source files.
- Mapping capabilities.

TypeScript already provides much of this information through `SourceFile`, `spanMap`, `originalText`, `contentMapper` and related
properties.

Metalmark should use these public APIs directly.

The registry should distinguish three source categories.

| Category            | Description                                                         |
| ------------------- | ------------------------------------------------------------------- |
| Native source       | Original and compiler representations are identical                 |
| Mapped source       | A compiler representation corresponds to a source document          |
| Supplemental source | An additional compiler input belongs to a canonical source document |

The existing MDX projection mechanism should be capable of implementing the same mapping responsibilities where appropriate.

### 6.10 Maintain two coordinate systems

Metalmark needs to explicitly distinguish between:

**Compiler coordinates**

Positions in the generated source used for syntax traversal, symbol resolution, type checking and compiler operations.

**Original source coordinates**

Positions in the developer-authored document used for public reports, graph evidence, comparisons and virtual source edits.

The distinction must remain explicit throughout analysis.

A blanket modification of [sourceLocation](./src/analysis/syntax/typescript-ast.ts) would introduce problems because internal consumers
sometimes translate reported positions back into compiler offsets.

In particular, [graph-inputs.ts](./src/analysis/graph/graph-inputs.ts) currently uses relationship locations when constructing declaration
representations for Git comparisons.

Source mapping should occur at well-defined boundaries after compiler-dependent operations have completed.

### 6.11 Establish mapping fidelity rules

TypeScript's span mapping API distinguishes precise mappings from approximate, atomic and unavailable mappings.

Metalmark should define how each category may be used.

| Mapping quality            | Reporting                | Dependency evidence                                   | Automated edits          |
| -------------------------- | ------------------------ | ----------------------------------------------------- | ------------------------ |
| Exact correspondence       | Allowed                  | Allowed                                               | Allowed after validation |
| Whole-token correspondence | Allowed when unambiguous | Allowed when semantically verified                    | Initially rejected       |
| Approximate correspondence | Explicitly qualified     | Restricted                                            | Rejected                 |
| No original correspondence | Omitted                  | Omitted unless a framework rule establishes ownership | Rejected                 |

The mapper's feature-specific mapping capabilities must also be respected when interpreting references, declarations and rename operations.

[TypeScript content mapper implementation documentation](https://www.typescriptlang.org/docs/handbook/content-mappers/implementation.html)

### 6.12 Normalise original locations

The source mapping infrastructure must handle:

- Multiline mappings.
- Unicode characters.
- UTF-16 position calculations.
- Different line endings.
- Empty source regions.
- Generated prefixes and suffixes.
- One original expression represented multiple times.
- Mappings spanning multiple segments.
- Position boundaries between adjacent segments.
- Supplemental compiler files.

Metalmark's public coordinates must remain one-based.

### 6.13 Prevent generated code leakage

The generated TypeScript representation can contain:

- Framework helper functions.
- Synthetic variables.
- Generated type declarations.
- Framework-specific imports.
- Generated component wrappers.
- Additional references introduced for type checking.

These may be useful for compiler resolution while remaining inappropriate as public application symbols.

Metalmark should retain them internally when needed and exclude them from public results unless a framework analyser establishes an
application-level meaning.

Filtering must be based on mapping evidence and semantic ownership. Generated naming conventions alone are insufficient.

### Acceptance criteria

- All public mapped-source evidence resolves to the original document.
- Synthetic declarations do not appear in public symbol inventories.
- Generated imports do not introduce fabricated package dependencies.
- Repeated generated representations do not duplicate original evidence.
- Supplemental files do not appear as independent application files.
- Native TypeScript positions remain unchanged.
- Mapping failures are handled predictably.

---

## Phase 4 — Generic dependency analysis integration

### Objective

Extend Metalmark's existing analysis engine to process mapped sources consistently.

### 6.14 Declaration indexing

Extend the declaration index to distinguish between compiler-visible and publicly reportable declarations.

Compiler-visible declarations may include generated constructs needed to resolve application dependencies.

Public declarations must have an established original identity.

The index should preserve the connection between these representations so that an application reference passing through generated helpers
can still resolve to an original declaration when the relationship is provable.

### 6.15 Stable symbol identity

Continue using Metalmark's existing source-relative identity conventions.

For example, the following are desirable public identities.

| Declaration        | Proposed identity                                        |
| ------------------ | -------------------------------------------------------- |
| Vue component file | `file:src/components/ProductCard.vue`                    |
| Setup function     | `function:src/components/ProductCard.vue#calculatePrice` |
| Setup variable     | `variable:src/components/ProductCard.vue#total`          |
| Local interface    | `interface:src/components/ProductCard.vue#Props`         |
| Interface property | `property:src/components/ProductCard.vue#Props.price`    |

Generated filenames such as `ProductCard.vue.ts` must never become public source identities.

Component-level identity requires a specific design decision. I recommend using the canonical file node for component-level template
ownership initially, while preserving individually indexed declarations where available.

An explicit component node should only be introduced if file-level ownership proves insufficient for dependency traversal, Git comparison or
visualisation.

### 6.16 Integrate relationship collectors

Review each existing relationship collector against mapped source representations.

| Relationship      | Expected behaviour                                |
| ----------------- | ------------------------------------------------- |
| `IMPORTS`         | Original imports and resolved application modules |
| `CALLS`           | Developer-authored invocation sites               |
| `REFERENCES`      | Resolved application symbol references            |
| `READS`           | Reads of application values and properties        |
| `WRITES`          | Writes to application values and properties       |
| `TYPE_DEPENDS_ON` | Application-level type dependencies               |
| `EXTENDS`         | Original inheritance relationships                |
| `IMPLEMENTS`      | Original implementation relationships             |
| `RENDERS`         | Framework-specific rendering relationships        |
| `TESTS`           | Existing supported test registrations and targets |
| `IPC`             | Existing supported Electron relationships         |

The implementation should reuse the existing collectors wherever they produce correct semantic results.

Framework-specific corrections should be introduced only where the compiler-generated structure obscures the original meaning.

### 6.17 Normalise all public analysis paths

Apply the same mapping and filtering rules to:

- Symbol reports.
- Parameter signatures.
- Inferred type descriptions.
- Resolved call reports.
- Unresolved call reports.
- Dependency graphs.
- Impact reports.
- Cycle reports.
- Experiment results.
- Git reports.
- Test prioritisation paths.

Inferred types also require scrutiny because generated helper names may appear inside formatted type descriptions.

### Acceptance criteria

- A TypeScript utility imported into Vue produces a correct `IMPORTS` edge.
- A Vue function calling a TypeScript utility produces a correct `CALLS` edge.
- A Vue declaration depending on a TypeScript interface produces a correct type relationship.
- Reverse impact reaches the appropriate Vue consumers.
- Generated helpers introduce no visible dependencies.
- `-symbols`, `-calls` and `-graph` agree on identities and locations.
- Every public graph relationship has valid endpoints.

---

## Phase 5 — Vue-specific semantic analysis

### Objective

Recover Vue framework semantics that generic TypeScript analysis cannot reliably express.

This phase establishes the first framework-specific analyser.

### 6.18 Component discovery

Identify Vue components using the canonical mapped source, mapper identity and verified source structure.

The analyser should understand:

- Standard script blocks.
- Script setup blocks.
- Combined script blocks.
- Template regions.
- Component imports.
- Local declarations made available to templates.
- Component exports.

Vue's script setup syntax makes top-level bindings available to the template, which gives Metalmark a useful basis for establishing static
relationships. [Vue script setup documentation](https://vuejs.org/api/sfc-script-setup.html)

### 6.19 Template dependency extraction

Investigate whether the mapper provides enough evidence to reconstruct template relationships directly.

Where sufficient, reuse the mapped TypeScript syntax and compiler-resolved symbols.

Where insufficient, use Vue's official source parsing facilities to identify the original template structure, subject to a separate
dependency decision.

Do not attempt to implement a complete Vue template parser internally.

### 6.20 Component rendering

Recognise statically resolvable component usage.

Consider the following application structure.

```text
App.vue
└── ProductList.vue
    └── ProductCard.vue
        └── PriceLabel.vue
```

The expected component relationships are:

```text
App.vue
    └── RENDERS → ProductList.vue

ProductList.vue
    └── RENDERS → ProductCard.vue

ProductCard.vue
    └── RENDERS → PriceLabel.vue
```

The analyser should account for:

- Direct component imports.
- Aliased component imports.
- PascalCase component tags.
- Equivalent kebab-case component tags.
- Statically resolvable namespace components.
- Components imported through re-exported modules.

Negative controls should cover:

- Native HTML elements.
- Unresolved global components.
- Shadowed identifiers.
- Arbitrary strings resembling component names.
- Runtime-selected components.
- Framework-generated render helpers.

An import by itself must never establish a rendering relationship.

### 6.21 Template expressions

Support statically resolvable expressions occurring in:

- Text interpolation.
- Attribute bindings.
- Conditional directives.
- List rendering expressions.
- Event bindings.
- Component property bindings.
- Supported two-way bindings.

Distinguish between passing a function reference and invoking a function.

A template event handler referring to `saveProduct` should produce a reference relationship when that is what the developer authored. An
explicit invocation should produce a call relationship.

Compiler-generated wrapper calls must not distort this distinction.

### 6.22 Props and type dependencies

Support common typed prop declarations and their relationships to application types.

Investigate:

- Imported props interfaces.
- Inline props declarations.
- Destructured props.
- Default values.
- Property reads from templates.
- Prop types referenced through imported aliases.
- Parent-to-child property bindings.

The first implementation should reuse existing dependency kinds wherever their semantics are sufficient.

Dedicated relationships for prop passing, emitted events or slots should be considered separately after establishing a concrete analytical
need.

### 6.23 Composables

Verify dependency extraction for Vue composables, including:

- Imported composable functions.
- Calls inside script setup.
- Returned object destructuring.
- References inside templates.
- Reactive values.
- Computed expressions.
- Supported callback dependencies.

Vue-specific reactive behaviour should remain subject to Metalmark's static analysis limitations. Runtime dependency tracking is outside the
initial scope.

### 6.24 Dependency ownership

Define how template dependencies attach to the graph.

| Source construct         | Proposed owner                                   |
| ------------------------ | ------------------------------------------------ |
| Function body            | Indexed function                                 |
| Variable initializer     | Indexed variable                                 |
| Method body              | Indexed method                                   |
| Script-level expression  | Component file                                   |
| Template expression      | Component file or verified component declaration |
| Rendered child component | Parent component                                 |
| Generated helper         | No independent public owner                      |

This requires particular attention to graph connectivity.

A utility used by a setup variable that is referenced by a template should allow reverse impact to reach the component, its parents and any
statically connected tests.

### Acceptance criteria

- Static Vue component rendering produces `RENDERS` relationships.
- Template function calls resolve to their original targets.
- Function references and invocations remain distinguishable.
- Imported props types participate in impact analysis.
- Composable usage connects to the correct consumers.
- Native HTML elements do not produce component nodes.
- Generated framework helpers do not appear as application calls.
- Dynamic or ambiguous constructs produce no fabricated certainty.

---

## Phase 6 — Diagnostics and analysis coverage

### Objective

Ensure Metalmark communicates both compiler findings and the actual extent of mapper-backed analysis.

### 6.25 Preserve diagnostic sources

Extend [typescript-project-diagnostics.ts](./src/project/typescript-project-diagnostics.ts) to account for mapper-authored diagnostics.

The implementation must distinguish:

- Standard TypeScript diagnostics.
- Mapper configuration diagnostics.
- Mapper-authored source diagnostics.
- Mapper execution failures.
- Metalmark analysis limitations.

Preserve each diagnostic's original source prefix where available.

### 6.26 Avoid double mapping

TypeScript may already return diagnostics in original source coordinates.

The previous feasibility experiment confirmed this behaviour for a mapped type error.

Metalmark should establish which APIs return original positions and which return compiler positions before applying its own mapping.

### 6.27 Report incomplete analysis

Introduce explicit warnings or errors for circumstances including:

- Disabled mapper execution.
- Unavailable mapper packages.
- Failed mapper initialisation.
- Invalid mapper results.
- Missing source mappings.
- Unsupported framework constructs affecting coverage.
- Inconsistent mapper configuration between snapshots.

Reporting should distinguish between an ordinary application type error and an inability to perform the requested analysis reliably.

### 6.28 Define failure behaviour

| Condition                                        | Recommended result                                                |
| ------------------------------------------------ | ----------------------------------------------------------------- |
| Application type error                           | Return analysis with diagnostics                                  |
| Unsupported dynamic expression                   | Preserve supported analysis and report relevant limitations       |
| Mapper disabled                                  | Return supported analysis with explicit incomplete coverage       |
| Mapper unavailable                               | Report failure or incomplete coverage according to affected scope |
| Mapper process crashes                           | Fail affected analysis explicitly                                 |
| Experiment cannot establish comparable snapshots | Reject experiment                                                 |
| Required source edit cannot be mapped            | Reject transformation                                             |

### Acceptance criteria

- TypeScript and Vue diagnostics retain accurate identities.
- Every reported diagnostic refers to the correct original source.
- Diagnostics remain deterministic across repeated executions.
- Disabled or failed mappers cannot silently produce complete-looking results.
- Impact and test reports communicate relevant analysis limitations.
- Existing clean TypeScript projects retain their current report behaviour.

---

## Phase 7 — Counterfactual analysis and virtual filesystem integration

### Objective

Extend Metalmark's experimentation engine so that changes to TypeScript application code can be evaluated against Vue consumers.

This should be delivered in two stages.

### Stage A — Experiments affecting mapped sources

Initially support transformations targeting native TypeScript files while including mapped Vue components in the resulting analysis.

| Transformation                   | Expected Vue-related result                   |
| -------------------------------- | --------------------------------------------- |
| Change function parameters       | Detect incompatible component calls           |
| Change return type               | Detect incompatible script and template usage |
| Delete function                  | Detect broken imports and references          |
| Change interface property        | Detect incompatible prop or property usage    |
| Rename function in isolated mode | Detect unresolved references                  |
| Move function in isolated mode   | Detect broken imports                         |
| Remove import                    | Detect affected application dependencies      |

The experiment engine should compare two independent compiler snapshots using consistent mapper execution settings.

Both snapshots must retain:

- The same selected project.
- The same mapper package version.
- Equivalent mapper configuration unless intentionally changed.
- The same filesystem baseline.
- Correct original source identities.

### 6.29 Extend diagnostic comparison

The existing [diagnostic delta implementation](./src/experiments/transformations/engine/diagnostic-delta.ts) uses source positions to match
diagnostics across baseline and modified snapshots.

Mapped files introduce a distinction between the diagnostic's original location and the compiler source's generated text.

The comparison must operate on original source coordinates when matching developer-authored changes.

It should correctly handle:

- Existing errors shifted by preceding edits.
- Errors inside modified source regions.
- Errors introduced in unchanged Vue components.
- Errors resolved by TypeScript contract changes.
- Mapper-generated changes that preserve application meaning.

### 6.30 Extend graph comparison

Compare normalised application graphs.

Generated helper additions, removals and renames must not produce application-level graph deltas.

Where useful, introduce a general mapped-reference report for affected original locations, drawing from the existing `affectedMdxReferences`
behaviour.

Existing MDX report fields should remain compatible.

### 6.31 Preserve baseline integrity

The experiment runner currently tracks filesystem inputs to detect modifications between analyses.

External mappers may independently read configuration, package metadata and plugin files. Those reads may occur outside Metalmark's compiler
filesystem callbacks.

Investigate and account for:

- Mapper package versions.
- Mapper manifests.
- Mapper options.
- Vue version changes.
- Additional mapper configuration files.
- Dynamically discovered framework plugins.
- Mapper configuration identity where exposed through the public API.

If Metalmark cannot establish reliable snapshot equivalence for a particular mapper configuration, it should explicitly limit or reject the
experiment.

### Stage B — Direct mapped-source transformations

Once Stage A is reliable, introduce transformations targeting declarations inside Vue files.

Each transformation must:

1. Locate the compiler declaration.
2. Establish the corresponding original source range.
3. Verify that the complete edit is precisely representable.
4. Apply the edit to the original Vue document in memory.
5. Allow the mapper to regenerate the compiler representation.
6. Reanalyse the resulting project.
7. Validate that the intended declaration or reference changed.
8. Compare diagnostics and dependency graphs.

Initial direct transformations should favour straightforward, precisely mapped script declarations.

Coordinated rename and move operations require additional validation of all affected references, including template usages.

### Acceptance criteria

- A TypeScript signature change detects incompatible Vue consumers.
- An interface modification detects affected template expressions.
- A no-op experiment produces an empty graph and diagnostic delta.
- Unrelated generated helper changes produce no false application changes.
- Original Vue document contents remain unchanged on disk.
- Unsupported mapped edits are rejected safely.
- Coordinated transformations cannot silently omit required Vue references.
- Mapper-related baseline changes invalidate comparisons where necessary.

---

## Phase 8 — Git comparison integration

### Objective

Include mapped components in Metalmark's existing Git-based change analysis.

### 6.32 Preserve snapshot fidelity

The existing [Git snapshot filesystem](./src/analysis/git/git-snapshot.ts) supports:

- Committed revisions.
- The Git index.
- The working tree.
- Supplied patches.

Each endpoint should provide the appropriate original source contents to the mapper.

The central challenge concerns external mapper processes that may read the physical filesystem independently of the compiler's virtual
filesystem.

The implementation must demonstrate that analysing a historical Vue component uses the correct historical source and applicable project
configuration.

### 6.33 Define mapper trust for Git endpoints

Mapper execution introduces a security consideration when comparing revisions containing modified configuration or dependency metadata.

A patch or historical revision could change which external code TypeScript attempts to execute.

The proposed policy is to establish an explicitly trusted mapper set from the selected local environment and validate each endpoint against
it before permitting execution.

If TypeScript's public API cannot enforce this safely, restrict mapper-enabled Git analysis to supported configurations until an appropriate
isolation mechanism is available.

A change to mapper configuration must never silently expand execution permissions.

### 6.34 Detect mapped declaration changes

Extend declaration comparison to use meaningful original application syntax.

Support:

- Added Vue declarations.
- Removed Vue declarations.
- Modified setup functions.
- Modified variable initializers.
- Changed component imports.
- Changed type dependencies.
- Changed component rendering targets.
- Changed template expressions.

### 6.35 Detect template-only changes

This requires explicit work because the current Git analysis identifies changed declarations through declaration text and dependency
targets.

A template can change without modifying any indexed TypeScript declaration.

Metalmark should therefore establish a component-level comparison representation containing meaningful template syntax and resolved
dependencies.

The comparison should distinguish:

- A changed function call.
- A changed property binding.
- A changed rendered component.
- Added or removed application expressions.
- Meaningful template structure changes.
- Formatting-only changes.
- Generated helper changes.

The exact scope of non-expression markup changes should be documented before acceptance.

### Acceptance criteria

- Revision comparisons use the appropriate original Vue documents.
- Staged changes are distinguished from unstaged changes.
- Patches containing Vue modifications are analysed correctly.
- Template-only changes produce appropriate component changes.
- Formatting-only modifications do not create false semantic changes.
- Removed components retain baseline impact information.
- Generated helper differences do not appear as developer-authored changes.
- Untrusted configuration changes cannot initiate arbitrary mapper execution.

---

## Phase 9 — Impact analysis and test prioritisation

### Objective

Verify that mapped-source dependencies participate correctly in Metalmark's existing graph traversal.

The graph engine should require minimal changes provided the previous phases establish correct identities, ownership and relationship
direction.

### 6.36 Establish an end-to-end dependency scenario

Use an independently specified fixture containing the following relationships.

```text
ProductPage.test.ts
        │
      TESTS
        ▼
   loadProducts()
        │
      CALLS
        ▼
   formatPrice()
```

And a separate component consumption path:

```text
ProductPage.vue
        │
     RENDERS
        ▼
 ProductList.vue
        │
     RENDERS
        ▼
 ProductCard.vue
        │
      CALLS
        ▼
  formatPrice()
```

A change to `formatPrice` should identify the appropriate direct and transitive consumers across both paths.

### 6.37 Verify graph operations

Test:

- Direct impact.
- Transitive impact.
- Maximum depth.
- Relationship filters.
- Multiple selected targets.
- Per-target impact.
- Compact impact reports.
- Circular dependencies.
- Parallel dependency paths.
- Consistent dependency distances.

### 6.38 Extend test prioritisation

Ensure test prioritisation can traverse Vue application dependencies when a recognised test relationship provides a valid entry point.

The existing implementation deliberately requires explicit `TESTS` relationships.

Preserve that requirement.

Vue test patterns such as mounting components through Vue Test Utils or rendering through testing libraries may require additional
recognition rules. These should be independently specified and validated before claiming coverage.

A test importing a component does not automatically establish that it exercises that component.

### Acceptance criteria

- Reverse impact crosses native and mapped source boundaries.
- Relationship filters retain their established semantics.
- Application cycles involving Vue components are detected.
- Supported test relationships produce valid explanation paths.
- Skipped tests and unsupported registrations retain existing exclusions.
- Git-based test prioritisation accounts for template-only changes.
- Unrelated tests are excluded from controlled fixtures.

---

## Phase 10 — Visualiser integration

### Objective

Represent Vue components and other mapped sources naturally within Metalmark's existing visualiser.

### 6.39 Project explorer

Support:

- Original `.vue` filenames.
- Component-level nodes.
- Developer-authored declarations.
- Original source locations.
- Correct source grouping.
- Mapper analysis warnings.

Generated TypeScript files and supplemental compiler inputs should remain hidden from the normal project explorer.

### 6.40 Dependency visualisation

Ensure the visualiser correctly represents:

- Vue-to-Vue rendering.
- Vue-to-TypeScript calls.
- TypeScript-to-Vue imports.
- Component-level impact paths.
- Typed prop dependencies.
- Vue-related circular dependencies.

Reuse existing relationship colours and interaction patterns wherever possible.

### 6.41 Git comparison interface

Display:

- Original component filenames.
- Original Vue document diffs.
- Changed declarations.
- Component-level template changes.
- Affected consumers.
- Baseline and head diagnostics.

### 6.42 Execution permissions

The visualiser server and its report workers must inherit the mapper execution policy selected at startup.

Browser requests must never be able to independently enable external code execution.

### Acceptance criteria

- Vue components appear under their original names.
- Selecting mapped dependencies shows original source locations.
- No generated helper nodes are displayed.
- Git comparisons display original Vue source.
- Mapper warnings are visible.
- Existing TypeScript visualisation remains unchanged.
- Browser-based acceptance tests cover mapped project exploration and comparisons.

---

## Phase 11 — MDX consolidation

### Objective

Reduce duplicated source mapping responsibilities while preserving established MDX behaviour.

Metalmark already provides significant MDX functionality through its existing projection mechanism.

That functionality includes capabilities that a registered content mapper may handle differently, particularly standalone document discovery
and operation without executing project plugins.

The consolidation should proceed incrementally.

### 6.43 Extract common responsibilities

Identify reusable logic for:

- Original source identity.
- Source coordinate translation.
- Generated declaration suppression.
- Relationship evidence normalisation.
- Parameter signature mapping.
- Diagnostic location mapping.
- Affected-reference reporting.

### 6.44 Preserve MDX-specific responsibilities

Retain:

- Existing MDX discovery rules.
- Static parsing.
- Existing exclusion behaviour.
- Declaration-file association.
- Standalone document support.
- Original MDX diagnostic behaviour.
- Current transformation restrictions.

### 6.45 Prevent duplicate processing

Define deterministic ownership when a project registers an MDX content mapper while Metalmark's built-in MDX analyser is also available.

Only one mechanism should produce application dependencies for each document.

I recommend preserving the built-in implementation as the default until equivalent behaviour has been demonstrated through acceptance tests.

### Acceptance criteria

- Existing MDX acceptance tests continue to pass.
- Mixed Vue and MDX projects retain both dependency sets.
- Registered MDX mappers cannot duplicate graph evidence.
- Existing MDX-only projects retain their current behaviour.
- Shared mapping infrastructure introduces no regression in MDX experiments.

---

# 7. Security and execution model

Content mappers introduce a meaningful change to Metalmark's trust model.

TypeScript explicitly requires permission for external mapper execution because these mappers run as external processes.
[TypeScript 7.1 announcement](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1/)

## 7.1 Required safeguards

| Concern                  | Required behaviour                                                 |
| ------------------------ | ------------------------------------------------------------------ |
| Default execution        | External code disabled                                             |
| Project configuration    | Cannot grant execution permission independently                    |
| Mapper installation      | Never installed automatically                                      |
| Mapper package selection | Controlled through explicit project configuration and trust policy |
| Git revisions            | Cannot silently introduce newly trusted executables                |
| Untrusted patches        | Must not trigger unauthorised execution                            |
| Visualiser requests      | Cannot elevate execution permissions                               |
| Mapper failures          | Reported explicitly                                                |
| Resource consumption     | Measured and bounded where technically possible                    |
| Process lifecycle        | Mapper processes released after analysis                           |

## 7.2 Virtual filesystem limitations

Metalmark's virtual filesystem controls the filesystem view provided to the TypeScript compiler.

An external mapper process can potentially perform its own operating-system filesystem operations independently.

Consequently, a mapper-enabled analysis requires a distinction between:

- Metalmark's guarantee that its own transformations remain in memory.
- The behaviour of external code explicitly authorised by the user.

Metalmark must document that distinction accurately.

A dedicated operating-system sandbox could be investigated separately if required. The initial implementation should avoid claiming
isolation that the compiler API does not provide.

---

# 8. Dependency strategy

The core Metalmark runtime should continue using its existing TypeScript dependency.

Framework-specific packages should preferably belong to the analysed project. Reproducible integration tests can use explicitly pinned
development fixtures.

The following packages are candidates for the feasibility and testing phase.

| Package               | Purpose                                       | GitHub                                                          | npm                                                           |
| --------------------- | --------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------- |
| `@vue/content-mapper` | Vue compiler integration                      | [vuejs/language-tools](https://github.com/vuejs/language-tools) | [Registry](https://www.npmjs.com/package/@vue/content-mapper) |
| `vue`                 | Reference Vue application and framework types | [vuejs/core](https://github.com/vuejs/core)                     | [Registry](https://www.npmjs.com/package/vue)                 |
| `@vue/compiler-sfc`   | Original component structure, if required     | [vuejs/core](https://github.com/vuejs/core)                     | [Registry](https://www.npmjs.com/package/@vue/compiler-sfc)   |

The third dependency should only be considered if the mapper investigation demonstrates that source mappings and generated compiler syntax
cannot establish the necessary Vue semantics.

No package should be installed or added without separate approval.

---

# 9. Testing and acceptance strategy

Content mapper support should have a dedicated, repeatable acceptance suite integrated into Metalmark's existing
[acceptance audit](./test/acceptance/README.md).

## 9.1 Testing layers

| Layer                       | Responsibility                                     |
| --------------------------- | -------------------------------------------------- |
| Unit tests                  | Mapping boundaries, identity rules and filtering   |
| Compiler integration tests  | Real TypeScript mapper behaviour                   |
| Framework integration tests | Actual Vue component semantics                     |
| Graph tests                 | Correct nodes, relationships and evidence          |
| CLI acceptance tests        | Public command behaviour                           |
| Experiment tests            | Virtual changes and diagnostic comparisons         |
| Git acceptance tests        | Independent repository snapshots                   |
| Browser acceptance tests    | Visualiser behaviour                               |
| Regression tests            | Existing TypeScript, MDX and Electron capabilities |
| Performance tests           | Compiler and mapper resource consumption           |

## 9.2 Proposed acceptance fixture families

| Family           | Coverage                                                               |
| ---------------- | ---------------------------------------------------------------------- |
| `CM-CONFIG`      | Registration, inheritance, project selection and execution permissions |
| `CM-MAPPING`     | Exact, approximate, missing and duplicated mappings                    |
| `CM-IDENTITY`    | Canonical filenames and stable symbol IDs                              |
| `CM-GENERATED`   | Helper suppression and supplemental sources                            |
| `CM-IMPORTS`     | Cross-format module resolution                                         |
| `CM-SYMBOLS`     | Script declarations, types and parameter signatures                    |
| `CM-CALLS`       | Script and template invocations                                        |
| `CM-VALUES`      | References, property reads and writes                                  |
| `CM-TYPES`       | Imported interfaces and prop types                                     |
| `CM-RENDERS`     | Static Vue component rendering                                         |
| `CM-DIAGNOSTICS` | Original locations and custom diagnostic sources                       |
| `CM-IMPACT`      | Cross-format reverse traversal                                         |
| `CM-CYCLES`      | Mapped component dependency cycles                                     |
| `CM-EXPERIMENTS` | Virtual source changes and graph comparisons                           |
| `CM-GIT`         | Revisions, index, working tree and patches                             |
| `CM-TESTS`       | Affected-test selection                                                |
| `CM-MDX`         | Mixed source compatibility                                             |
| `CM-SECURITY`    | Execution permissions and untrusted configuration                      |
| `CM-UI`          | Visualiser integration                                                 |
| `CM-PERFORMANCE` | Time, memory and process lifecycle                                     |
| `CM-REGRESSION`  | Existing project behaviour                                             |

## 9.3 Independent expected results

The acceptance suite should use independent expectations wherever possible.

- Compiler diagnostics should be compared against the pinned TypeScript CLI with the same authorised mapper configuration.
- Dependency expectations should be derived from original fixture source.
- Expected source coordinates should be recorded against original documents.
- Graph traversal should be checked against independently defined relationships.
- Experiment results should be compared with equivalent physically modified temporary projects.
- Git results should be compared with independently materialised fixtures.
- Security tests should use a controlled mapper capable of recording whether execution occurred.

The implementation's own generated graph must not be used as the sole source of expected results.

## 9.4 Essential negative controls

The suite must establish that Metalmark does not:

- Execute mappers without permission.
- Treat generated helper declarations as application symbols.
- Treat generated type-checking calls as application calls.
- Interpret every imported component as rendered.
- Treat native HTML elements as Vue components.
- Link shadowed identifiers to unrelated declarations.
- Attribute generated dependencies to the wrong original file.
- Duplicate references represented multiple times by the mapper.
- Report unrelated generated changes as source changes.
- Apply edits to unmappable generated regions.
- Interpret incomplete analysis as a clean result.
- Execute newly introduced mapper packages from an untrusted patch.
- Modify original project files during supported experiments.

## 9.5 Acceptance gate

Introduce a dedicated audit selection, provisionally named `content-mappers`, following the existing acceptance audit conventions.

The gate should record:

- Candidate Git revision.
- Working-tree state.
- Node.js version.
- TypeScript version.
- Mapper version.
- Vue version.
- Required acceptance case IDs.
- Observed evidence.
- Test results.
- Known limitations.
- Outstanding defects.
- Performance measurements.

The gate should fail on missing, duplicate, skipped or failing required cases.

Final sign-off should require the complete existing Metalmark audit, the new content mapper audit, a production visualiser build and a
fresh-package installation test against a prepared Vue project.

---

# 10. Performance and scalability

Content mappers introduce additional processing costs through source translation, external processes, generated syntax trees and mapping
metadata.

The Vue mapper also uses worker threads and TypeScript API processes, making resource consumption an important consideration.

## 10.1 Benchmark project sizes

Prepare representative projects containing approximately:

- 10 Vue components.
- 100 Vue components.
- 500 Vue components.
- 1,000 Vue components.

Include mixed TypeScript and Vue dependency structures.

## 10.2 Measurements

| Measurement                | Purpose                                |
| -------------------------- | -------------------------------------- |
| Cold project loading       | Mapper startup overhead                |
| Graph construction         | Additional analysis cost               |
| Peak memory                | Generated compiler representation cost |
| Symbol extraction          | Declaration indexing overhead          |
| Impact query duration      | Traversal and project loading cost     |
| Experiment duration        | Repeated snapshot cost                 |
| Git comparison duration    | Two-endpoint analysis cost             |
| Mapper process count       | Resource management                    |
| Repeated execution         | Process and memory leaks               |
| Native project performance | Regression detection                   |

Establish the baseline measurements before setting performance thresholds.

Avoid introducing persistent mapper caches until configuration invalidation, source identity and snapshot isolation are proven reliable.

---

# 11. Recommended delivery milestones

I would divide the work into independently verifiable milestones rather than developing all functionality before the first usable release.

| Milestone | Deliverable                                   | Implementation phases | Relative effort |
| --------- | --------------------------------------------- | --------------------- | --------------- |
| M1        | Real Vue mapper feasibility                   | 1                     | Small           |
| M2        | Trusted mapper execution and source ingestion | 2                     | Medium          |
| M3        | Generic mapping and dependency analysis       | 3–4                   | Large           |
| M4        | Vue semantic analysis and diagnostics         | 5–6                   | Large           |
| M5        | Experiments affecting Vue consumers           | 7A                    | Medium–large    |
| M6        | Git comparison and test prioritisation        | 8–9                   | Large           |
| M7        | Visualiser integration                        | 10                    | Medium          |
| M8        | Direct Vue source transformations             | 7B                    | Large           |
| M9        | MDX consolidation and final acceptance        | 11                    | Medium          |

Security, regression testing and performance measurements should accompany each applicable milestone.

### First usable preview — M1 through M4

Developers could:

- Inspect Vue projects.
- Discover Vue declarations.
- Find TypeScript utilities consumed by Vue components.
- Trace template dependencies.
- Identify rendered components.
- Investigate change impact across Vue and TypeScript.
- Inspect mapped compiler diagnostics.
- Detect supported circular dependencies.

### Second usable preview — M5 through M7

Developers could additionally:

- Simulate TypeScript changes affecting Vue applications.
- Compare Vue-related Git changes.
- Identify potentially affected tests.
- Explore mapped dependencies visually.

### Complete initial implementation — M8 through M9

Developers could additionally perform supported direct transformations inside Vue documents, with the shared source mapping infrastructure
validated against existing MDX functionality.

---

# 12. Future framework expansion

Once Vue establishes the generic infrastructure, additional frameworks should follow a consistent integration procedure.

1. Identify an available content mapper.
2. Establish compiler and mapping compatibility.
3. Verify generic dependency extraction.
4. Identify missing framework semantics.
5. Implement the necessary framework-specific analysis.
6. Define supported and unsupported constructs.
7. Add independent acceptance fixtures.
8. Validate experiments, Git comparisons and existing framework compatibility.

| Framework   | Potential integration focus                                       |
| ----------- | ----------------------------------------------------------------- |
| Svelte      | Component rendering, reactive declarations and bindings           |
| Astro       | Frontmatter, component expressions and framework interoperability |
| Ember       | Template backing classes and component invocation                 |
| MDX         | Existing projection consolidation                                 |
| CSS Modules | Imported style references and property dependencies               |
| GraphQL     | Typed query and schema dependencies                               |

The amount of framework-specific work will depend on the quality of each mapper's generated representation and source mappings.

---

# 13. Definition of done

Content mapper support with Vue as the first framework can be considered complete when:

- [ ] Metalmark loads trusted, configured content mappers through TypeScript's public API.
- [ ] External code execution remains disabled by default.
- [ ] Vue components participate in the existing compiler-backed analysis engine.
- [ ] All publicly reported symbols have stable application-level identities.
- [ ] All reported source evidence refers to original developer-authored documents.
- [ ] Generated framework helpers are excluded from public analysis.
- [ ] Static Vue component rendering is represented correctly.
- [ ] Supported template expressions participate in dependency analysis.
- [ ] TypeScript changes can be evaluated against Vue consumers.
- [ ] Supported Vue source transformations operate entirely through in-memory edits.
- [ ] Git comparisons identify meaningful Vue changes, including template-only changes.
- [ ] Test prioritisation follows supported Vue dependency paths.
- [ ] The visualiser displays original Vue components and dependency evidence.
- [ ] Existing TypeScript, JavaScript, Electron and MDX functionality passes regression testing.
- [ ] Unsupported behaviour and incomplete analysis are communicated explicitly.
- [ ] Performance and process lifecycle measurements are recorded.
- [ ] The dedicated acceptance audit passes.
- [ ] The complete Metalmark acceptance audit passes.
- [ ] Public documentation describes setup, permissions, capabilities and limitations.

---

## 14. Recommended starting point

I recommend beginning with **M1 — Real Vue mapper feasibility**.

The most consequential unknown is how faithfully Vue's generated TypeScript representation preserves the application semantics Metalmark
needs to construct its dependency graph.

Specifically, we need to establish whether the mapper provides sufficient information to recover component rendering, template ownership,
imported bindings, typed props and original invocation sites without independently parsing Vue templates.

That investigation will determine the necessary complexity of the Vue analyser and the generic mapping infrastructure.

The earlier experiment has already established that the underlying compiler integration is viable. The next step is to establish **semantic
correctness against real Vue projects** before committing to the implementation architecture.
