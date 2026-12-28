import { resolve } from "node:path";
import { expect, test } from "vitest";
import { graphReport } from "../../../../src/analysis/graph/typescript-graph.ts";
import { createTempDirectory } from "../../../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../../../fixtures/write-typescript-project.ts";

for (const [types, lib, provider] of [
  [["node"], ["es2022"], "node-builtin"],
  [[], ["es2022", "dom"], "standard-library"],
  [["node"], ["es2022", "dom"], "standard-library"],
] as const) {
  test(`global constructors in ${types} / ${lib}`, () => {
    using dir = createTempDirectory("constructors");
    const path = writeTypeScriptProject(dir.path, { compilerOptions: {
      types, lib, typeRoots: [resolve("node_modules/@types")], target: "es2022", module: "nodenext", strict: true,
    } }, { "main.ts": [
      "export {}; const Decoder = TextDecoder;",
      "new Decoder().decode();",
      "new TextDecoder().decode();",
      "new globalThis.TextDecoder().decode();",
      "const root = globalThis; new root.TextEncoder();",
      "new URL('https://example.com');",
      "new AbortController();",
      "function custom(TextDecoder: typeof globalThis.TextDecoder) { new TextDecoder(); }",
      "function fake(globalThis: typeof globalThisAlias) { new globalThis.TextDecoder(); }",
      "const globalThisAlias = globalThis;",
    ].join("\n") });
    const report = graphReport(path, true);
    expect(report.diagnostics).toBeUndefined();
    expect(report.edges.filter(edge => edge.kind === "IMPORTS")).toEqual([]);
    expect(report.edges.find(e => e.kind === "CALLS" && e.to === "variable:main.ts#Decoder")?.evidence)
      .toMatchObject([{ line: 2, globalConstructor: { global: "TextDecoder", basis: "global-binding", destination: provider } }]);
    const sites = report.unresolved?.filter(s => s.kind === "CALLS") ?? [];
    expect(sites.map(s => [s.line, s.destination])).toEqual([
      ...[2, 3, 3, 4, 4, 5, 6, 7].map(line => [line, provider]), [8, "dynamic"], [9, "dynamic"],
    ]);
    expect(sites.filter(s => s.evidence?.basis === "global-binding").map(s => s.evidence?.global))
      .toEqual(["TextDecoder", "TextDecoder", "TextEncoder", "URL", "AbortController"]);
  }, 20000);
}

test("global writes and competing ambient values invalidate certainty while a local class wins", () => {
  using dir = createTempDirectory("ambient");
  const path = writeTypeScriptProject(dir.path, { compilerOptions: { types: [], skipLibCheck: true } }, {
    "other.d.ts": "declare var TextEncoder: {new(): TextEncoder}; declare var Extra: {new(): object};",
    "main.ts": [
      "export {}; class TextDecoder {}",
      "new TextDecoder();",
      "new TextEncoder(); new globalThis.TextEncoder();",
      "new Extra();",
      "globalThis.URL = class extends URL {};",
      "new URL('x'); new globalThis.URL('x');",
    ].join("\n"),
  });
  const result = graphReport(path, true);
  expect(result.edges.some(e => e.kind === "CALLS" && e.to === "class:main.ts#TextDecoder")).toBe(true);
  const constructors = result.unresolved?.filter(s => s.kind === "CALLS") ?? [];
  for (const site of constructors.filter(s => s.line === 3)) {
    expect(site.evidence?.signatureCandidates?.map(c => [c.file, c.kind])).toEqual([
      ["lib.dom.d.ts", "ConstructSignature"], ["other.d.ts", "ConstructSignature"],
    ]);
  }
  expect(constructors.map(s => [s.line, s.destination]))
    .toEqual([[3, "dynamic"], [3, "dynamic"], [4, "unknown"], [6, "dynamic"], [6, "dynamic"]]);
});

test.each([
  "({TextEncoder} = {TextEncoder: class extends TextEncoder {}});",
  "function replace(o:Pick<typeof globalThis,'TextEncoder'>){o.TextEncoder=class extends TextEncoder{}} replace(globalThis);",
  "declare const flag:boolean; function replace(o:Pick<typeof globalThis,'TextEncoder'>){o.TextEncoder=class extends TextEncoder{}} replace(flag?globalThis:{TextEncoder});",
  "declare const flag:boolean; const o=flag?globalThis:{TextEncoder}; o.TextEncoder=class extends TextEncoder{};",
])("invalidates both spellings of a replaced global through %s", write => {
  using dir = createTempDirectory("written-global");
  const path = writeTypeScriptProject(dir.path, { compilerOptions: { types: [], strict: true } }, {
    "main.ts": "export {}; " + write + "\nnew TextEncoder(); new globalThis.TextEncoder(); new TextDecoder();",
  });
  const result = graphReport(path, true);
  expect(result.diagnostics).toBeUndefined();
  expect(result.unresolved?.flatMap(s => s.kind === "CALLS" && s.line === 2 ? [[s.destination, s.evidence?.global]] : []))
    .toEqual([["dynamic", "TextEncoder"], ["dynamic", "TextEncoder"], ["standard-library", "TextDecoder"]]);
});
