import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createTempDirectory } from "../fixtures/temp-directory.ts";
import { runProjectCommand } from "./project-cli.ts";
import { writeTypeScriptProject } from "../fixtures/write-typescript-project.ts";

test("impact --per-target prints a JSON report for each requested symbol", () => {
  using fixture = createTempDirectory("cli");
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, '{ "files": ["store.ts"] }');
  writeFileSync(join(fixture.path, "store.ts"), [
    "function price() {}",
    "function tax() {}",
    "function checkout() { price(); tax(); }",
    "function invoice() { tax(); }",
  ].join("\n"));

  const price = "function:store.ts#price";
  const tax = "function:store.ts#tax";
  const checkout = "function:store.ts#checkout";
  const invoice = "function:store.ts#invoice";
  const report = runProjectCommand(fixture.path, "impact", [
    "--symbol", tax, "--symbol", price, "--per-target", "--no-paths",
  ]);

  expect(report).toEqual({
    configPath,
    targetIds: [price, tax],
    byTarget: [
      { targetId: price, dependents: [{ id: checkout, distance: 1, targetId: price }] },
      { targetId: tax, dependents: [
        { id: checkout, distance: 1, targetId: tax },
        { id: invoice, distance: 1, targetId: tax },
      ] },
    ],
  });
});

test("impact filters edge kinds and stops at the requested depth", () => {
  using fixture = createTempDirectory("cli-impact-filters");
  writeTypeScriptProject(fixture.path, '{"files":["store.ts"]}', {
    "store.ts": [
      "function price() {}",
      "function checkout() { price(); }",
      "function invoice() { checkout(); }",
      "const saved = price;",
    ].join("\n"),
  });

  const price = "function:store.ts#price";
  const checkout = "function:store.ts#checkout";
  const report = runProjectCommand(fixture.path, "impact", [
    "--symbol", price, "--edge-kind", "CALLS", "--max-depth", "1",
  ]);
  expect(report).toEqual({
    configPath: join(fixture.path, "tsconfig.json"),
    edgeKinds: ["CALLS"],
    targetIds: [price],
    dependents: [{
      id: checkout, targetId: price, distance: 1,
      path: [{
        from: checkout, to: price, kind: "CALLS",
        evidence: [{ file: "store.ts", line: 2, column: 23 }],
      }],
    }],
  });
});
