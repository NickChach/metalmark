import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCli } from "../../fixtures/run-cli.ts";
import { createTempDirectory } from "../phase-iv/project.ts";
import { scenarios } from "../reporting/fixtures.ts";

const help = readFileSync(join(import.meta.dirname, "expected/help.txt"), "utf8");
const cli = join(import.meta.dirname, "../../../dist/cli.js");

function check(args: string[], stdout: string, stderr = "") {
  using directory = createTempDirectory("cli");
  const result = runCli(cli, directory.path, args, 15_000);
  assert.equal(result.status, stderr ? 1 : 0, args.join(" "));
  assert.equal(result.stdout, stdout);
  assert.equal(result.stderr, stderr);
}

test("command discovery and help", () => {
  for (const args of [[], ["-h"], ["-help"], ["--help"]]) check(args, help);
  check(["-unknown"], "", "Unexpected command: unknown\n\n" + help);
});

test("command help and analytical command coverage", () => {
  const commands = Array.from(help.matchAll(/^  (metalmark -([a-z]+) .+)$/gmu));
  assert.deepEqual(commands.map(match => "-" + match[2]).sort(),
    [...new Set([...Object.values(scenarios).map(args => args[0]), "-visualiser"])].sort());
  for (const [, usage, command] of commands) {
    const description = help.split("\n" + command + "  ")[1].split(/\n(?=[a-z]+  )/u)[0].trimEnd();
    check([command, "--help"], usage + "\n" + description + "\n");
  }
});

test("invalid flags and missing project", () => {
  for (const command of ["inspect", "symbols", "calls", "cycles"]) {
    check(["-" + command], "", "Run metalmark -" + command + " in a directory with tsconfig.json or specify -project <tsconfig.json>.\n");
  }
  const invalid: [string[], string][] = [
    [["graph", "--base", "HEAD"], "--base requires --patch."],
    [["diff", "--head", "HEAD", "--patch", "a"], "Specify either --head or --patch."],
    [["tests", "--symbol", "x", "--base", "HEAD"], "Specify either --symbol or Git comparison options."],
    [["impact"], "The impact command requires --symbol <id>."],
    [["impact", "--symbol", "x", "--max-depth=-1"], "--max-depth must be a non-negative safe integer."],
    [["impact", "--symbol", "x", "--edge-kind", "invalid"], 'Unknown edge kind "invalid". Expected one of CALLS, EXTENDS, IMPLEMENTS, IMPORTS, IPC, READS, REFERENCES, RENDERS, TESTS, TYPE_DEPENDS_ON, WRITES.'],
    [["experiment", "--delete-function", "--rename", "y"], "Select exactly one experiment transformation. See metalmark --help."],
    [["experiment", "--rename", "x", "--mode", "bad"], "--mode accepts isolated or coordinated with --rename or --move-to."],
    [["experiment", "--include-unresolved"], "--include-unresolved requires --include-graph for experiments."],
  ];
  for (const [args, message] of invalid) check([...args, "--project", "missing.json"], "", message + "\n");
});
