import assert from "node:assert/strict";
import { join } from "node:path";
import type { buildTypeScriptGraph } from "../../../src/analysis/graph/typescript-graph.ts";
import type { findDependents } from "../../../src/graph/dependency-traversal.ts";
import type { ProjectDiagnostic } from "../../../src/project/typescript-project-diagnostics.ts";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import { runCli } from "../../fixtures/run-cli.ts";
import { writeTypeScriptProject } from "../../fixtures/write-typescript-project.ts";

export function mdxCase(cli: string) {
  return {
    name: "graph.mdx-impact",
    run() {
      using fixture = createTempDirectory("acceptance-mdx");
      const config = writeTypeScriptProject(fixture.path, {
        compilerOptions: {
          module: "nodenext", jsx: "preserve", allowArbitraryExtensions: true, outDir: "build", types: [],
          paths: { "@docs/guide": ["./content/guide.d.mdx.ts"] },
        },
        files: ["entry.mts", "alias.mts", "types.mts"],
      }, {
        "entry.mts": 'import "./content/guide.mdx";',
        "alias.mts": 'import Guide from "@docs/guide";\nexport { Guide };',
        "types.mts": 'import type Guide from "@docs/guide";',
        "card.mts": "export function Card(props: object) { return null; }\nexport function title() { return 'Guide'; }",
        "content/guide.d.mdx.ts": "export default function Guide(): unknown;",
        "content/guide.mdx": [
          'import { Card, title } from "../card.mjs"',
          "",
          "Prose mentioning Card.",
          "",
          "<Card title={title()} />",
          "",
          "```jsx",
          "<Card title={title()} />",
          "```",
        ].join("\n"),
        "content/standalone.mdx": "# A standalone document",
        "content/broken.mdx": "# Broken\n\n<Unclosed>",
        "build/generated.mdx": "<Unclosed>",
        ".cache/hidden.mdx": "<Unclosed>",
        "node_modules/external/ignored.mdx": "<Unclosed>",
      });

      function report<T>(command: string, ...args: string[]): T {
        const result = runCli(cli, fixture.path, [command, "--project", config, ...args], 30_000);
        assert.equal(result.status, 0, result.stdout + result.stderr);
        return JSON.parse(result.stdout);
      }

      const graph = report<ReturnType<typeof buildTypeScriptGraph>>("graph");
      const document = "file:content/guide.mdx";
      const component = "function:card.mts#Card";
      const importer = "file:entry.mts";
      const render = {
        from: document, kind: "RENDERS", to: component,
        evidence: [{ file: "content/guide.mdx", line: 5, column: 2 }],
      };
      const bridge = {
        from: importer, kind: "IMPORTS", to: document,
        evidence: [{
          file: "entry.mts", line: 1, column: 8,
          import: { specifier: "./content/guide.mdx", kind: "side-effect", resolution: "mdx-declaration" },
        }],
      };
      const aliasBridge = {
        from: "file:alias.mts", kind: "IMPORTS", to: document,
        evidence: [{
          file: "alias.mts", line: 1, column: 19,
          import: { specifier: "@docs/guide", kind: "runtime", resolution: "mdx-declaration" },
        }],
      };
      assert.deepEqual(graph.nodes.filter(node => "file" in node && node.file.endsWith(".mdx"))
        .map(({ id }) => id), ["file:content/broken.mdx", document, "file:content/standalone.mdx"]);
      assert.deepEqual(graph.edges.filter(({ from, kind }) =>
        from === document && (kind === "CALLS" || kind === "RENDERS")), [
        {
          from: document, kind: "CALLS", to: "function:card.mts#title",
          evidence: [{ file: "content/guide.mdx", line: 5, column: 14 }],
        },
        render,
      ]);
      assert.deepEqual(graph.edges.filter(({ kind, to }) => kind === "IMPORTS" && to === "file:content/guide.d.mdx.ts")
        .map(({ from }) => from), ["file:alias.mts", importer, "file:types.mts"]);
      assert.deepEqual(graph.diagnostics?.map(({ code, severity, file, line, column }) =>
        ({ code, severity, file, line, column })), [
        { code: "MDX_PARSE_ERROR", severity: "error", file: "content/broken.mdx", line: 3, column: 1 },
      ]);

      const impact = report<ReturnType<typeof findDependents> & { diagnostics?: ProjectDiagnostic[] }>(
        "impact", "--symbol", component, "--edge-kind", "IMPORTS", "--edge-kind", "RENDERS",
      );
      assert.deepEqual(impact.diagnostics, graph.diagnostics);
      assert.deepEqual(impact.dependents, [
        { id: document, targetId: component, distance: 1, path: [render] },
        { id: "file:alias.mts", targetId: component, distance: 2, path: [aliasBridge, render] },
        { id: importer, targetId: component, distance: 2, path: [bridge, render] },
      ]);
    },
  };
}
