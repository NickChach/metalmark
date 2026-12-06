import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../../fixtures/run-cli.ts";
import { writeFixtureFiles } from "../../fixtures/write-fixture-files.ts";

const symbol = (name: string) => `function:fixture.ts#${name}`;
const cases = [
  {
    name: "isolated",
    source: ["function target() {}", "function unrelated() {}"],
    direct: [],
  },
  {
    name: "chain",
    source: ["function target() {}", "function middle() { target(); }", "function outer() { middle(); }"],
    direct: [{ name: "middle", line: 2, column: 21 }],
  },
  {
    name: "siblings-and-cycle",
    source: [
      "function target() { right(); }",
      "function left() { target(); }",
      "function right() { target(); }",
      "function unrelated() {}",
    ],
    direct: [{ name: "left", line: 2, column: 19 }, { name: "right", line: 3, column: 20 }],
  },
];

export function depthOneCases(cli: string) {
  return cases.map(({ name, source, direct }) => ({
    name: "depth-one." + name,
    run() {
      using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-depth-one-"));
      writeFixtureFiles(fixture.path, {
        "tsconfig.json": '{"files":["fixture.ts"],"compilerOptions":{"types":[]}}',
        "fixture.ts": source.join("\n"),
      });
      const config = join(fixture.path, "tsconfig.json");
      const target = symbol("target");
      const result = runCli(cli, fixture.path, ["impact", "--project", config, "--symbol", target, "--max-depth", "1"], 30_000);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), {
        configPath: config,
        targetIds: [target],
        dependents: direct.map(({ name, line, column }) => ({
          id: symbol(name),
          targetId: target,
          distance: 1,
          path: [{ from: symbol(name), kind: "CALLS", to: target, evidence: [{ file: "fixture.ts", line, column }] }],
        })),
      });
    },
  }));
}
