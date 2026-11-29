# Metalmark

Metalmark is a static analysis tool for tracing how changes to TypeScript symbols can affect their dependents. See the [technical whitepaper](whitepaper.md) for the architecture and roadmap.

## Development setup

Use Node.js 26.13.1 with npm. If you use nvm, run `nvm use` in the repository root.

```sh
npm ci
npm run typecheck
npm test
npm run build
npm start -- --help
```

Run `npm run dev -- --help` to invoke the CLI directly from source.

## Inspect a TypeScript project

```sh
npm run dev -- inspect --project ./tsconfig.json
```

The command emits JSON with the configuration files TypeScript used, the root files selected by the configuration, and the local source files loaded into the compiler program. Paths in those lists are relative to the selected config's directory. The source file list excludes TypeScript's standard libraries and external dependency files. The report lists direct project references. Pass a referenced project's config to `inspect` to inspect it individually.

## List top-level symbols

```sh
npm run dev -- symbols --project ./tsconfig.json
```

The JSON report lists named top-level functions, variables, classes, interfaces, and type aliases from the same local source files as `inspect`. Each variable binding has its own entry, including names introduced by destructuring. A variable initialized with an arrow function appears as a variable.

Each symbol has a config-relative file path and an ID based on its kind, file, and name. The one-based line and column point to the declared name. For overloaded functions, the location points to the implementation when available and to the first declaration otherwise.

## Resolve direct function calls

```sh
npm run dev -- calls --project ./tsconfig.json
```

The JSON report has one entry per resolved call site. Each entry contains `callerId` and `calleeId` from the `symbols` report, the config-relative `file`, and the one-based `line` and `column` where the call starts. TypeScript resolves local names, imports, namespace imports such as `pricing.quote()`, and re-exports to their original declarations.

Both endpoints must be named top-level function declarations in the selected project's local files. The resolver visits function bodies and parameter initializers. It skips nested function and class bodies, indirect calls through variables or parameters, methods, external targets, and unresolved names.

## Build the dependency graph

```sh
npm run dev -- graph --project ./tsconfig.json
```

The JSON report contains `configPath`, `nodes`, and `edges`. Every symbol from the `symbols` report appears as a node, including symbols with no edges. The first relationship kind is `CALLS` and has the same coverage as the `calls` command.

Each edge points from the caller (`from`) to the callee (`to`). Calls between the same pair share one edge, with all call-site locations in its `evidence` array. Recursive calls appear as edges from a symbol to itself. Nodes are sorted by ID, edges by `from`, `kind`, and `to`, and evidence by file, line, and column.
