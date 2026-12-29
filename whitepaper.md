# METALMARK

## A Static Analysis Framework for Software Change Impact Assessment and Counterfactual Refactoring

**Technical Whitepaper, v0.7.1**

November 2026 | Last update: December 2026

---

## Abstract

Modern software systems consist of increasingly interconnected components whose relationships extend beyond conventional module boundaries.
Consequently, even localised modifications to a codebase can produce cascading effects across application layers, interfaces, business logic
and infrastructure.

Existing software development workflows frequently address these consequences retrospectively through compilation, automated testing, code
review and production monitoring. Although these mechanisms are indispensable, they do not always provide developers with a comprehensive
understanding of the potential consequences of a modification before it is performed.

Metalmark proposes a local-first, deterministic software analysis framework that models source-code as a heterogeneous, directed dependency
graph. Through semantic static analysis, graph traversal, version-control integration and virtual source-code transformations, Metalmark
enables developers to investigate the potential propagation of software changes.

The framework introduces counterfactual refactoring: a mechanism through which developers can apply hypothetical modifications to virtual
representations of a codebase and investigate their structural and compile-time consequences without modifying the original source-code.

Initially targeting TypeScript applications, Metalmark aims to establish a foundation for explainable, reproducible and computationally
efficient software change impact assessment without relying on Large Language Models.

---

## 1. Introduction

Software complexity is not exclusively a function of codebase size. It also arises from the relationships between individual software
components.

A function containing ten lines of code may constitute a more architecturally significant component than an isolated module containing
thousands. Its significance is determined partly by the number, nature and importance of its relationships with other components.

A modification to a shared authentication utility, for example, may propagate consequences throughout middleware, API endpoints,
authorisation services, user interfaces and automated tests.

These relationships are often distributed across multiple files and architectural layers, making their collective implications difficult to
comprehend manually.

The problem becomes particularly pronounced in:

- Large and unfamiliar codebases.
- Applications experiencing rapid development.
- Legacy systems with insufficient documentation.
- Highly interconnected software architectures.
- Projects maintained by multiple development teams.
- AI-assisted software development workflows.

Metalmark, named after a butterfly species, draws its inspiration from the so-called butterfly effect: the concept that relatively small
changes within a system can produce disproportionately large consequences.

The analogy is conceptual rather than mathematical. Metalmark does not model software as a chaotic dynamical system. Instead, it
investigates how modifications propagate through structural relationships.

Its central proposition is that software changes should be evaluated not merely according to the code being modified, but also according to
the network of relationships surrounding that code.

## 2. Problem Statement

### 2.1 The limitations of file-level reasoning

Conventional dependency graphs frequently represent software systems at the file, package or module level.

Consider a module that exports three functions:

- `authenticateUser()`
- `calculatePermissions()`
- `formatUsername()`

Multiple application components import different functions from this module.

If `formatUsername()` is modified, a file-level dependency analysis may classify every consumer of the module as potentially affected.

However, components exclusively using `authenticateUser()` may have no relevant relationship with the modified function.

Such coarse-grained analysis can produce unnecessarily large impact sets, reducing their usefulness during development.

Metalmark addresses this problem by treating individual software symbols as first-class analytical entities.

### 2.2 The reactive nature of software validation

Compilation and automated testing primarily evaluate software after a modification has been introduced.

They answer questions such as:

- Does the modified program compile?
- Do the existing tests still pass?
- Has the application violated a specified invariant?

These mechanisms are essential, but they do not necessarily reveal the complete structural context of a modification.

Metalmark introduces an additional analytical stage: investigating potential consequences before, or alongside, implementation.

### 2.3 AI-assisted software development

AI coding agents introduce an additional motivation for change impact analysis.

An agent may modify numerous interconnected components during a single development operation. A human reviewer must subsequently evaluate
not only the generated code but also its implications for the surrounding architecture.

Metalmark could provide an independent, deterministic analytical layer through which human developers and automated agents inspect the
structural consequences of proposed changes.

It is not intended to determine whether AI-generated code is semantically correct. Instead, it provides evidence about the code's
relationships and potential exposure.

## 3. Design Principles

Metalmark is founded on six design principles.

### 3.1 Symbol-level granularity

Analysis should operate on individual functions, classes, methods, variables, types and other meaningful software entities rather than
exclusively on files.

### 3.2 Determinism

Identical source snapshots, configurations, analyser versions and analysis parameters should produce equivalent analytical results.

The core system should not depend on probabilistic language-model inference.

### 3.3 Explainability

Every reported dependency should be accompanied by evidence explaining why that relationship exists.

A developer should be able to trace an impact report back to specific source-code locations.

### 3.4 Local-first execution

Source-code analysis should take place within the developer's environment.

Proprietary source-code should not require transmission to an external analysis service.

### 3.5 Non-destructive experimentation

Developers should be able to investigate hypothetical modifications without altering their working source files.

### 3.6 Explicit uncertainty

Metalmark must distinguish established structural relationships, inferred dependencies, unresolved relationships and compiler-confirmed
consequences.

The absence of a detected dependency must not be presented as proof of safety.

## 4. Formal Model

### 4.1 Software as a directed graph

Metalmark represents a software snapshot as a heterogeneous directed graph:

**G = (V, E)**

Where:

- V represents the set of identifiable software entities.
- E represents the set of dependency relationships between those entities.

A vertex may represent a function, class, method, variable, type, interface, module, test or framework-specific construct.

A directed edge from vertex A to vertex B indicates that A depends on B through a particular relationship.

For example, if `checkout()` invokes `calculatePrice()`, an edge exists from `checkout()` to `calculatePrice()`.

### 4.2 Typed relationships

Not all software dependencies possess identical semantics.

Metalmark therefore defines a collection of relationship types.

| Relationship    | Meaning                                    |
| --------------- | ------------------------------------------ |
| CALLS           | A invokes B                                |
| REFERENCES      | A references B                             |
| IMPORTS         | A imports B                                |
| EXTENDS         | A inherits from B                          |
| IMPLEMENTS      | A implements B                             |
| READS           | A reads B                                  |
| WRITES          | A modifies B                               |
| RENDERS         | A renders B                                |
| TYPE_DEPENDS_ON | A depends on the type of B                 |
| TESTS           | A exercises B, where supported by evidence |

Additional relationships may be introduced through language-specific and framework-specific analysers.

Each edge should contain metadata describing its origin, source location, resolution mechanism and evidence classification.

### 4.3 Direct impact

The direct impact set of a vertex consists of all vertices that have an outgoing dependency edge towards that vertex.

For a modified function, this may include functions that invoke it, components that reference it or declarations that depend on its inferred
type.

### 4.4 Transitive impact

The transitive impact set consists of vertices that can reach the modified vertex through one or more dependency relationships.

Metalmark computes this set by traversing the dependency graph in reverse.

For a collection of modified symbols, the combined impact set is the union of their respective impact sets, excluding the original modified
symbols where appropriate.

Importantly, membership within an impact set establishes structural exposure. It does not establish that a component's observable behaviour
will necessarily change.

### 4.5 Evidence classification

Metalmark proposes three primary classifications of analytical findings:

| Classification | Interpretation                                                              |
| -------------- | --------------------------------------------------------------------------- |
| Established    | Relationship resolved through available semantic or structural evidence     |
| Inferred       | Relationship identified through heuristics or framework conventions         |
| Unresolved     | Potential relationship exists, but its target cannot be reliably determined |

Compiler diagnostics constitute a separate category of evidence concerning the validity of a particular software snapshot.

This separation prevents uncertain predictions from being presented as established failures.

## 5. Static Analysis Engine

### 5.1 Source-code ingestion

The analysis process begins by identifying the source files and compiler configuration associated with a project.

For TypeScript applications, Metalmark initially ingests:

- TypeScript and TSX source files.
- Compiler configuration files.
- Module-resolution settings.
- Project references, where supported.
- Relevant declaration files.

The analysis engine constructs a TypeScript program using the project's compiler configuration.

### 5.2 Abstract syntax trees

Source files are parsed into Abstract Syntax Trees (ASTs).

An AST represents the syntactic structure of source-code independently of its textual formatting.

Through AST traversal, Metalmark identifies declarations, expressions, function calls, imports, assignments and other relevant language
constructs.

However, syntactic information alone is insufficient to establish reliable symbol-level relationships.

Consider two different modules containing functions with identical names. A purely textual analysis cannot reliably determine which function
is referenced by a particular call.

Metalmark therefore combines AST traversal with semantic analysis.

### 5.3 Semantic symbol resolution

The TypeScript Compiler API provides access to compiler-level information, including resolved symbols, types, declarations and call
signatures [1].

Metalmark uses this information to associate references with their corresponding declarations.

Semantic resolution enables the analyser to investigate relationships involving:

- Imported aliases.
- Re-exported symbols.
- Function invocations.
- Class inheritance.
- Interface implementations.
- Type annotations.
- Inferred return types.
- Generic type references.

More complex constructs, including higher-order functions and dynamic dispatch, require additional analysis and may remain partially
unresolved.

A dependency site can supply useful evidence even when its destination is unknown. A literal relative import can identify a source path
without proving that the file exists. A computed module name identifies a loading operation without identifying a module. The graph records
the former as a relative-path reference and keeps the latter out of the edge set. Compiler resolution and explicit Node.js built-ins have
separate evidence classifications.

A call site raises two independent questions. Can the analyser connect the caller to a declaration in the project graph? What evidence
identifies the destination? A call to an imported Node.js function may have a known destination outside the graph. A call to a local
helper may lack an edge because its enclosing execution scope is unsupported. Keeping the reason for the missing edge separate from the
destination lets a reviewer distinguish those situations.

Metalmark follows compiler bindings through imports, re-exports and immutable local copies. Scoped identities allow a nested callable to
be a target and a caller in its own right. The enclosing declaration can retain evidence at the same source location. An invocation count
therefore measures something different from the number of caller relationships or the number of distinct graph edges.

Consider a factory that returns an object containing a local function. A consumer can destructure the object, rename the function and
call it. The analyser can follow the value back through the factory result to the original function. A returned closure or a directly
returned function-valued property can also have its own scoped identity. If the factory can return different implementations with the
same shape, the compiler may present one structural type. The analyser must consider the return expressions before connecting a caller
to one implementation. It also checks for writes when following a stored member.

The direction of the query matters for higher-order functions. At a call that consumes the result of an identity function, the
analyser can inspect the particular argument supplied there. Inside a helper that invokes a callback, one edge must be valid across
the helper's possible callers. For a private helper the compiler can sometimes enumerate every use, establish that each is a direct
invocation and identify the same unchanged input at each call. An exported helper can also receive calls from outside the project.
Evidence of a write works in the other direction. A single observed call to a helper that replaces an object's method can
invalidate the previous target. When a receiver passes to code whose body is unavailable, the declared parameter type can
help identify which members are exposed. A call in a callback declared before the handoff can still run afterwards.
The same distinction applies to a callback passed in JSX. A call to a local helper inside the callback has a source location
and an enclosing component. Whether the component receiving the callback will invoke it is a separate question.

When a local edge is absent, Metalmark distinguishes standard library, Node.js built-in, external dependency and project-local destinations
from dynamic calls and cases with insufficient evidence. The distinction depends on value provenance. A caller can inject an object that
satisfies a library interface while providing its own implementation. The compiler can identify the applicable signature in that case
without identifying the implementation. Similarly, an edge to a project interface expresses a dependency on its method contract.
When following a library result, the analyser examines the producer and its return type before generic substitution. A type parameter
can acquire a library type from a caller that supplies the value.

There are also cases where one invocation produces two distinct kinds of evidence. A concrete async function constructs a promise.
The analyser can attribute an operation on that promise to the standard library while keeping the result of an awaited call open.
To trace a callable through the await, it checks the returned value and whether the compiler expects awaiting it to change its type.
Similarly, a guard can eliminate a non-callable fallback while leaving several possible callback implementations.

The optional unresolved inventory retains a dynamic call's selected signature location or competing signature declarations where
available. A tool can use that evidence to find the contract behind an injected service, even when dispatch remains open.
Two environments may declare the same global function. TypeScript can merge their declarations and select a matching
overload without identifying the runtime environment. In that case the report preserves the competing declarations. Coverage
measurements should distinguish local call sites, identified library destinations, dynamic invocations with contract evidence and
sites for which no such evidence is available. The same source snapshot, compiler settings and dependencies are necessary when
comparing measurements. Even complete signature coverage leaves runtime choices unresolved.

### 5.4 Graph construction

Resolved software entities are converted into graph vertices.

Relationships between those entities are converted into directed, typed edges.

Each vertex receives an identifier derived from its declaration context, module location and symbol identity.

Identifiers must support comparison between software snapshots, even when source-code positions change.

Renames, relocations, anonymous functions and substantial structural transformations introduce identity-matching challenges. Metalmark
should explicitly report ambiguous matches rather than silently treating them as established equivalences.

## 6. Change Impact Analysis

### 6.1 Impact propagation algorithm

The initial impact analysis engine employs reverse breadth-first search.

The algorithm operates as follows:

1. Identify the modified software entities.
2. Initialise a traversal queue containing those entities.
3. Retrieve their immediate dependents.
4. Add previously unvisited dependents to the impact set.
5. Repeat the process until the traversal terminates or reaches a configured boundary.
6. Return the resulting impact set and its supporting dependency paths.

For a graph containing V vertices and E edges, a complete traversal has a worst-case time complexity of O(V + E).

A visited set prevents infinite traversal through circular dependencies.

Maintaining a reverse adjacency index enables efficient retrieval of incoming dependency relationships.

### 6.2 Dependency depth

Metalmark assigns each affected entity a minimum dependency distance from the modified entity.

| Distance | Interpretation         |
| -------- | ---------------------- |
| 0        | Modified entity        |
| 1        | Direct dependent       |
| 2        | Secondary dependent    |
| 3+       | Higher-order dependent |

Dependency distance provides structural context but does not independently determine the severity of a modification.

A distant dependency may be more critical than an immediate one.

### 6.3 Relationship-sensitive propagation

A naive traversal treats every relationship as equally relevant to every modification.

Metalmark proposes a more refined approach in which the type of modification influences which relationships are prioritised or traversed.

For example:

- A return-type modification emphasises call and type dependencies.
- A function deletion emphasises references, imports and invocations.
- A variable modification emphasises read and write relationships.
- An interface modification emphasises implementations and type dependencies.

Such filtering must remain conservative where the actual consequences are uncertain.

### 6.4 Git integration

Metalmark integrates with Git to identify modifications between source snapshots.

Supported analysis modes may include:

- Working tree versus HEAD.
- Staged changes versus HEAD.
- Commit versus parent commit.
- Branch versus branch.
- Proposed patch versus baseline.

A single snapshot can also be inspected as a complete dependency graph. A revision, the index, the working tree or a patch applied to a
baseline supplies the project sources and configuration. Temporary Git state keeps a proposal separate from the checkout and index. Local
dependencies and the installed compiler affect resolution even for an immutable Git tree. Snapshot configuration alone cannot authorise
execution of a content mapper.

The analyser maps textual modifications to affected software entities.

Rather than relying exclusively on changed line numbers, Metalmark compares declaration structures, signatures and normalised syntax
representations.

Both baseline and modified dependency graphs should be considered. Analysing only the modified graph could overlook relationships removed by
the change itself.

## 7. Counterfactual Refactoring

### 7.1 Conceptual foundation

Counterfactual reasoning investigates what would occur if a particular condition was altered.

Applied to software engineering, counterfactual refactoring asks:

**What structural and compile-time consequences would arise if a particular software modification was introduced?**

Metalmark proposes a virtual experimentation environment through which developers investigate this question without changing the original
codebase.

### 7.2 Virtual software snapshots

Let G₀ represent the dependency graph of the original software snapshot.

A hypothetical transformation T is applied to a virtual representation of its source-code.

The transformed snapshot is analysed to produce a new dependency graph, G₁.

Metalmark then compares the two graphs and their associated compiler diagnostics.

An experiment can additionally return G₁ in the same form as an ordinary graph report, including unchanged declarations, inferred types,
signatures, source evidence and optional unresolved sites. The compact delta identifies edges by source, relationship kind and destination.
Changing a type-only import to a side-effect import can preserve all three. Comparing the complete graphs reveals this change even if
neither the delta nor a declaration-level Git comparison flags it.

The resulting analysis may identify:

- Introduced dependencies.
- Removed dependencies.
- Modified software entities.
- Newly introduced compiler errors.
- Resolved compiler errors.
- Newly introduced circular dependencies.
- Changes in architectural exposure.
- Potentially affected tests.

The original working tree remains unchanged.

### 7.3 Virtual filesystem overlay

Metalmark implements hypothetical modifications through an isolated filesystem overlay.

Files modified by a simulation are represented in memory, while unchanged files remain accessible through a read-only view of the original
project.

A customised TypeScript compiler host or language-service host supplies the appropriate file contents to the compiler [1][2].

This approach enables virtual transformations without physically duplicating the entire repository.

The initial simulation engine does not require execution of application code.

### 7.4 Supported transformations

Potential transformations include:

| Transformation       | Analytical objective                       |
| -------------------- | ------------------------------------------ |
| Delete a function    | Identify broken references                 |
| Change a return type | Identify incompatible consumers            |
| Modify parameters    | Identify incompatible invocations          |
| Rename a symbol      | Identify reference and export consequences |
| Move a declaration   | Investigate module-resolution effects      |
| Remove an import     | Investigate unresolved dependencies        |
| Modify an interface  | Identify incompatible implementations      |

Transformations should distinguish between an isolated breaking modification and a coordinated refactoring operation.

For example, renaming only a declaration is different from renaming both the declaration and all resolved references.

### 7.5 Illustrative scenario

Consider an authentication service exposing the following function:

`getUser(id: string): User`

A developer proposes modifying its return type to:

`getUser(id: string): User | null`

Assuming strict null checking is enabled, Metalmark applies the transformation virtually and constructs a new compiler program.

The resulting illustrative report might contain:

| Finding                      | Result |
| ---------------------------- | -----: |
| Direct dependents            |      4 |
| Transitive dependents        |     17 |
| Newly introduced type errors |      3 |
| Potentially relevant tests   |      6 |
| Original files modified      |      0 |

The developer can investigate consumers that incorrectly assume the function always returns a valid user.

This enables preliminary evaluation before implementing the modification in the working tree.

The numerical results above are illustrative, not measured experimental findings.

## 8. Architectural Fragility Analysis

Metalmark's dependency representation provides a foundation for investigating structural characteristics associated with maintenance
difficulty.

### 8.1 Dependency concentration

A symbol with numerous dependents represents a concentration of structural exposure.

Modifying such a symbol may require investigation across multiple application components.

Metalmark measures this exposure through direct and transitive dependency counts.

### 8.2 Circular dependencies

Circular dependencies introduce mutually dependent structures in which software entities cannot be cleanly separated through conventional
dependency ordering.

Metalmark can identify strongly connected components using established graph algorithms, such as Tarjan's algorithm.

Cycles should be classified according to their relationship types. Recursive function calls, for example, do not necessarily represent
architectural defects.

### 8.3 Historical instability

Git history provides an additional analytical dimension.

Metalmark may investigate:

- Frequently modified symbols.
- Modules repeatedly changed together.
- Highly connected components undergoing frequent modifications.
- Historically unstable architectural boundaries.

Combining structural exposure with historical change frequency could help developers identify maintenance hotspots.

However, frequent modification alone does not establish poor software quality.

### 8.4 Structural Exposure Index

Metalmark proposes a normalised Structural Exposure Index combining multiple measurable properties.

An initial heuristic could assign the following weights:

| Metric                         | Proposed weight |
| ------------------------------ | --------------: |
| Direct dependents              |             25% |
| Transitive dependents          |             25% |
| Graph centrality               |             20% |
| Historical change frequency    |             15% |
| Lack of observed test coverage |             15% |

The weights are provisional and require empirical calibration.

Missing measurements, particularly test coverage, should be reported as unavailable rather than automatically interpreted as negative
evidence.

The index represents relative structural exposure within a defined analytical context. It must not be interpreted as the statistical
probability of introducing a regression.

## 9. Regression Test Prioritisation

Large software projects may contain extensive automated test suites.

Executing every test following every modification may be computationally expensive.

Metalmark proposes identifying tests associated with the structural impact set of a modification.

Initially, this may rely on statically resolved dependencies between test files and application code.

Future implementations may combine structural analysis with runtime coverage information.

This enables Metalmark to recommend:

- Tests directly associated with modified symbols.
- Tests associated with transitive dependents.
- Tests exercising affected application entry points.
- Additional tests addressing identified architectural exposure.

Related research has investigated change impact analysis as a mechanism for regression testing and software maintenance [3][4].

Metalmark's initial implementation should treat its recommendations as test prioritisation rather than guaranteed safe test exclusion.

A complete test suite remains necessary where required by project policy.

## 10. System Architecture

Metalmark is organised into independently maintainable subsystems.

### 10.1 Repository ingestion layer

Responsible for discovering source files, loading compiler configuration, accessing Git snapshots and identifying analysis boundaries.

### 10.2 Language analysis layer

Responsible for parsing source-code, resolving symbols, identifying declarations, extracting relationships and obtaining compiler
diagnostics.

### 10.3 Graph engine

Responsible for graph construction, indexing, traversal, strongly connected component detection, centrality measurement and graph
comparison.

The graph engine should remain independent of language-specific parsing implementations.

### 10.4 Change analysis engine

Responsible for translating source-code modifications into graph operations and generating structural impact reports.

### 10.5 Counterfactual simulation engine

Responsible for maintaining virtual snapshots, applying hypothetical transformations, invoking semantic analysis and comparing resulting
diagnostics.

### 10.6 Presentation and integration layer

Responsible for presenting analytical results through:

- A command-line interface.
- A local interactive web dashboard.
- Machine-readable JSON reports.
- Continuous integration workflows.
- Potential IDE and AI-agent integrations.

The analysis engine should be independently usable without the graphical interface.

## 11. Proposed Technology Stack

Metalmark initially targets the TypeScript ecosystem.

| Subsystem                    | Technology                       |
| ---------------------------- | -------------------------------- |
| Semantic analysis            | TypeScript Compiler API          |
| Analysis engine              | TypeScript                       |
| Execution environment        | Node.js                          |
| Version-control integration  | Git                              |
| Graph algorithms             | Custom TypeScript implementation |
| Graph visualisation          | React Flow                       |
| Dashboard                    | Next.js                          |
| Command-line interface       | Native Node.js APIs              |
| Initial persistence          | Local JSON                       |
| Optional indexed persistence | SQLite                           |
| Testing                      | Vitest                           |

TypeScript is selected for the initial analysis engine because it provides direct integration with the compiler's semantic interfaces.

Introducing a separate systems programming language at this stage would increase architectural complexity without necessarily improving the
quality of semantic analysis.

Performance-critical graph operations could subsequently be implemented in Go if profiling establishes a meaningful requirement.

## 12. Performance and Scalability

A complete analysis of a repository after every modification would introduce unnecessary computational overhead.

Metalmark proposes several optimisation mechanisms.

### 12.1 Incremental analysis

Previously parsed source files and compiler state should be reused where possible.

The TypeScript compiler and language-service infrastructure provides mechanisms supporting incremental analysis [1][2].

Changes should invalidate the relevant source files and semantic relationships rather than indiscriminately rebuilding the entire graph.

Changes to exported types, compiler configuration or module resolution may nevertheless require broader invalidation.

### 12.2 Graph indexing

The graph engine maintains indexes supporting:

- Forward dependency retrieval.
- Reverse dependency retrieval.
- Symbol lookup.
- File-to-symbol mapping.
- Relationship-type filtering.

These indexes reduce the cost of interactive impact queries.

### 12.3 Snapshot caching

Analysis results may be cached using identifiers derived from source content, compiler configuration, dependency resolution and analyser
versions.

A Git commit identifier alone is insufficient when uncommitted changes or different installed dependencies are present.

### 12.4 Hierarchical visualisation

Large software graphs can become visually incomprehensible when displayed in their entirety.

Metalmark should support hierarchical representations at multiple levels:

- Repository.
- Package.
- Module.
- File.
- Symbol.

Developers should be able to expand specific dependency paths without loading every software entity into the graphical interface
simultaneously.

## 13. Security and Privacy

Software repositories may contain proprietary algorithms, credentials, configuration details and commercially sensitive information.

Metalmark therefore adopts a local-first security model.

The core application should:

- Perform analysis locally.
- Avoid transmitting source-code by default.
- Avoid executing analysed application code.
- Restrict filesystem access to explicitly configured analysis boundaries and required dependencies.
- Exclude sensitive file contents from diagnostic reports where possible.
- Require explicit authorisation before enabling external integrations.

Repository-provided plugins, build scripts and executable configuration files should not be automatically executed during analysis.

Machine-readable reports should also be treated as potentially sensitive because dependency relationships can reveal internal architectural
information even without including complete source-code.

## 14. Limitations

Metalmark is a structural reasoning system, not a complete software verification system.

### 14.1 Dynamic behaviour

JavaScript and TypeScript permit constructs whose runtime behaviour cannot always be resolved statically.

Examples include:

- Runtime-generated functions.
- Dynamic property access.
- Reflection.
- Event-driven communication.
- Dependency injection.
- Runtime module loading.
- Higher-order function composition.
- External service interactions.

Improving the precision and coverage of static analysis for dynamic JavaScript remains an active research problem [5].

### 14.2 Semantic correctness

A modification may preserve all types and dependency relationships while fundamentally altering application behaviour.

For example, changing a financial calculation from multiplication to division may introduce a severe business-logic defect without producing
any compiler errors.

Metalmark may identify consumers of the calculation, but it cannot generally determine whether the new calculation is correct.

### 14.3 Distributed systems

A repository-local analysis may not identify consumers residing in external services, separately maintained repositories or independently
deployed applications.

Cross-system analysis requires additional interface descriptions, repository access, runtime traces or explicit dependency declarations.

### 14.4 False positives and false negatives

Structural reachability may overestimate behavioural impact.

Conversely, unresolved dynamic relationships may cause relevant dependencies to be missed.

Metalmark should communicate these limitations through evidence classifications, unresolved relationship reports and explicit analysis
boundaries.

Optional unresolved records locate computed imports, unresolved literal module references and invocations without a local target or
supported execution scope. A callback can have several possible implementations. An external call can be valid without a local declaration.
Neither warrants a speculative edge. Compiler diagnostics and framework coverage warnings remain separate evidence. An empty list covers
only the sites the analyser recognised.

No report should imply that an empty impact set guarantees a safe modification.

## 15. Comparison with Existing Approaches

Software change impact analysis is an established research discipline rather than a newly introduced concept [3].

Existing developer tools address several adjacent problems.

| Approach               | Primary capability                                                                                       |
| ---------------------- | -------------------------------------------------------------------------------------------------------- |
| Dependency Cruiser     | Dependency analysis and architectural rules                                                              |
| Nx                     | Project graphs and affected-project workflows                                                            |
| IDE reference analysis | Navigation and symbol-aware refactoring                                                                  |
| TypeScript compiler    | Type checking and compile-time diagnostics                                                               |
| Coverage tools         | Observation of executed application code                                                                 |
| Metalmark              | Proposed integration of symbol-level impact analysis, graph comparison, and hypothetical transformations |

Metalmark does not claim that its constituent techniques are individually novel.

Its proposed differentiation lies in integrating them into a unified, interactive workflow centred on prospective software change
assessment.

The objective is to transform dependency analysis from a primarily descriptive activity into an experimental engineering practice.

## 16. Empirical Evaluation

Metalmark's effectiveness must be evaluated experimentally.

A proposed evaluation framework consists of four dimensions.

### 16.1 Analytical accuracy

Compare extracted dependency graphs against manually annotated test repositories.

Measurements should include:

- Precision of detected relationships.
- Recall of expected relationships.
- Frequency of unresolved dependencies.
- Symbol identity matching accuracy.

### 16.2 Impact assessment quality

Introduce controlled modifications into representative TypeScript projects and compare predicted impact sets against observable
consequences.

Evidence may include compiler errors, test failures, manually verified relationships and runtime coverage.

These sources provide complementary measurements rather than a single complete ground truth for behavioural impact.

### 16.3 Computational performance

Measure:

- Initial repository analysis time.
- Incremental analysis time.
- Impact query latency.
- Memory consumption.
- Counterfactual simulation latency.
- Scalability across repository sizes.

### 16.4 Developer productivity

Conduct controlled experiments comparing conventional development workflows with Metalmark-assisted workflows.

Potential measurements include review duration, identification of affected components, unnecessary investigation and regression discovery.

Comparisons should include file-level dependency analysis, compiler diagnostics alone and conventional IDE reference navigation.

No performance or productivity improvement should be claimed before experimental validation.

## 17. Implementation Roadmap

### Phase I — Structural Foundation

- TypeScript project ingestion.
- Semantic symbol extraction.
- Typed dependency graph construction.
- Structured reporting of unresolved and incompletely analysed dependency relationships.
- Reverse dependency traversal.
- Command-line interface.
- Machine-readable impact reports.

**Objective:** Establish a reliable symbol-level analysis engine.

### Phase II — Counterfactual Refactoring

- Virtual filesystem overlay.
- Hypothetical source transformations.
- Baseline and modified compiler diagnostics.
- Dependency graph comparison.
- Complete dependency graph reporting for hypothetical source transformations.
- Isolated refactoring experiments.

**Objective:** Enable non-destructive software change experimentation.

### Phase III — Interactive Analysis

- Local web dashboard.
- Interactive graph visualisation.
- Dependency path inspection.
- Git diff integration.
- Dependency graph generation for historical Git revisions, staged changes, working trees and proposed patches.
- Direct and transitive impact reporting.
- Circular dependency detection.

**Objective:** Convert structural analysis into a practical developer workflow.

### Phase IV — Advanced Intelligence

- Historical instability analysis.
- Structural Exposure Index.
- Test prioritisation.
- Incremental graph updates.
- CI/CD integration.
- Framework-specific analysers.

**Objective:** Establish Metalmark as a broader architectural analysis platform.

### Phase V — Language Extensibility

- Language-independent graph specification.
- Analyser extension interfaces.
- Additional programming language support.
- Cross-repository analysis.
- API contract integration.

**Objective:** Extend Metalmark beyond the TypeScript ecosystem.

## 18. Future Directions

Metalmark may eventually evolve into an infrastructure layer for software engineering agents.

Rather than relying exclusively on an agent's interpretation of a codebase, an automated development system could query Metalmark before
applying modifications.

For example, an agent could request:

- The direct and transitive dependents of a function.
- The architectural consequences of removing a module.
- Compiler diagnostics produced by a hypothetical patch.
- Tests associated with a proposed change.
- Evidence explaining a particular dependency relationship.

Metalmark would provide structured, reproducible information that complements probabilistic reasoning.

This establishes a potential separation between two distinct computational responsibilities:

**Generative systems propose software changes. Deterministic analytical systems investigate their structurally observable consequences.**

Metalmark could therefore function as an independent analytical component within both human-driven and AI-driven software development
environments.

## 19. Conclusion

Software is not merely a collection of instructions distributed across files. It is also a network of relationships whose structure
determines how modifications may propagate.

Understanding this structure is fundamental to maintaining increasingly complex software systems.

Metalmark proposes a framework through which developers can investigate these relationships at the symbol level, assess structural exposure,
compare software snapshots and experiment with hypothetical modifications.

Its purpose is not to eliminate uncertainty or guarantee software correctness.

Rather, it seeks to make otherwise hidden dependencies visible, provide evidence about the possible consequences of modifications and enable
more informed engineering decisions.

By combining static semantic analysis, graph theory, version-control integration and counterfactual reasoning, Metalmark establishes a
proposed foundation for a more experimental approach to software maintenance.

The long-term vision is a development environment in which engineers do not merely modify software and subsequently investigate its
consequences. Instead, they investigate its possible consequences as part of the modification process itself.

---

## References

[1] Microsoft. _Using the TypeScript Compiler API._  
https://github.com/microsoft/TypeScript/wiki/Using-the-Compiler-API

[2] Microsoft. _Using the Language Service API._  
https://github.com/microsoft/TypeScript/wiki/Using-the-Language-Service-API

[3] _A Survey of Code-Based Change Impact Analysis Techniques._ Software Testing, Verification and Reliability.  
https://doi.org/10.1002/stvr.1475

[4] _Regression Test Reduction for Object-Oriented Software: A Control Call Graph Based Technique and Associated Tool._  
https://doi.org/10.1155/2013/420394

[5] _Pushing the Boundaries of JavaScript Static Analysis._ University of California.  
https://escholarship.org/uc/item/73c2j2mk

[6] Dependency Cruiser. _Dependency Validation and Visualization._  
https://github.com/sverweij/dependency-cruiser

[7] Nx. _Explore Your Workspace._  
https://nx.dev/docs/features/explore-graph
