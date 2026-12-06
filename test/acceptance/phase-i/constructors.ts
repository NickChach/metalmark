import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCli } from "../../fixtures/run-cli.ts";
import { writeFixtureFiles } from "../../fixtures/write-fixture-files.ts";

const compiler = fileURLToPath(new URL("../../../node_modules/typescript/bin/tsc", import.meta.url));

export function constructorCase(cli: string) {
  return {
    name: "calls.function-construction",
    run() {
      using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-constructors-"));
      const source = [
        'import { Legacy, make, Modern } from "./constructors.js";',
        'import { Legacy as Alias } from "./barrel.js";',
        'import * as constructors from "./constructors.js";',
        "export function plain() { return new Legacy(); }",
        "export function reexported() { return new Alias(); }",
        "export function namespaced() { return new constructors.Legacy(); }",
        "export function variable() { return new make(); }",
        "export function modern() { return new Modern(); }",
        "export function shadow(Legacy) { return new Legacy(); }",
      ];
      writeFixtureFiles(fixture.path, {
        "package.json": '{"type":"module"}',
        "tsconfig.json": JSON.stringify({
          files: ["app.js"], compilerOptions: { strict: false, checkJs: true, noEmit: true, types: [], module: "nodenext" },
        }),
        "constructors.js": "export function Legacy() {}\nexport const make = function () {};\nexport class Modern {}",
        "barrel.js": 'export { Legacy } from "./constructors.js";',
        "app.js": source.join("\n"),
      });
      const config = join(fixture.path, "tsconfig.json");
      const tsResult = runCli(compiler, fixture.path, ["--pretty", "false", "-p", config], 30_000);
      assert.equal(tsResult.status, 0, tsResult.stdout + tsResult.stderr);
      function report(command: string, ...args: string[]) {
        const result = runCli(cli, fixture.path, [command, "--project", config, ...args], 30_000);
        assert.equal(result.status, 0, result.stderr);
        const parsed = JSON.parse(result.stdout);
        assert.deepEqual(parsed.diagnostics ?? [], []);
        return parsed;
      }

      const legacy = "function:constructors.js#Legacy";
      const expected = ([
        ["plain", legacy, 4], ["reexported", legacy, 5], ["namespaced", legacy, 6],
        ["variable", "variable:constructors.js#make", 7], ["modern", "class:constructors.js#Modern", 8],
      ] as const).map(([name, calleeId, line]) => ({
        callerId: `function:app.js#${name}`, calleeId, file: "app.js", line, column: source[line - 1].indexOf("new ") + 1,
      }));
      assert.deepEqual(report("calls").calls, expected);
      const { dependents } = report("impact", "--symbol", legacy, "--edge-kind", "CALLS", "--max-depth", "1");
      assert.deepEqual(dependents, expected.slice(0, 3).map(({ callerId, file, line, column }) => ({
        id: callerId,
        targetId: legacy,
        distance: 1,
        path: [{ from: callerId, kind: "CALLS", to: legacy, evidence: [{ file, line, column }] }],
      })).sort((left, right) => left.id.localeCompare(right.id)));
    },
  };
}
