import { resolve } from "node:path";
import { ScriptTarget } from "typescript/ast";
import { createFileSystemWithLib } from "typescript/fs";
import { API } from "typescript/sync";
import { expect, test } from "vitest";

test("the pinned compiler checks TypeScript source supplied in memory", () => {
  const file = resolve("compiler-smoke.ts");
  using api = new API();
  using snapshot = api.createSnapshot({
    fileSystem: createFileSystemWithLib([[file, 'const answer: number = "forty-two";']]),
    createPrograms: [{
      rootFiles: [file],
      compilerOptions: { strict: true, noEmit: true, target: ScriptTarget.ES2022 },
    }],
  });
  using program = snapshot.operation.createdPrograms[0];

  expect(program).toBeDefined();
  const diagnostics = program.getSemanticDiagnostics();
  expect(diagnostics.map(({ code }) => code)).toEqual([2322]);
});
