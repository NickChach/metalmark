import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";
import { isCallExpression, isPropertyAccessExpression } from "typescript/ast/is";
import { API } from "typescript/sync";
import { sourceLocation, walkTypeScriptNodes } from "../../../src/analysis/syntax/typescript-ast.ts";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";

const root = resolve(import.meta.dirname, "../../..");

test("projection accepts compiler inputs and rejects already projected inputs", () => {
  using dir = createTempDirectory("projection-contract");
  // Exercise the same pair of operations as the behavioural tests, even when the projector moves.
  const entry = JSON.stringify("./" + relative(dir.path, join(import.meta.dirname, "projection.ts")));
  writeFileSync(join(dir.path, "handoff.mts"), `
    import type { collectGraphInputs, originalGraphInputs } from ${entry};
    declare const collect: typeof collectGraphInputs;
    declare const project: typeof originalGraphInputs;
    declare const context: Parameters<typeof collect>[0];
    const compiler = collect(context, {});
    const original = project(context, compiler);
    // Even the unmapped branch must leave the compiler stage. Checking only
    // the whole union can hide a member that still accepts a second pass.
    type Reusable = Extract<typeof original, Parameters<typeof project>[1]>;
    const noReusableBranch: [Reusable] extends [never] ? true : false = true;
  `);
  const config = join(dir.path, "tsconfig.json");
  writeFileSync(config, JSON.stringify({
    extends: join(root, "tsconfig.json"),
    compilerOptions: { noEmit: true, rootDir: "/", typeRoots: [join(root, "node_modules/@types")] },
    include: ["handoff.mts"],
  }));
  const result = spawnSync(process.execPath, ["node_modules/typescript/bin/tsc", "-p", config, "--pretty", "false"], {
    cwd: root, encoding: "utf8", timeout: 60_000,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("graph and calls consumers do not invoke individual call projection callbacks", () => {
  // Metalmark cannot always resolve callbacks returned by the Vue and generic mappers.
  using api = new API();
  const config = join(root, "tsconfig.json");
  using snapshot = api.createSnapshot({ openProjects: [config], ensurePrograms: true });
  const program = snapshot.getConfiguredProject(config)!.program;
  const violations: string[] = [];
  for (const file of ["graph/graph-inputs.ts", "graph/typescript-graph.ts", "relationships/calls/typescript-calls.ts"]) {
    const source = program.getSourceFile(join(root, "src/analysis", file));
    assert.ok(source, file);
    walkTypeScriptNodes(source.statements, node => {
      if (!isCallExpression(node) || !isPropertyAccessExpression(node.expression)) return;
      const name = node.expression.name.getText(source);
      if (name === "implementations" || name === "unresolvedCalls") {
        violations.push(file + ":" + sourceLocation(source, node).line + " calls ." + name + "()");
      }
    });
  }
  assert.deepEqual(violations, []);
});
