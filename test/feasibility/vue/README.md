# M1 — Real Vue mapper feasibility

**Decision: proceed to M2.** TypeScript can resolve dependencies across Vue and TypeScript and recheck
unchanged components after an in-memory edit. Use the compiler for bindings and types. Use the Vue
mapper's exported parser to identify what the developer wrote in a template. A mapped identifier alone
does not establish a call, a component render or a safe edit.

This is an isolated investigation against Metalmark `5a74f88` for [proposal §6.1–6.4](../../../vue_support_proposal.md#phase-1--feasibility-and-compatibility-investigation).
Production Metalmark still disables external code. The probe explicitly enables it on a temporary fixture
and supplies the resulting project to Metalmark's unmodified graph collectors.

## Compatibility record

Verified on Linux x64 with Node 26.15.1, TypeScript 7.1.2 from Metalmark, Vue 3.5.48,
`@vue/content-mapper` 4.0.0-alpha.14, `@vue/compiler-dom` and `@vue/compiler-sfc` 3.5.48.
This mapper release includes the language core internally. The experiment used no separate
`@vue/language-core` installation. The parser came from the mapper package itself. Treat results as
specific to this prerelease and the tested TypeScript SFCs.

[The reference application](fixture.ts) has four TypeScript sources, five Vue components,
two passing Node unit tests and a standalone MDX document. Each component retained its original
`src/<name>.vue` filename and text. Its virtual filename appended `.ts`. None produced supplemental files.

| Component | Mapping segments | Observed behaviour |
| --- | ---: | --- |
| App.vue | 24 | Setup bindings at top level, composable call and aliased child component |
| ProductCard.vue | 76 | Combined script blocks, generated setup function, typed props, template and event handlers |
| PriceLabel.vue | 18 | Setup-only typed prop consumed in a template |
| Unused.vue | 11 | Ordinary script with explicit default export, imported but never rendered |
| Invalid.vue | 16 | Intentional template argument error following a non-BMP character |

## What the real mapper exposes

- **Module resolution.** The compiler resolved the entry point's default import of App.vue and
  ProductCard.vue's import of money.ts. Metalmark recovered both as compiler-resolved imports.
  The setup-only App.vue exposes the product binding from useCart. With two script blocks,
  ProductCard.vue puts the named currency export at top level and wraps props, label and save inside
  `__VLS_setup`. Its generated default export refers to `__VLS_export`. The current declaration index
  publishes those helpers and misses the nested setup declarations.
- **Bindings.** The checker resolved the aliased `money` token in the template at 14:31 to
  `formatPrice` in money.ts. The identically named loop variable at line 16 resolved locally.
  The type argument Product and the price property in the interpolation resolved to model.ts.
  The generated expression wraps the callee in a helper and indexes its result before calling it.
  Metalmark reported a reference at virtual line 59. It assigned both script calls to the generated
  setup variable at virtual lines 14 and 15. The authored calls are on lines 9 and 10.
- **Rendering.** The existing JSX collector produced zero render edges. Joining the mapper's
  parsed component tags to checker bindings found App → ProductCard and ProductCard → PriceLabel.
  The unused import and native tags contributed none. `Card` mapped exactly. The kebab-case
  `price-label` mapped as a whole token to `PriceLabel`, unsuitable for arbitrary character edits.
  For each tag, four generated identifiers shared its source range, including helpers and a Vue type.
  Taking the first mapping selected a helper in both cases.
- **Template semantics.** The package exports `parse`, `parseTemplate` and traversal functions.
  [The parser probe](template.mjs) recovered the original event expressions `save` and `save()`,
  the interpolation and the shadowed binding. Use those source ranges to classify usage, then resolve
  the corresponding compiler tokens. Require an unambiguous target. The experiment tests two local
  default imports. Global registration, dynamic components, preprocessors and plugin-specific behaviour
  remain unverified.
- **Diagnostics.** Both the pinned compiler CLI and synchronous API reported TS2345 at
  Invalid.vue 5:27, the original one-based UTF-16 position. Mapping that diagnostic a second time
  would corrupt it. Conversely, the separate malformed input `<template><span></template>` produced
  no compiler diagnostics and the CLI exited successfully. The exported parser reported a missing
  end tag. Record parser failures separately when establishing coverage.

## Snapshot results

| Check | Result |
| --- | --- |
| Execution disabled | Metalmark inspection listed Vue files but reported TS18068 and TS2306. File inventory alone cannot establish coverage. |
| Unrelated edit | Adding a comment in main.ts left ProductCard's generated text and all 76 segments identical. |
| Virtual TypeScript change | Changing the first parameter in money.ts from Price to string resolved the intentional error in Invalid.vue and introduced TS2345 in unchanged ProductCard.vue at 9:21, 10:32 and 14:37. The last is inside the template. The original snapshot and disk source stayed intact. |
| Vue overlays | Fixing the invalid argument cleared diagnostics. Adding a second invalid component produced two errors. Removing the original from a separate baseline branch left none. |
| Config overlay | Restricting the virtual config to money.ts without mappers removed the Vue roots. |
| Project references | Opening the solution exposed the reference. Explicitly opening the referenced project was necessary to obtain the mapped application. |
| MDX augmentation | Reproducing the current synthetic program with the actual MDX projection lost all five Vue inputs and produced five TS6054 errors. Updating the configured project with the extra projected root in memory retained all five span maps, the projection and the original diagnostic. |
| Git callbacks | The same component produced TS2345 at 5:27 in a saved Git tree, no diagnostics in the corrected index and TS2345 at 6:27 in the worktree. Original text matched each view. |

This Git check used Metalmark's snapshot callbacks and a fixed trusted mapper installation. It did
not test changed dependency versions, mapper plugins, untrusted configuration or patch execution.
External processes may read physical configuration independently of the compiler host. The MDX probe
used a simple config and verified compiler inclusion. Inherited configurations, source discovery and
end-to-end mixed graph reporting still need integration tests.

## Process observations

Three fresh API sessions took 1,613, 1,695 and 1,882 ms through the initial diagnostic check.
Each sampled process tree contained the native compiler, a Node mapper and a second native compiler
below the mapper. Their summed resident sizes at that point were about 160–162 MiB, excluding the
probe itself. RSS may count shared pages more than once. The sampled PIDs disappeared within
52, 26 and 26 ms of disposal respectively. These are point samples from a small fixture, not peak
memory estimates, a long-running leak test or performance thresholds.

## Implications for M2 and later work

1. Preserve explicit opt-in and distinguish configured files from successfully transformed files.
   Keep the real mapper and any parser execution within the same trust decision. The probe's helper
   process is a test arrangement, not a sandbox.
2. Keep the configured compiler project when adding virtual inputs. Verify configuration inheritance
   and project references before replacing the current MDX augmentation.
3. Maintain original and virtual positions independently. Preserve checker access to generated symbols
   while assigning application ownership from original script and template ranges.
4. For Vue, test the pinned mapper's public parser before introducing another parser dependency.
   Avoid relying on helper names, mapping order or generated call syntax. Recheck these observations
   when upgrading the mapper.

## Reproduce

The harness never installs dependencies. Use an isolated, trusted dependency directory with the two
approved packages and their dependencies. With approval for a fresh installation, from the repository
root under the pinned Node version, prepare it once with the following commands.

```sh
deps=$(mktemp -d)
npm install --prefix "$deps" --ignore-scripts --legacy-peer-deps --save-exact --no-audit --no-fund @vue/content-mapper@4.0.0-alpha.14 vue@3.5.48
ln -s "$PWD/node_modules/typescript" "$deps/node_modules/typescript"
```

With the prepared directory, run the opt-in probe on Linux with Git and readable `/proc`.

```sh
node test/feasibility/vue/run.ts --run-external-code "$deps" > "$deps/report.json"
```

The runner validates versions, creates and disposes its own project and Git repository beneath the
dependency directory, and leaves the dependencies and report for reuse. The report includes full
source pairs, segments, resolved identifier evidence, raw graph inputs, parser results, diagnostics,
Git comparisons and process samples. Fixture assertions exit nonzero on failure. Observations such
as synthetic-program omissions and malformed-template diagnostics are recorded for comparison,
so inspect these fields again on upgrades. The probe is separate from the release audit.
