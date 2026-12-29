# Metalmark

[![npm version](https://img.shields.io/npm/v/metalmark)](https://www.npmjs.com/package/metalmark)
[![npm downloads](https://img.shields.io/npm/dm/metalmark)](https://www.npmjs.com/package/metalmark)
[![License](https://img.shields.io/github/license/NickChach/metalmark)](LICENSE)

Metalmark helps developers and [AI coding agents](#using-metalmark-with-ai-coding-agents) find what depends on a TypeScript symbol and
predict what a change could break. It uses the TypeScript compiler API to build a symbol-level dependency graph. Its counterfactual
refactoring experiments let you try changes in a virtual filesystem and compare compiler diagnostics before editing any files.

The CLI runs locally and returns structured JSON reports. The optional visualiser lets you explore the same analysis interactively. See the
[technical whitepaper](whitepaper.md) for the architecture and roadmap.

## Table of contents

- [Features](#features)
- [Public preview](#public-preview)
- [Requirements](#requirements)
- [Installation](#installation)
- [Quick start](#quick-start)
- [Using Metalmark with AI coding agents](#using-metalmark-with-ai-coding-agents)
    - [Example workflow](#example-workflow)
    - [Example from Metalmark itself](#example-from-metalmark-itself)
- [Framework and file format support](#framework-and-file-format-support)
    - [TypeScript and JavaScript](#typescript-and-javascript)
    - [React and JSX](#react-and-jsx)
    - [Vue](#vue)
    - [MDX dependencies](#mdx-dependencies)
    - [Electron](#electron)
- [CLI reference](#cli-reference)
    - [Inspect a TypeScript project](#inspect-a-typescript-project)
    - [Use a TypeScript content mapper](#use-a-typescript-content-mapper)
    - [List symbols](#list-symbols)
    - [Resolve calls](#resolve-calls)
    - [Build the dependency graph](#build-the-dependency-graph)
    - [Find affected symbols or files](#find-affected-symbols-or-files)
    - [Prioritise tests](#prioritise-tests)
    - [Compare Git snapshots](#compare-git-snapshots)
    - [Detect circular dependencies](#detect-circular-dependencies)
    - [Open the local dashboard](#open-the-local-dashboard)
    - [Try a source transformation](#try-a-source-transformation)
- [Troubleshooting](#troubleshooting)
- [Development](#development)
    - [Build from source](#build-from-source)
    - [Development checks](#development-checks)
- [Licences](#licences)

## Features

- [Discover symbols](#list-symbols) and [trace dependencies](#build-the-dependency-graph) across files.
- [Find affected callers and components](#find-affected-symbols-or-files) and follow each path to its source.
- [Try a refactor in memory](#try-a-source-transformation) to see which compiler errors and dependencies change.
- [Compare Git snapshots](#compare-git-snapshots) or review a proposed patch.
- [Prioritise tests](#prioritise-tests) for a symbol or a set of changes.
- [Detect circular dependencies](#detect-circular-dependencies).
- [Explore the dependency graph](#open-the-local-dashboard) in a local dashboard.
- Trace dependencies in [Vue templates](#vue) and [MDX documents](#mdx-dependencies).
- [Use Metalmark with an AI coding agent](#using-metalmark-with-ai-coding-agents) through the CLI or the Metalmark skill.

## Public preview

The current preview is available on **Linux only**.

CLI options and JSON reports may change between preview releases. Static analysis can miss dependencies that depend on runtime values. If a
result looks wrong, [open an issue](https://github.com/NickChach/metalmark/issues) with the command you ran, a minimal example and the
result you expected.

## Requirements

- Use **Node.js 26.x** starting with 26.15.1 (`>=26.15.1 <27`).
- Keep npm optional dependencies enabled. Metalmark uses TypeScript `7.1.2`, which loads a native compiler for your platform.
- Git comparisons require Git and a repository with at least one commit. You can explore a project without Git.

## Installation

To try the preview without adding it to a project, use npx.

```sh
npx metalmark@preview -help
```

To share Metalmark with your team, install it as a development dependency in the project root.

```sh
npm install --save-dev metalmark@preview
npx metalmark -help
```

To use the same executable across projects, install it globally.

```sh
npm install --global metalmark@preview
metalmark -help
```

The [quick start](#quick-start) uses `npx metalmark@preview`. For the other examples, use `npx metalmark` with a local installation or
`metalmark` with a global installation.

## Quick start

Try the bundled demo from any directory.

```sh
npx metalmark@preview -visualiser -sample
```

Open the local URL printed in your terminal. Press Ctrl+C to stop the dashboard.

To explore your own project, run this from the directory containing `tsconfig.json`.

```sh
npx metalmark@preview -visualiser
```

To see which files TypeScript loaded, print the project report as JSON.

```sh
npx metalmark@preview -inspect
```

## Using Metalmark with AI coding agents

As AI coding agents run longer and ask less, they need deterministic checks inside the loop. Metalmark tells an agent what a change could
break before it makes the change.

If your agent supports skills, install the [Metalmark skill](https://github.com/NickChach/nc-stack/tree/main/skills/metalmark) from
nc-stack. It guides the agent through tracing dependencies, identifying affected tests and simulating refactors in memory. See the
[setup instructions and example prompt](https://github.com/NickChach/nc-stack#metalmark-setup).

An agent with terminal access can query Metalmark directly. It needs no dedicated integration, MCP server or API key. For example, before
changing a function's return type, the agent can find its callers and check which ones would need to handle the new type.

| Question                                             | CLI options                                                                    |
| ---------------------------------------------------- | ------------------------------------------------------------------------------ |
| Which symbols does this project contain?             | [`-symbols`](#list-symbols)                                                    |
| Where does one function call another?                | [`-calls`](#resolve-calls)                                                     |
| What depends on this symbol, directly or indirectly? | [`-impact -symbol <id>`](#find-affected-symbols-or-files)                      |
| Which test files call it directly?                   | [`-impact -symbol <id> -edge-kind TESTS`](#find-affected-symbols-or-files)     |
| Which tests should I run first for my edits?         | [`-tests -base HEAD -head WORKTREE`](#prioritise-tests)                        |
| Would a new return type introduce compiler errors?   | [`-experiment -symbol <id> -return-type <type>`](#try-a-source-transformation) |
| Which declarations changed and who depends on them?  | [`-diff -base HEAD -head WORKTREE`](#compare-git-snapshots)                    |
| Which dependencies form cycles?                      | [`-cycles`](#detect-circular-dependencies)                                     |

### Example workflow

1. **Investigate.** Find the symbol ID in `-symbols`. Follow the paths in `-impact` to the relevant files and lines.
2. **Simulate.** Run `-experiment` and inspect `introducedDiagnostics`, `resolvedDiagnostics` and `graphDelta`. A successful exit means the
   experiment produced a report. The proposed edit can still introduce errors.
3. **Implement.** Read the affected code, then edit the declaration and any callers that need to change.
4. **Review.** Compare `HEAD` with `WORKTREE` using `-diff`. Check for unexpected changes and affected dependents.
5. **Validate.** Use `-tests` with a config that includes the tests. Review the paths and warnings, then run the project's typecheck and
   tests. Static analysis can miss dependencies resolved at runtime.

### Example from Metalmark itself

What would happen if `relativeSourcePath` could return `undefined`? Run these commands from the Metalmark repository root.

```sh
symbol='function:src/graph/source-identity.ts#relativeSourcePath'
npx metalmark@preview -impact -symbol "$symbol" -edge-kind CALLS -max-depth 1
npx metalmark@preview -experiment -symbol "$symbol" -return-type 'string | undefined'
```

At [commit `1dec9af`](https://github.com/NickChach/metalmark/tree/1dec9af2edbf186e1f7baa6f1fbbe8227cd91482), the first command found seven
direct callers. The second reported 17 new TypeScript diagnostics without changing any files. One diagnostic pointed to
[`paths.add(node.file)`](https://github.com/NickChach/metalmark/blob/1dec9af2edbf186e1f7baa6f1fbbe8227cd91482/src/analysis/git/git-diff.ts#L113)
in the Git diff code. The set accepts only strings, so the agent needs to check how a missing path should be handled there.

## Framework and file format support

### TypeScript and JavaScript

Metalmark analyses the files TypeScript loads for your selected `tsconfig.json`. Enable `allowJs` to include JavaScript files.
[Inspect the project](#inspect-a-typescript-project) to check which files the compiler loaded. Some
[source transformations](#try-a-source-transformation) can update JavaScript consumers of a TypeScript declaration in memory.

### React and JSX

In TSX and JSX, Metalmark links component tags to local declarations through `RENDERS` edges. For example, a component that renders
`<Cart />` depends on the local `Cart` declaration. Intrinsic elements such as `<div>` are skipped. The
[dependency graph](#build-the-dependency-graph) describes which imports and component declarations Metalmark can resolve.

### Vue

Vue analysis requires a [TypeScript content mapper](#use-a-typescript-content-mapper). **Only use `-run-external-code` if you trust the
project and its installed mappers.** TypeScript can run external programs with your user permissions.

Add `@vue/content-mapper` to the `devDependencies` of the Vue project you're analysing. Metalmark never installs a mapper.
Run this command from the root of that Vue project.

```sh
npm install --save-dev @vue/content-mapper
```

Register the mapper at the top level of the project's tsconfig and make sure the project includes the Vue sources.
This example targets Vue 3.5.

```json
{
	"contentMappers": [{ "package": "@vue/content-mapper", "extensions": [".vue"], "options": { "target": 3.5 } }],
	"include": ["src/**/*"]
}
```

```sh
metalmark -inspect -project ./tsconfig.app.json -run-external-code
metalmark -graph -project ./tsconfig.app.json -run-external-code
```

Check `contentMappers` in the inspection report for `status: "active"` and confirm that `mappedFiles` includes the components you expect.

For Vue 3 TypeScript components, opting in also lets Metalmark load the registered `@vue/content-mapper` package's parser in the analysis
process. Metalmark uses the original template to distinguish a handler reference such as `@click="save"` from a call such as
`@click="save()"`. TypeScript resolves the targets. The component file owns template relationships, including `RENDERS` edges to local Vue
files, reads of setup bindings and writes through supported `v-model` bindings. Typed `defineProps` declarations can connect imported types
to template consumers in impact reports.

An active mapper confirms that TypeScript loaded the source. Dependency coverage can still be incomplete. When Metalmark cannot resolve a
dynamic `:is` expression on `<component>` or `<Component>`, `VUE_DYNAMIC_COMPONENT` points to the expression or shorthand binding in the
template. The graph, impact and test reports retain the statically resolved dependencies. Unsupported script languages and template
preprocessors also produce warnings. For external templates, `VUE_UNSUPPORTED_TEMPLATE` points to the `src` attribute. Metalmark does not
analyse the external template's contents. Direct edits to mapped files are unsupported. Experiments on native files refuse to compare
results if mapper execution is disabled or fails for a required source.

### MDX dependencies

`graph` and `impact` discover `.mdx` documents below the selected tsconfig directory, including standalone documents. Discovery skips hidden
paths, dependency and compiler output directories, and symlinks. TypeScript's `include` and `exclude` patterns govern the TypeScript
program.

Metalmark parses MDX and analyzes its module declarations, JSX, and embedded expressions. It records resolvable imports, renders, calls, and
value dependencies with locations in the original document. Markdown prose and fenced examples are ignored. If a runtime import resolves to
a per-file declaration such as `guide.d.mdx.ts`, Metalmark also links it to the discovered document with `resolution: "mdx-declaration"`.
Invalid documents retain their file node and produce an `MDX_PARSE_ERROR` diagnostic. Compiler diagnostics come from the original TypeScript
project. The graph also reports diagnostics on mapped sources reached only through MDX imports.

The MDX analysis uses static bindings and does not execute content or load repository plugins. Framework-provided components, layouts, and
routing conventions are outside its scope. The `inspect`, `symbols`, and `calls` commands describe the TypeScript program. Experiments
include MDX dependencies in graph comparisons. If a transformation removes a tracked dependency originating in MDX, the report includes its
original locations in `affectedMdxReferences`. Experiments also compare TypeScript semantic diagnostics on the projected MDX code and report
them at their original document locations, even when the dependency edges stay the same. Coordinated transformations leave MDX sources
unchanged.

### Electron

Metalmark traces inter-process communication (IPC) through literal channel names. For example, it connects an `ipcRenderer.invoke` call to a
matching `ipcMain.handle` registration. It also tracks reads of bindings exposed through `contextBridge.exposeInMainWorld`. See
[Build the dependency graph](#build-the-dependency-graph) for supported endpoints and bridge access.

## CLI reference

The examples below use `metalmark` for the installed executable. With npx, replace it with `npx metalmark@preview`.

Commands use `./tsconfig.json` in the directory where you run Metalmark. Use `-project` for another config, for example
`metalmark -inspect -project ./desktop/tsconfig.json`. All commands and options accept a single dash. Bare commands and double-dash options
such as `metalmark inspect --project ./tsconfig.json` still work. Use `metalmark -impact -help` for command help.

### Inspect a TypeScript project

```sh
metalmark -inspect
```

The command emits JSON with the configuration files TypeScript used, the root files selected by the configuration, and the local source
files loaded into the compiler program. Paths in those lists are relative to the selected config's directory. The source file list excludes
TypeScript's standard libraries and external dependency files. The report lists direct project references. Pass a referenced project's
config to `inspect` to inspect it individually. Project commands report a TypeScript error when a source file listed in the configuration is
missing.

Project reports include a `diagnostics` array when TypeScript, a content mapper or Metalmark reports errors or warnings. Each diagnostic has
a `code`, `severity`, and `message`, with a config-relative `file` and one-based `line` and `column` when available. Diagnostics cover the
configured compiler program, including loaded declarations when the compiler checks them under settings such as `skipLibCheck`. The CLI can
return a partial report with exit status 0, so automated consumers should check `diagnostics` on every report. A solution-only config
reports a `SOLUTION_CONFIG` warning with its direct references. Pass one of those projects' configs to analyze its sources. If an impact
target is unknown and diagnostics are available, the CLI returns them in JSON alongside an `UNKNOWN_SYMBOL_ID` error and exits with
status 1.

### Use a TypeScript content mapper

Metalmark leaves external code execution disabled by default. A mapped file may still appear in `sourceFiles` when its contents have not
been analyzed. Check `diagnostics` for incomplete coverage. Use `-run-external-code` on any project command **only if you trust the project
and its installed mappers**. The flag permits TypeScript to launch external programs with your user permissions. Metalmark's in-memory edits
and Git snapshots do not sandbox a mapper or restrict its own access to the filesystem. The dashboard takes this permission at startup.
Browser requests cannot enable it.

See [Vue](#vue) for a mapper configuration example and the commands to inspect mapped components.

For registered mappers, `-inspect` includes a `contentMappers` array with the package, version when available, status (`active`, `disabled`
or `failed`), `mappedSourceCount`, `mappedFiles` and `incompleteFiles`. The lists use original paths relative to the selected config. A type
error in a successfully transformed file still counts as a mapped source. A missing or invalid mapper can stop the command with a
configuration error. Inspection keeps the configured package name for aliases. If multiple registrations share the same mapper name and
version and TypeScript cannot distinguish them, inspection reports an ambiguity error.

Compiler and mapper diagnostics keep their source prefixes. For example, `TS2345` can identify a bad argument in a Vue template, while
`vue1` identifies an unknown mapper option in the configuration. If a mapper fails to start, inspection lists its affected files in
`incompleteFiles`. A failed transform leaves other successful transforms in `mappedFiles`. Metalmark warns with `MISSING_SOURCE_MAPPING`
when a copied statement contains unmapped code, even if other statements in the file are mapped. It checks the original ranges covered by
both primary and supplemental compiler files. Entirely generated output can legitimately have no mappings.

Reports use the original document's path and one-based UTF-16 locations. Metalmark combines supplemental compiler files with their original
document, merges repeated evidence and omits generated helpers and imports. Calls require evidence of an authored invocation. A copied
callee alone does not establish a call. A whole-token reference must resolve to an unambiguous target. Metalmark omits evidence when the
mapper disables the relevant feature or the source range cannot be established precisely. It also omits inferred types for declarations
whose initializers or bodies contain generated code.

### List symbols

```sh
metalmark -symbols
```

The JSON report lists top-level functions, variables, classes, interfaces, type aliases, and enums from the same local source files as
`inspect`. Anonymous default function and class declarations use the name `default`, with their location pointing to the `default` keyword.
Each enum member has an entry with a qualified name such as `Mode.Fast`. Named methods of top-level classes, interfaces, named object type
aliases, and object literals assigned to top-level variables have their own entries. `Service#run` is an instance method, `Service.run` is
static, and `commands.run` is an object literal method. Method names can be identifiers, private names, or string or numeric literals,
including computed names such as `[-1]`. Property nodes cover named class fields and accessors, constructor parameter properties such as
`constructor(public count: number)`, interface properties, properties of named object type aliases, and properties declared in an object
literal assigned to a top-level variable. A getter and setter for the same key share a property node. Instance and type properties use names
such as `Cart#total`. Static fields and object literal properties use names such as `Cart.total` and `state.total`. Public member keys
beginning with `#` or `"` are quoted in qualified names, such as `Cart#"#total"`. Each variable binding has its own entry, including names
introduced by destructuring. A variable initialized with an arrow function appears as a variable.

Nested function declarations, directly assigned local `const` arrows and function expressions, and named methods and function-valued
properties on local `const` objects also have entries. A nested name includes its enclosing declaration, as in
`function:src/checkout.ts#checkout::calculate`. A stable local `let` initialized with an arrow has a variable ID.
If the function is assigned later, the function expression has its own ID at the assignment. The outermost anonymous scope uses `<file>`.
A function that directly returns an arrow or function expression gives that callable a name such as `makeReader::<return>`.
Its location points to the function name if present or to the start of the expression. A method or function-valued property on
a directly returned object uses a name such as
`makeService::<return>.run`. An immediately invoked function expression uses `<iife>`. A directly default-exported arrow
or function expression uses `<file>::default`. An inline callback that a private helper can identify may have a scoped name
such as `checkout::<callback>` or `load::<default>.handler`. Named callback expressions retain their name.
Separate scopes with the same qualified name receive ordinals in source order
(`#2`, `#3`, etc.). Moving lines alone preserves these IDs. Reordering same-named blocks may change their ordinals.
Scoped IDs support dependency queries. Function transformations still require top-level declarations.

#### Symbol identifiers

Each symbol has a config-relative file path and an ID based on its kind, file, and name. The one-based line and column point to the declared
name. For overloaded functions and methods, the location points to the implementation when available and to the first declaration otherwise.
When separate scopes in a mapped document declare the same kind and name, later scopes receive a numeric suffix. For example, a Vue script
and its setup block can both declare `measure`, with IDs `function:Card.vue#measure` and `function:Card.vue#measure#2`. Overloads in the
same scope share one ID. Within the ID, `%` and `#` in file paths and symbol names are encoded as `%25` and `%23`. Use the reported ID when
running `impact`. IDs follow the source paths selected by the compiler. If it loads both a symlink path and its physical target as separate
source files, each receives its own IDs. Select both sets of affected IDs when tracing a physical-file edit.

#### Inferred types and parameter signatures

The `symbols` and `graph` reports include an `inferredType` string for unannotated variable bindings, class fields, object literal
properties, and functions or methods with inferred returns. TypeScript formats the type in the declaration's scope. For example,
`let amount = 5` reports `"inferredType": "number"`. A function or method reports its callable type, including the return type.

Both reports include `parameterSignatures` for callable declarations in the selected project's source files. This covers functions, arrows,
callbacks, methods, constructors, accessors, and callable type declarations. Each overload and its implementation has its own entry. Entries
identify the source location and include `ownerIds` when an indexed symbol contains the declaration. Each parameter lists its source name or
binding pattern, its compiler-resolved `type`, and whether it uses `?`, a rest parameter, or a default value. The type is `null` when the
compiler cannot resolve it or when printing it would expose names generated by a content mapper.

### Resolve calls

```sh
metalmark -calls
```

The JSON report has one entry per caller and resolved call, construction, or tagged template site. Each entry contains `callerId` and
`calleeId`, the config-relative `file`, and the one-based `line` and `column` where the expression starts. A caller ID identifies an indexed
symbol, an Electron IPC handler or bridge, or an enclosing file such as `file:src/main.tsx`. TypeScript resolves local names, imports,
namespace imports such as `pricing.quote()`, and re-exports to their original declarations. Static member calls on
`await import("./pricing")` or on a `const` initialized with that expression resolve when the member matches an export of the literal
module.

#### Call resolution

Callees include indexed functions, variables, callable properties and methods. Construction and `super()` can resolve to indexed classes.
Calls through an indexed variable retain their dependency on that binding. For unindexed local `const` copies, the resolver follows
immutable aliases and nested object destructuring to the original callable. For a block-local `let`, the compiler's references
can establish a single initializer or direct assignment before use. A known index or destructured position in a
readonly tuple literal can also identify a function. For a computed key with a finite set of literal alternatives, every
possible position must identify the same stable callable. Different functions can supply competing signatures.
The resolver stops at competing writes, uncertain positions and cycles.
The resolver uses the selected signature for function overloads declared across files. A type-only import or re-export cannot
establish a callable value.

For example, if `makeWriter()` returns `{ write }` with one local implementation of `write`, the calls in
`const { write: output } = makeWriter(); output();` can reach both the factory and its nested function. The resolver checks
the actual result expression and looks for writes to the member, including through aliases. If a factory returns its input
directly or stores it in a field, the resolver can use the argument supplied at that particular call site. Distinct return paths
can preserve the same field through object spreads or destructuring. An injected object typed as `typeof writer` or
`ReturnType<typeof makeWriter>` can supply a different implementation of a method or property.
An observed call to a helper that replaces a member can invalidate that member even if the helper is exported.
When a function body is unavailable, the resolver can lose evidence that a supplied object is unchanged. For an array
or library instance it checks which members the parameter type exposes. A call before the object escapes can still
resolve when the evaluation order is clear. A deferred callback or another loop iteration can change that order.
Mutations through arbitrary runtime code can still escape detection.

An awaited local factory can also supply a callable. Metalmark checks whether awaiting the return value can replace it,
as happens with a custom thenable. Methods on the promise or generator itself can have a standard-library destination
even when the eventual result or yielded value is unknown.

A callback invocation inside a private helper can resolve when all references are direct calls and they supply the same
stable value. A helper exposed as an export, passed as a value or called with different callbacks keeps the parameter dynamic.
An omitted argument or one known to be `undefined` can select a default. Reassignment, spread arguments and uncertain
defaults can prevent this inference. Where a guard rules out a non-callable value, the compiler's narrowed type can
support a single remaining function.

The resolver visits bodies and parameter initializers of top-level functions and indexed methods. It attributes calls in constructor bodies
and defaults, static blocks, class member keys, decorators, and superclass expressions to the class. Calls in field initializers and
constructor parameter property defaults belong to the class and the indexed field. This includes the bodies and parameter defaults of
functions assigned directly to indexed class fields. Calls in accessor bodies belong to the indexed property and also to the class for class
accessors. Calls in enum member initializers belong to both the member and the enum.

The resolver also visits top-level variable initializers, including the bodies and parameter defaults of directly assigned arrow and
function expressions. Calls in directly default-exported arrows and function expressions belong to both the file and the scoped
callable. Calls in indexed object-literal methods, accessors, and property initializers belong to both the member and its variable.
This includes the bodies and parameter defaults of functions assigned directly to those properties.

A call in a shared destructuring initializer belongs to each binding. Calls in a binding's computed key or default belong to the bindings it
supplies. The resolver visits computed object method names and nested class superclass expressions evaluated in those scopes.

Calls inside inline arrow functions and function expressions passed directly to calls or constructors belong to the enclosing indexed
symbol. This also covers methods, accessors and function-valued properties in an object literal passed as an argument.
An inline callback supplied as a JSX attribute or child belongs to its enclosing scope. Both branches of a conditional
callback can contribute calls in supported initializers, arguments and returns even when the callback choice stays dynamic.
These edges describe static call sites inside callback bodies. The resolver also visits immediately invoked and directly returned
function expressions and arrows. When a function directly returns an object literal, calls inside its methods, accessors and
function-valued properties belong to the enclosing indexed symbol. These edges can represent calls that happen when a consumer uses
the returned object. Indexed nested and returned callables retain enclosing ownership and also contribute their own call evidence.
A local object's indexed method can own a call independently. Unindexed stored callbacks and nested class bodies can still fall outside
the supported scopes.

#### Method resolution and limitations

Method calls resolve to the declaration identified by TypeScript, including inherited methods, `this`, `super` and mapped types such
as `Pick` when the property retains one indexed declaration. A computed key with a single compiler-established string or numeric literal
can identify a member. Ambiguous members and runtime-selected keys can remain unresolved. An edge to an interface method records a
dependency on its declared contract. Concrete dispatch, overrides and runtime replacement of properties can differ.

#### Unresolved calls

```sh
metalmark -calls -include-unresolved
```

This adds `unresolvedCalls`, one record per invocation without a recorded local edge. The starting `line` and `column` and exclusive
`endLine` and `endColumn` are one-based, with UTF-16 columns. Use the complete range to distinguish calls such as `f()()`.
The `reason` describes analysis coverage. The `destination` describes the available evidence about the callable.

- `no-local-target` means the resolver visited the site without recording a local target.
- `unsupported-scope` means the scope walker skipped the site. Its callee may still be identifiable.

| Destination | Evidence |
|---|---|
| `standard-library` | Compiler default-library binding or method on a supported native receiver, such as an array or regular expression literal. |
| `node-builtin` | A verified Node.js built-in export or method on a value traced to that module. |
| `external-dependency` | A dependency's callable export or member with evidence of the supplying package. |
| `project-local` | A local callable is identifiable but has no recorded edge at this site. |
| `dynamic` | A supplied callback, mutable value, ambiguous receiver or other runtime choice determines the callable. |
| `unknown` | Evidence is insufficient, for example after failed lookup or when only a generated target exists. |

Consider a callback supplied to an exported function in `src/tasks.ts`.

```ts
export function run(cb: () => void) {
  cb();
}
```

The invocation is on line 2. Its signature is on line 1.

```json
{
  "file": "src/tasks.ts",
  "line": 2,
  "column": 3,
  "endLine": 2,
  "endColumn": 7,
  "reason": "no-local-target",
  "destination": "dynamic",
  "evidence": {
    "basis": "parameter",
    "signature": {
      "origin": "project-local",
      "file": "src/tasks.ts",
      "kind": "FunctionType",
      "line": 1,
      "column": 25
    }
  }
}
```

Optional `evidence.basis` records the supporting observation. Values include `value-binding`, `global-binding`, `module-export`, `receiver`, `factory-result`, `parameter`,
`computed-access`, `ambiguous-receiver`, `ambiguous-binding`, `runtime-value` and `unindexed-declaration`. Module evidence can include `module` and `package`,
including for literal awaited imports and TypeScript import-equals declarations.
Local evidence can include a config-relative `declaration` with `file`, `line` and `column`. On a receiver, `module` identifies the module
that supplied the value. For example, a call through `statSync(path).isFile()` can retain the Node.js import. A function
returned by a verified library factory, such as `createRequire(path)`, can carry `factory-result` when invoked.
Where several branches can supply a receiver, each must support the same library attribution. A generic result that could
come from a caller, such as the value retrieved from a map, does not by itself establish the value's origin.
Array rest bindings create fresh arrays, even with caller-supplied elements. For a `for…of` loop over a library call,
Metalmark checks the declared element type and the producer before attributing an element's method to that library.
An injected array, a compatible input the producer could forward, or a collection that may have been modified can leave the call dynamic.

A dynamic call may carry `evidence.signature`, the declaration TypeScript used to check the invocation. When alternatives have
different declarations, `evidence.signatureCandidates` can list their declared signatures, including overloads. Alternatives
can arise from different receiver types, return expressions or callbacks supplied to a private helper. When a global function
combines default-library and external ambient declarations, `ambiguous-binding` preserves both sources. A selected overload
alone cannot tell which runtime supplies the function.
These fields describe contracts. An injected object can satisfy a library interface with its own implementation, so its call stays `dynamic`.
Neither field creates an edge. A missing signature can reflect an unknown key, an unavailable declaration or a generated source
location that cannot be mapped safely.

Each signature has an `origin`, declaration `kind`, optional `name`, and a one-based `line` and `column` in its declaration `file`.
Project files are config-relative. Library files use the compiler library filename or the package-relative declaration path when
available. A `package` on a signature identifies the declarations, which can come from an `@types` package. A `module` can identify
a declared Node.js built-in. Keep these fields separate from the supplying module on the call itself.

A verified `Symbol.iterator` or another well-known symbol adds `evidence.wellKnownSymbol` (for example, `"iterator"`).
The key can be known even when the receiver is injected. A primitive string uses the standard iterator, whereas a supplied
`Iterable<string>` can implement its own. A concrete project method such as `Collection#[Symbol.iterator]` can receive a
normal `CALLS` edge. A write through a conditional alias can affect either receiver. A constructor that returns another
object can bypass its prototype. Both situations prevent confirmation of the original method.

For constructors, `evidence.global` names a verified global binding. Direct, `globalThis`-qualified and stable aliases
of the same global share provider evidence. For example, `new TextDecoder()` can have destination `node-builtin` with
Node declarations and `standard-library` with DOM libraries. A compatible Node fallback can defer to the platform
declaration. Competing value declarations yield `ambiguous-binding`. An ambient contract alone can leave the destination
`unknown`. Global availability creates no module import or package edge.

For an indexed alias such as `const Decoder = TextDecoder`, `new Decoder()` keeps its `CALLS` edge to `Decoder`.
The calls report includes `globalConstructor` on that call and the graph includes it on the edge's evidence entry.
For example, a DOM project can report `{"global":"TextDecoder","basis":"global-binding","destination":"standard-library"}`.
This evidence is available without `-include-unresolved`. The same invocation stays out of the unresolved list.
A detected replacement of the global changes its destination to `dynamic` and its basis to `runtime-value`.

#### Possible local implementations

With `-include-unresolved`, calls and graph reports also contain `callImplementations`. Experiments expose this collection
in the edited graph with `-include-graph -include-unresolved`. It describes traced indirect calls. Ordinary direct calls
remain in the existing call relationships. A call through an indexed variable can have both a confirmed binding dependency
and implementation alternatives. Missing records carry no completeness guarantee.

```ts
function choose(flag: boolean) {
  if (flag) return () => 1;
  return () => 2;
}
export function run(flag: boolean) {
  const fn = choose(flag);
  return fn();
}
```

For `main.ts`, the graph includes the following record. The calls report omits `from`.

```json
{
  "file": "main.ts",
  "from": "function:main.ts#run",
  "line": 7,
  "column": 10,
  "endLine": 7,
  "endColumn": 14,
  "basis": "return-values",
  "resolution": "alternatives",
  "exhaustive": true,
  "candidates": [
    { "id": "function:main.ts#choose::<return>", "file": "main.ts", "line": 2, "column": 20 },
    { "id": "function:main.ts#choose::<return>%232", "file": "main.ts", "line": 3, "column": 10 }
  ]
}
```

The invocation range has an exclusive end. Each candidate identifies a local implementation declaration and its one-based
source location. Repeated references to the same body share an ID. Separate closures created from that body also share it.
The basis records which evidence led to the group, such as `return-values`, `parameter-suppliers`, `conditional` or `value-binding`.

| Resolution | Exhaustive | Meaning |
| --- | --- | --- |
| `resolved` | Yes | One implementation accounts for all supported inputs. |
| `alternatives` | Yes | Every successful invocation selects a member of this set. |
| `partial` | No | Other implementations may exist, even if only one candidate is listed. |
| `unknown` | No | No local implementation was established. |

Exhaustiveness is relative to the selected program and supported static flows. It does not imply execution or prove that
every branch is reachable. A private helper whose references are all accounted for can have a complete set of supplied
callbacks. Exporting it allows callers outside the project. Its known callbacks can still be reported as partial evidence.
Newly indexed inline suppliers use `<supplier>` to preserve existing `<callback>` identities. Omitted arguments and
explicit `undefined` can select defaults. A narrowed type alone cannot prove a default was selected.
A method can supply alternatives when its body and receiver are both traceable.

Optional `limitations` explain uncertainty. `exported-function`, `escaping-reference` and `unknown-caller` describe open
caller sets. `mutable-binding`, `unknown-supplier` and `unsupported-flow` describe gaps in value tracing.
`cyclic-flow` and `analysis-limit` indicate bounded propagation. `unmapped-implementation` indicates a missing public
declaration or original source location. Reflection, external runtime changes and arbitrary mutation are outside the model.

Candidate groups add no edges and do not participate in impact, cycle, test selection or graph delta traversal.
Inspect the candidates separately when reviewing possible dependents. Existing signature fields continue to describe type contracts.

To assess coverage, count sites with a local edge and identified library destinations separately from dynamic sites with signature
evidence. Review `project-local`, `unknown` and unsupported sites alongside diagnostics.

The inventory excludes the `import()` expression itself. The graph handles recognised CommonJS loaders as imports, while the
standalone invocation inventory retains those sites. A single resolved invocation can contribute to multiple caller relationships,
and the graph groups repeated relationships by their endpoints and kind.

### Build the dependency graph

```sh
metalmark -graph
```

The JSON report contains `configPath`, `sourceFiles`, `nodes`, `edges`, and `parameterSignatures`. Every symbol from the `symbols` report
appears as a node, including symbols with no edges.

#### Inspect unresolved relationships

```sh
metalmark -graph -include-unresolved
```

This adds an `unresolved` array in file, line and column order. For example, a computed import inside a function can produce
the following report excerpt.

```json
{
  "unresolved": [
    {
      "kind": "IMPORTS",
      "file": "src/load.ts",
      "line": 2,
      "column": 10,
      "from": "function:src/load.ts#load",
      "reason": "computed-specifier",
      "importKind": "dynamic"
    }
  ]
}
```

Locations are one-based. `from` identifies an enclosing indexed declaration when available. Import records include
`importKind` and the literal `specifier` when known. Literal locations point to the quoted specifier. Computed sites
and calls point to the expression. Unresolved graph calls include exclusive `endLine` and `endColumn` coordinates
so a chain such as `f()()` has two distinct source ranges. Columns count UTF-16 code units.

Inline types such as `import("pkg").T` and `typeof import("./module")` report missing modules with
`importKind: "type-only"`. They retain the existing type relationships without adding file import edges.
In supported Vue templates, `import()` follows the same literal and computed rules as in scripts.

- `computed-specifier` covers nonliteral `import()` and recognised CommonJS loaders. No destination is inferred.
- `unresolved-module` means module lookup supplied no target. `relative-path` retains a relative literal as an
  source reference even when TypeScript cannot resolve it. Ordinary imports retain their `IMPORTS` edge. The path may refer to a bundler asset or a missing file.
- `unknown-package` means an external resolution supplied no usable package identity. Resolved packages and explicit
  Node built-ins with known identities stay in the graph.
- `CALLS` uses the [same reasons, destinations and optional evidence](#unresolved-calls) as `-calls`, including in revision, patch
  and expanded experiment graphs (`-include-graph -include-unresolved`). A recognised loader is handled once as an import. A shadowed function named `require` is an ordinary call.

The option adds analysis and output cost. Read compiler diagnostics and framework warnings alongside these records.
An empty array does not establish that every runtime dependency was discovered.

#### Select a Git snapshot

```sh
metalmark -graph -revision HEAD
metalmark -graph -revision HEAD~1 -project packages/app/tsconfig.json
metalmark -graph -revision main
metalmark -graph -revision INDEX
metalmark -graph -revision WORKTREE -include-unresolved
metalmark -graph -base HEAD -patch ./proposal.patch
```

Without a selector, Metalmark reads the project on disk and requires no Git repository. Use a branch, commit hash or
Git tree expression for history. `INDEX` reads staged contents. `WORKTREE` includes unstaged edits and non-ignored
untracked files. A patch uses an isolated index and object directory with `HEAD` as the default base. Use a Git revision
as its base. The patch and revision selectors are mutually exclusive.

Selected reports add `snapshot` with the repository name and requested `revision` (plus its resolved `tree` for history),
or `base`, `baseTree` and `patch` for a proposal. Index, working files and patch contents can change between runs.
The project path defaults to `tsconfig.json` in the current directory and must exist in the selected snapshot.
Directory symlinks in project paths, source files and inherited configuration inside the repository come from that snapshot. Locally installed dependencies
and the current compiler can affect historical results. Mapper execution requires explicit trust, matching local
registrations and locally installed packages. Check each graph's diagnostics for differences in coverage.

Use two graph reports to compare import forms or files with no declarations. The declaration-based `-diff` can have
an empty change list for an import-only edit.

#### Graph structure

Each edge points from the dependent node (`from`) to the dependency (`to`). References of the same kind between the same pair share one
edge, with all source locations in its `evidence` array. An edge can point from a node to itself. Nodes are sorted by ID, edges by `from`,
`kind`, and `to`, and evidence by file, line, and column.

Static literal keys retain their identity through parentheses and type-only syntax such as `["count" as const]`. This applies to computed
declarations and accesses. An expression such as `[key as "count"]` still uses a runtime key and remains outside this analysis.

See [MDX dependencies](#mdx-dependencies) for document discovery and [Vue](#vue) for template analysis.

#### Relationship kinds

| Kind                    | What the dependent does                                           |
| ----------------------- | ----------------------------------------------------------------- |
| `CALLS`                 | Invokes a function, constructs a class or uses a tagged template. |
| `IMPORTS`               | Imports or re-exports a module.                                   |
| `IPC`                   | Communicates over an Electron channel.                            |
| `REFERENCES`            | Uses a function or method as a value.                             |
| `RENDERS`               | Renders a component in JSX, TSX or a Vue template.                |
| `READS`, `WRITES`       | Reads or changes a binding or property.                           |
| `TYPE_DEPENDS_ON`       | Uses a type explicitly or through inference.                      |
| `EXTENDS`, `IMPLEMENTS` | Extends a base class or interface, or implements an interface.    |
| `TESTS`                 | Invokes or constructs a declaration from a recognised test.       |

Expand a group for the resolution rules and limitations.

<details>
<summary>Calls and imports</summary>

- `CALLS` has the same coverage as the `calls` command.
- `IMPORTS` links files to local files and external packages through static ES imports and re-exports, literal `import()` expressions,
  literal calls to the CommonJS `require()` loader, and TypeScript import-equals declarations such as `import dep = require("./dep")`.
  Parentheses and type-only syntax around a literal preserve its specifier. Import evidence records the specifier and its kind, which can be
  `runtime`, `type-only`, `side-effect`, `dynamic`, or `require`. The classification describes the source syntax. Imports with both value
  and type bindings count as runtime. Package subpaths such as `next/font/google` group under the package node `package:next`. Imports
  through a path mapping to the same installed package share that package's node. TypeScript resolves local aliases to file nodes such as
  `file:app/layout.tsx`. Unresolved literal relative paths such as `./globals.css` are recorded as references with
  `resolution: "relative-path"`, which identifies the path in the source without checking whether it exists. Package nodes cover resolved
  external imports and explicit `node:` specifiers recognized by the Node.js runtime running Metalmark. Built-in nodes keep the full
  specifier, such as `package:node:fs/promises`, and their evidence uses `resolution: "node-builtin"`. Computed module specifiers appear
  only in optional unresolved evidence. A shadowed `require` binding is analysed as an ordinary call.

</details>

<details>
<summary>Electron IPC and context bridges</summary>

- `IPC` links Electron endpoints through literal channel nodes. An `ipcRenderer.invoke` call depends on an `ipc-channel:invoke:<name>` node,
  which links to the matching `ipcMain.handle` or `handleOnce` registration. Each registration has its own `ipc-handler` node. Dependencies
  inside its callback belong to that handler. A callback passed by a static member access links to its indexed method or callable property
  when TypeScript resolves it unambiguously. Registrations through a constant wrapper that forwards the channel also retain the dependencies
  in the shared wrapper. Renderer `send` with main-process `on` or `once` uses `ipc-channel:send:<name>`. Renderer subscriptions to
  `WebContents.send` use `ipc-channel:event:<name>`. Event endpoints in test files use `ipc-channel:test:event:<name>` so simulated
  publications stay separate from production events. Metalmark recognizes test directories, common test filename suffixes, and imports from
  supported test runners. Evidence records the channel literal and endpoint role.
- `contextBridge.exposeInMainWorld` produces an `ipc-bridge:<name>` node with edges to the exposed binding and its indexed object members.
  Tracked dependencies inside an inline object are also attributed to its exposure's bridge. Static reads of the corresponding `window` or
  `globalThis` property depend on that bridge, including reads through destructuring. Write-only accesses are skipped. A read of an
  application-declared `Window` property can retain a bridge node after its exposure is removed or renamed. Channel and bridge nodes can
  have endpoints on only one side when the corresponding code is absent from the analyzed sources.

</details>

<details>
<summary>Function references and component rendering</summary>

- `REFERENCES` links a symbol to a named function in the selected project when it takes the function as a value. This includes initializers,
  parameter and destructuring defaults, `??` and `||` expressions, the right operand of `&&`, assignments, arguments, returns, object
  properties, JSX props, and destructuring statically named exports from a module namespace. A default in a top-level destructuring
  declaration belongs to the bindings it supplies. Imported names resolve to their declarations. At file scope, standalone expressions can
  produce a reference from the file node. References also include indexed methods passed or stored as values, such as
  `items.map(Formatter.pad)`. Direct invocations use `CALLS`.
- `RENDERS` links statically resolved Vue template tags to their local component files. An unused import contributes no render. In TSX and
  JSX, it links component tags to local top-level functions, classes, and variable bindings. JSX files use the project's `allowJs` setting.
  Tags inside nested callbacks and class methods belong to the enclosing top-level symbol. Tags in a destructuring default belong to the
  bindings it supplies. Tags outside indexed declarations belong to the file, including those in top-level control flow and default export
  expressions. Named and default imports, re-exports, and namespace-qualified tags resolve to their declarations. Intrinsic tags, fragments,
  unresolved tags, and components outside the selected project's local files are skipped. Evidence points to the start of each opening or
  self-closing tag name.

</details>

<details>
<summary>Reads and writes</summary>

- `READS` and `WRITES` link a symbol to variable bindings and indexed property declarations it uses. Accesses in indexed class methods,
  field initializers, and parameter property defaults belong to both the member and its class. Accesses in enum member and indexed
  object-literal property initializers belong to both the member and its enclosing enum or variable. Object binding patterns and
  destructuring assignments with `=` record reads for statically named source properties. In `cart.total = 10`, the access reads the `cart`
  binding and writes the `total` property. Compound assignments and increments both read and write their target. Two accesses that
  TypeScript resolves to the same property declaration share one graph node. A property target requires a static key and an unambiguous
  declaration in the selected project. Reading an enum member by a static key records `READS` edges to the member and its enum. An implicit
  numeric enum member has a `READS` edge to the preceding member in its declaration, with evidence at the implicit member's name. Accessing
  a static member through a class name, such as `Pricing.base()`, records a `READS` edge to the class. An `instanceof` check also records a
  `READS` edge to the local class it checks against.

</details>

<details>
<summary>Type dependencies and inheritance</summary>

- `TYPE_DEPENDS_ON` captures explicit type references to local top-level classes, interfaces, type aliases, and enums. A reference such as
  `Mode.Fast` points to both the member and its enum. References in annotations and type arguments, including those in nested callbacks,
  belong to the enclosing top-level symbol. References within an indexed method or property also belong to that member. A destructured
  variable declaration attributes its explicit references to each of its bindings. Explicit type references outside indexed declarations,
  including global augmentations and inline test annotations, belong to the file. This edge kind also captures local types inferred for
  individual variable bindings, properties, and unannotated returns from indexed functions, class methods, and variables initialized with
  inline functions. The analyzer follows union and intersection members, type arguments, properties of anonymous object types, and parameter
  and return types in anonymous call and construct signatures. Evidence for inferred relationships points to the declaration name. Indexed
  access types such as `Options["retries"]` also link to the indexed member when a string or numeric key resolves to one declaration. A call
  to an indexed generic function or method can also depend on a member selected by a type such as `WorkerMethods[M]` in the signature.
  Evidence points to the explicit type argument or to the call argument that selected the key.
- `EXTENDS` records direct named bases of top-level classes and interfaces. `IMPLEMENTS` records direct named types in top-level class
  declarations. Both resolve targets in the selected project's local files. A clause such as `extends Base<Options>` produces an `EXTENDS`
  edge to `Base` and a `TYPE_DEPENDS_ON` edge to `Options`.

TypeScript resolves named imports, namespace imports, and re-exports for these relationships. `TYPE_DEPENDS_ON` also includes type queries
such as `typeof Mode` and inline references such as `import("…").Type` and `typeof import("…").Base`. Type queries also link to local value
declarations, including top-level functions and variables and indexed members. For example, `typeof settings.retries` records dependencies
on both the `settings` binding and the `retries` property.

</details>

<details>
<summary>Test coverage and supported runners</summary>

- `TESTS` links a test file to local functions, callable variables, methods, and classes invoked or constructed in inline `test` or `it`
  callbacks. Metalmark recognizes named and namespace imports from `vitest`, `node:test`, and `@playwright/test`, the default import from
  `node:test`, inline suites (`describe` or `test.describe` in Node and Playwright), and `.only`. Coverage includes tagged templates and
  immediately invoked function expressions and arrows. All three runners support inline callbacks passed to calls or constructors in a test,
  such as `expect(() => run()).toThrow()`. Vitest supports parameterised tests and suites using `.each` and `.for`, including tagged tables,
  and the modifiers `.concurrent`, `.sequential` and `.fails`. One table call site produces one location regardless of row count. Playwright
  also includes local function declarations and function-valued variable initializers inside the test body. Metalmark excludes `.skip`
  registrations and inline `{ skip: true }` options in Vitest and Node, including nonempty string reasons in Node. When the skip setting is
  dynamic or could be overridden by a later spread, the test remains eligible. Global registrations, hooks and named registration callbacks
  are outside this analysis.

</details>

### Find affected symbols or files

```sh
metalmark -impact -symbol 'function:src/graph/source-identity.ts#relativeSourcePath'
```

Use IDs from `symbols` or `graph`. To find files that directly import Next.js, use `-symbol package:next -edge-kind IMPORTS -max-depth 1`.
Repeat `-symbol` to query several targets together. The JSON lists the targets in `targetIds` and each other reachable node once in
`dependents`. A distance of 1 means a direct dependent. Use `-max-depth 1` for direct dependents only, or omit the limit to follow all
reachable dependencies.

Use `-edge-kind TESTS` to find test files that call a selected symbol directly. Combine it with `-edge-kind CALLS` to follow calls through
helpers or application entry points.

Each dependent includes its minimum `distance`, the `targetId` it reaches, and one shortest `path` of graph edges with source evidence,
ordered from the dependent to that target. If a hop has more than one relationship kind, its `parallelEdges` array contains the other edges
between the same two symbols, each with its own evidence. For example, a JSX component binding can have both a `READS` and a `RENDERS` edge
on a single hop. When several paths are equally short, Metalmark picks one using the sorted target IDs and graph edge order.

An empty impact set means the selected traversal found no dependents in the recorded graph. Use `calls -include-unresolved` to see unlinked
invocation sites in the selected TypeScript project. The impact report describes dependencies recorded by the graph.

- Repeat `-edge-kind <kind>` to traverse only the selected relationship kinds. For example, use
  `-edge-kind CALLS -edge-kind TYPE_DEPENDS_ON` to include both kinds. The report lists the selected kinds in `edgeKinds`. Distances, path
  evidence, and parallel edges reflect that selection.
- Use `-per-target` to get a `byTarget` array with one `{ targetId, dependents }` group per selected node. Each group has its own shortest
  paths and distances. Selected nodes can appear along a path and are excluded from the dependent lists.
- Use `-no-paths` to omit `path` from each dependent and report its ID, distance, and target. This keeps the report small for long chains of
  dependents.

These options can be combined with one another and with `-max-depth`.

### Prioritise tests

Use a project that includes both application and test sources. For example, from Metalmark's repository root, run

```sh
metalmark -tests -project test/tsconfig.json -symbol 'function:../src/graph/dependency-traversal.ts#findDependents'
metalmark -tests -project test/tsconfig.json
metalmark -tests -project test/tsconfig.json -base HEAD -head INDEX
```

Repeat `-symbol` to investigate multiple targets without Git. Copy IDs from `-symbols` using the same project config. Without `-symbol`,
Metalmark compares HEAD with the working tree by default. It accepts the same `-base`, `-head` and `-patch` options as
[Git comparisons](#compare-git-snapshots). Choose either symbols or a Git comparison.

The JSON report lists the selected or changed declarations in `targetIds`. Each entry in `tests` has a config-relative `file`, minimum
`distance` and one reason per reachable target in `reasons`. Direct tests come first, followed by tests through helpers or other
dependencies. Equal distances are ordered by file path. Each reason includes a shortest `path` beginning with a recognised `TESTS` edge,
with evidence for every hop. An import or a call in a skipped test alone cannot qualify a file.

In Git mode, `snapshot` identifies where each reason was found. The shorter path wins and ties favour the head. Baseline evidence can
identify a path or test file that has since been deleted. Check `diagnostics.baseline` and `diagnostics.head` for problems in either
snapshot. Symbol queries report diagnostics in a single array.

Metalmark ranks files without executing tests. Review `warnings` if the config excludes tests or the analysis is incomplete. The report is
always `advisory`. Empty results and missing files give no assurance that other tests can safely be skipped.

### Compare Git snapshots

```sh
metalmark -diff -base HEAD -head WORKTREE
metalmark -diff -base HEAD -head INDEX
metalmark -diff -base HEAD^ -head HEAD
metalmark -diff -base main -head candidate
metalmark -diff -base HEAD -patch ./proposal.patch
```

The default comparison is HEAD to the working tree. `INDEX` includes staged changes. `WORKTREE` includes staged, unstaged, and non-ignored
untracked source changes. Two Git revisions are compared at their named endpoints. Metalmark applies proposed patches to isolated Git state
and uses the currently installed dependencies when analysing both snapshots.

With `-run-external-code`, Metalmark checks both snapshots before running a mapper. Mapper registrations, including inherited options, must
match the selected local project's registrations. Mapper-enabled snapshots require package names and locally installed dependencies.
Metalmark refuses comparisons with registrations in only one snapshot, path-based mapper registrations and snapshots supplying their own
`node_modules` files. With execution disabled, differing registrations produce a `MAPPER_CONFIGURATION_CHANGED` warning in the head
diagnostics.

The JSON report lists added, modified, and deleted declarations in `changes`. Declarations retain their graph IDs, so a renamed or moved
declaration can appear as a deletion and an addition. Each dependent has its minimum distance across the snapshots and a shortest path for
each snapshot where it reaches the declaration. Source locations are relative to the project configuration.

Metalmark compares parsed declaration syntax and the dependencies resolved at each token. Redirecting an import can mark its caller as
modified even when the caller's text stays the same. This applies to relationships that the graph resolves. Ordinary comments and spacing
between tokens are ignored. Changes to literal text, statement boundaries and TypeScript suppression directives can still count. Check
`diagnostics.baseline` and `diagnostics.head` for problems in either snapshot.

### Detect circular dependencies

```sh
metalmark -cycles
```

Each entry in `cycles` lists the member IDs of one strongly connected component and the relationship kinds internal to it. Self-dependencies
appear as one-member components.

### Open the local dashboard

From a TypeScript project, run

```sh
metalmark -visualiser
```

Open the URL printed in the terminal, normally [http://127.0.0.1:3000](http://127.0.0.1:3000). The explorer opens for the current project
even if the working tree is clean or the project has no Git repository.

- **Explorer** shows the source files loaded from the selected tsconfig. Expand a folder and file or search for a symbol, file path or kind.
  Select a declaration to focus its graph. Select File dependencies to see module relationships.
- **Dependencies** follows outgoing edges. **Dependents** follows incoming edges. **Both** shows the two traversals together. Depth starts
  at one hop. Choose a higher depth or All to follow longer paths. Arrows point towards dependencies.
- Select a graph node to inspect its shortest path and source locations. Choose Explore in the inspector to centre the graph on that node.
  Back and Forward revisit earlier selections and views.
- **Calls** shows the current project’s resolved call locations and groups calls without a local edge by destination. Resolved locations
  count distinct file, line and column starts. Shared owners and nested calls can share a start, so these counts cannot establish a
  resolution percentage. Filter by destination, missing edge reason, source file or enclosing symbol. Select a call to inspect its range,
  binding evidence, module, package and signature declarations when available. A signature can describe a callback whose runtime target
  remains dynamic. Choose Explore enclosing symbol to inspect its graph, then Back to return to the filtered list.
  **Implementations** includes calls through indexed variables. Filter by resolution or basis to inspect candidate locations,
  whether the set is exhaustive and what limited the analysis. Candidates add no graph edges. **Global constructor aliases**
  shows the local binding and the destination of the underlying constructor. Direct global bindings and well-known symbols
  such as `Symbol.iterator` appear in the evidence for calls without a local edge.
- **Cycles** lists circular dependencies across the whole project. Select a member to explore it.
- **Changes** compares HEAD with the working tree when Git has at least one commit. A, M and D indicate added, modified and deleted
  declarations. Select a change to inspect its impact or switch to Git diff. Deleted declarations remain in Changes.

Metalmark serves the prebuilt interface on `127.0.0.1`. Its local API analyses the project selected at startup. The graph loads first so you
can explore while the Git comparison runs. Reload the page to analyse the latest files. Expand diagnostic notices to inspect errors and
warnings. Press Ctrl+C to stop the server. Use `metalmark -visualiser -project ./desktop/tsconfig.json -port 4000` to choose a project and
port. Run `metalmark -visualiser -sample` for the demo.

### Try a source transformation

```sh
metalmark -experiment \
  -symbol 'function:src/user.ts#getUser' -return-type 'User | null'
```

Use the ID from `symbols` and supply a TypeScript return type in the selected function's scope. The return-type transformation accepts
top-level TypeScript function declarations with a single signature. It replaces the existing annotation or inserts one when the return type
is inferred. Metalmark typechecks the edit in memory without writing to disk. If the selected configuration enables `noCheck`, the command
exits with status 1 and asks you to enable semantic checking.

#### Supported transformations

Select one transformation for each `experiment` invocation.

| Options                                                         | Effect                                                                                                                                                                 |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-symbol <id> -return-type <type>`                              | Add or replace the return annotation of a top-level TypeScript function with a single declaration.                                                                     |
| `-symbol <id> -delete-function`                                 | Delete a top-level TypeScript function with a single declaration.                                                                                                      |
| `-symbol <id> -parameters <list>`                               | Replace a function's parameters. Supply the list without the enclosing parentheses. Use `-parameters ''` for an empty list.                                            |
| `-symbol <id> -interface-property <name> -property-type <type>` | Add a required property to a top-level interface or change the type of an existing property. An existing property's optional and readonly modifiers are preserved.     |
| `-remove-import <file>:<line>:<column>`                         | Remove the static ES import starting at the given one-based position. Paths are relative to the selected tsconfig directory.                                           |
| `-symbol <id> -rename <name> [-mode <mode>]`                    | Rename a named top-level function. Coordinated mode updates statically resolved references, named imports, and re-exports while preserving explicit aliases.           |
| `-symbol <id> -move-to <file> [-mode <mode>]`                   | Move a directly exported named function with a body into an existing TypeScript module in the selected project. Paths are relative to the selected tsconfig directory. |

#### Rename and move restrictions

Rename and move default to `-mode isolated`. Add `-mode coordinated` to update references along with the declaration. The target declaration
must be in TypeScript. Coordinated experiments can also edit JavaScript consumers included in the compiler program through `allowJs`.
Coordinated moves redirect direct named imports and re-exports while retaining runtime imports of the original module for initialization.
They carry referenced imports to the destination and leave the original module forwarding the export for namespace imports and other
indirect consumers. They reject moves with private module dependencies, conflicting destination bindings, merged function declarations, or
`import.meta` references. They also reject references to the CommonJS `__filename` global anywhere and module-relative imports,
`require.resolve()`, or `__dirname` when changing directories. A coordinated rename that would change a reference's binding exits with an
error.

#### Experiment reports

The JSON report includes `configPath` and transformation details, along with `introducedDiagnostics`, `resolvedDiagnostics`, and
`graphDelta`. Introduced diagnostics use positions from the edited snapshot. Resolved diagnostics use positions from the baseline.
`graphDelta` lists `addedNodeIds`, `removedNodeIds`, `addedEdges`, and `removedEdges`. Edges are identified by their `from`, `kind`, and
`to` fields, so a change in source location alone leaves the edge intact. The command exits with status 0 when the experiment produces a
report, including when the proposed change introduces compiler errors.

Add `-include-graph` to any supported experiment to get the complete edited project under `graph`. For example,

```sh
metalmark -experiment -symbol 'function:src/load.ts#load' -move-to src/service.ts -include-graph -include-unresolved
```

The embedded report has the same fields as `-graph`, including unchanged relationships, signatures, inferred types
and applicable diagnostics. Compare its evidence with the original graph even when `graphDelta` is empty.
`-include-unresolved` requires `-include-graph` here. Expanded reports use more memory and produce more JSON.
Omit both flags for the compact report. The edited files stay in the virtual filesystem.

The return-type command reports `returnType`. The other transformations report an `operation` and the selected target and arguments
alongside the diagnostic and graph changes. Run `npm run audit -- phase-ii` to check the experiments against the pinned compiler and
dependency graphs from manually edited fixtures.

## Troubleshooting

| Symptom                                                                     | What to check                                                                                                                                                                                                |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| npm reports `EBADPLATFORM` for Metalmark                                    | Run the preview on Linux. Windows and macOS are currently unsupported.                                                                                                                                       |
| npm reports `EBADENGINE`                                                    | Run `node --version` and check that your Node.js version satisfies `>=26.15.1 <27`.                                                                                                                          |
| TypeScript cannot resolve `@typescript/typescript-…` or find its executable | Check that TypeScript supports your OS and CPU. If you omitted optional dependencies, reinstall with `--include=optional`. For npx, try `npx --include=optional metalmark@preview -inspect` in your project. |
| Metalmark cannot find `tsconfig.json`                                       | Run from the project directory or pass `-project ./path/to/tsconfig.json`.                                                                                                                                   |
| The dashboard port is busy (`EADDRINUSE`)                                   | Add `-port 0` to let the system choose an available port, then open the printed URL.                                                                                                                         |
| Git comparison is unavailable                                               | Check that `git --version` and `git rev-parse --verify HEAD` succeed in the project directory.                                                                                                               |

## Development

### Build from source

The repository pins Node.js 26.15.1 in `.nvmrc` for development and testing. Run `nvm use` in the repository root to select that version,
then install the dependencies and build once.

```sh
npm ci
npm ci --prefix visualiser
npm run build
./dist/metalmark -help
```

The build produces `dist/metalmark`. To run it from any project, put the absolute path to `dist` on your PATH or link the executable into an
existing PATH directory. For example, on Linux with `~/.local/bin` on PATH, run this once from the Metalmark checkout.

```sh
ln -s "$PWD/dist/metalmark" "$HOME/.local/bin/metalmark"
```

Rebuilding updates the linked command. Keep the checkout and its dependencies in place. The full build exports the Next.js dashboard to
`dist/visualiser`. For CLI-only development, skip the visualiser dependency installation and use `npm run build:cli`. From any TypeScript
project, run

```sh
metalmark -inspect
metalmark -visualiser
metalmark -help
```

### Development checks

Run `npm run typecheck` and `npm test` to check the source. Use `node src/cli.ts -help` to run the CLI directly from source.

Full CI runs `node test/benchmarks/call-coverage.ts` to check call evidence against the source and compare `-calls` with `-graph`.

Run `npm run audit` for the full Vitest suite, Phases I–III and the v0.7.0 test prioritisation and discovery checks. Run one group with
`npm run audit -- phase-i`, `phase-ii`, `phase-iii` or `tests`. The release audit and Phase III require the visualiser dependencies and
Chromium. Run `npm run --silent benchmark:accuracy` for the test recommendation benchmark in JSON. Run `npm run audit -- phase-iv`
separately to check [Phase IV features in development](test/acceptance/README.md#phase-iv-acceptance). Unimplemented features fail their
cases. Run `npm run audit -- content-mappers` with the [prepared Vue fixture](test/acceptance/README.md#content-mapper-acceptance) to check
mapper execution, ingestion, source mapping, dependencies, Vue semantics and diagnostics. See the
[acceptance guide](https://github.com/NickChach/metalmark/blob/main/test/acceptance/README.md) for setup, focused runs, and sign-off.

Run `npm run check --prefix visualiser` to lint and typecheck the visualiser. Use `npm run dev --prefix visualiser` for Next.js hot reload
with the sample report. See the [visualiser guide](https://github.com/NickChach/metalmark/blob/main/visualiser/README.md) for the production
workflow. `npm pack` runs a clean build before packaging the CLI and dashboard.

## Licences

Metalmark uses the [MIT licence](LICENSE). The [third-party notices](THIRD_PARTY_NOTICES.txt) cover the libraries and fonts bundled with the
visualiser.
