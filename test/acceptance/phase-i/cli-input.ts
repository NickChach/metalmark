import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../../fixtures/run-cli.ts";
import { writeFixtureFiles } from "../../fixtures/write-fixture-files.ts";

const target = "function:main.ts#entry";
const invalidArguments = [
  { name: "no-project", args: ["inspect"], error: /requires --project/ },
  { name: "no-symbol", args: ["impact", "--project", "tsconfig.json"], error: /requires --symbol/ },
  { name: "invalid-depth", args: ["impact", "--project", "tsconfig.json", "--symbol", target, "--max-depth=-1"],
    error: /--max-depth must be a non-negative safe integer/ },
  { name: "invalid-kind", args: ["impact", "--project", "tsconfig.json", "--symbol", target, "--edge-kind", "INVALID"],
    error: /Unknown edge kind "INVALID"/ },
  { name: "unknown-target", args: ["impact", "--project", "tsconfig.json", "--symbol", "missing"],
    error: /Unknown symbol ID missing/ },
];

export function cliInputCases(cli: string) {
  return invalidArguments.map(({ name, args, error }) => ({
    name: "cli." + name,
    run() {
      using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-cli-input-"));
      writeFixtureFiles(fixture.path, {
        "tsconfig.json": '{"files":["main.ts"],"compilerOptions":{"types":[]}}',
        "main.ts": "export function entry() {}",
      });
      const result = runCli(cli, fixture.path, args, 30_000);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, error);
    },
  }));
}
