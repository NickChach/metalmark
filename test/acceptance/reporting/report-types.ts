import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import type { Scenario } from "./fixtures.ts";

const contracts = {
  inspect: "InspectionReport",
  symbols: "SymbolReport",
  calls: "CallsReport",
  "calls-expanded": "CallsReport",
  graph: "GraphReport",
  "graph-expanded": "GraphReport",
  "graph-revision": "SnapshotReport",
  "graph-empty": "GraphReport",
  impact: "ImpactReport",
  "impact-filtered": "ImpactReport",
  "impact-diagnostics": "ImpactReport",
  "impact-unknown": "UnknownSymbolReport",
  cycles: "CyclesReport",
  tests: "SymbolTestsReport",
  "tests-changes": "ChangeTestsReport",
  diff: "GitDiffReport",
  experiment: "ExperimentReport",
  "experiment-expanded": "ExperimentReport",
} satisfies Record<Scenario, string>;

test("every expected JSON document satisfies its exported report type", () => {
  const root = resolve(import.meta.dirname, "../../..");
  const expected = join(import.meta.dirname, "expected");
  const files = readdirSync(expected).filter(file => file.endsWith(".json")).sort();
  assert.deepEqual(files, Object.keys(contracts).map(name => name + ".json").sort());

  using directory = createTempDirectory("report-types");
  const entry = JSON.stringify("./" + relative(directory.path, join(root, "src/reporting.ts")));
  for (const [name, type] of Object.entries(contracts)) {
    // Compile JSON as a literal so discriminants retain their values and omitted keys stay absent.
    const fixture = readFileSync(join(expected, name + ".json"), "utf8");
    JSON.parse(fixture);
    writeFileSync(join(directory.path, name + ".mts"),
      `import type { ${type} } from ${entry};\nconst report: ${type} = ${fixture};\n`);
  }

  const config = join(directory.path, "tsconfig.json");
  writeFileSync(config, JSON.stringify({
    extends: join(root, "tsconfig.json"),
    compilerOptions: { noEmit: true, rootDir: "/", typeRoots: [join(root, "node_modules/@types")] },
    include: ["*.mts"],
  }));
  const result = spawnSync(process.execPath, ["node_modules/typescript/bin/tsc", "-p", config, "--pretty", "false"], {
    cwd: root, encoding: "utf8", timeout: 60_000,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
