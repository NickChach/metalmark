import { spawnSync } from "node:child_process";
import { closeSync, mkdtempDisposableSync, openSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { defects, scopeDecisions } from "./review.ts";
import { verifyEvidence, type AcceptanceResult } from "./verify-evidence.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const json = process.argv.includes("--json");
using output = mkdtempDisposableSync(join(tmpdir(), "metalmark-phase-i-report-"));
const vitestOutput = join(output.path, "vitest.json");
const stdoutPath = join(output.path, "stdout");
const stages: { name: string; status: "passed" | "failed"; error?: string }[] = [];

function execute(command: string, args: string[], capture: boolean) {
  const stdout = capture ? openSync(stdoutPath, "w") : 2;
  try {
    const result = spawnSync(command, args, { cwd: root, stdio: ["ignore", stdout, 2] });
    return { ...result, stdout: capture ? readFileSync(stdoutPath, "utf8") : null };
  } finally {
    if (capture) closeSync(stdout);
  }
}

function run(name: string, command: string, args: string[], capture = false) {
  const result = execute(command, args, capture);
  const error = result.error?.message ?? (result.status === 0 ? undefined : `Exited with ${result.signal ?? result.status}`);
  stages.push({ name, status: error ? "failed" : "passed", error });
  return result.stdout;
}

function git(...args: string[]) {
  const result = execute("git", args, true);
  return result.status === 0 ? result.stdout?.trim() ?? null : null;
}

const commit = git("rev-parse", "HEAD");
const changes = git("status", "--porcelain=v1", "--untracked-files=all");
run("test typecheck", "npm", ["run", "typecheck:test"]);
run("Vitest", "npm", ["test", "--", "--reporter=default", "--reporter=json", `--outputFile.json=${vitestOutput}`]);
run("build", "npm", ["run", "build"]);
const built = stages.at(-1)?.status === "passed";
const matrixOutput = built ? run("built CLI matrix", process.execPath, ["test/acceptance/phase-i/matrix/run.ts", "--json"], true) : null;
const acceptanceOutput = built
  ? run("contract acceptance cases", process.execPath, ["test/acceptance/phase-i/run-cases.ts"], true)
  : null;

const reportErrors: string[] = [];
function parseResults<T>(label: string, parse: () => T[]): T[] {
  try {
    return parse();
  } catch (error) {
    reportErrors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

interface VitestSuite {
  name: string;
  assertionResults: { fullName: string; status: string; failureMessages?: string[] }[];
}
const unit = parseResults("Vitest results", () => {
  const { testResults }: { testResults: VitestSuite[] } = JSON.parse(readFileSync(vitestOutput, "utf8"));
  return testResults.flatMap(suite => suite.assertionResults.map(test => ({
    file: relative(root, suite.name), name: test.fullName, status: test.status,
    error: test.failureMessages?.join("\n") || undefined,
  })));
});
function parseAcceptance(label: string, stdout: string | null) {
  if (!built) return [];
  return parseResults<AcceptanceResult>(label, () => {
    const results: unknown = JSON.parse(stdout ?? "");
    if (!Array.isArray(results) || results.some(result => typeof result?.name !== "string"
      || !["passed", "failed"].includes(result.status))) throw new Error("Invalid acceptance results");
    return results;
  });
}
const matrix = parseAcceptance("Built CLI matrix results", matrixOutput);
const acceptance = [...matrix, ...parseAcceptance("Contract acceptance results", acceptanceOutput)];
const { cases, problems } = verifyEvidence(acceptance, unit);
const openItems = [...scopeDecisions, ...defects].filter(item => item.status === "open");
const failures = [
  ...reportErrors, ...problems,
  ...stages.flatMap(stage => stage.error ? [`${stage.name}: ${stage.error}`] : []),
  ...openItems.map(item => `${item.id} remains open`),
  ...defects.filter(item => item.status === "resolved" && !cases.some(result => result.id === item.evidence && result.status === "passed"))
    .map(item => `${item.id} lacks passing regression evidence`),
];
const passed = failures.length === 0;
const report = {
  commit,
  clean: commit === null || changes === null ? null : changes === "" && git("status", "--porcelain=v1", "--untracked-files=all") === ""
    && git("rev-parse", "HEAD") === commit,
  changes,
  toolchain: { node: process.version, typescript: ts.version },
  passed,
  stages,
  cases,
  scopeDecisions,
  defects,
  totals: {
    unitTests: unit.length,
    matrixAssertions: matrix.reduce((sum, item) => sum + (item.assertions ?? 0), 0),
  },
  failures,
};

if (json) console.log(JSON.stringify(report, null, 2));
else {
  for (const failure of failures) console.error("FAIL", failure);
  for (const { error } of acceptance) if (error) console.error(error);
  console.log(`${cases.filter(item => item.status === "passed").length}/${cases.length} required Phase I cases passed.`);
}
if (!passed) process.exitCode = 1;
