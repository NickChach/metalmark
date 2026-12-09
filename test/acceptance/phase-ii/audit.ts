import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { run } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { contract } from "./contract.ts";
import { defects, scopeDecisions } from "./review.ts";
import { verifyEvidence, type AcceptanceResult } from "./verify-evidence.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const directory = fileURLToPath(new URL("./", import.meta.url));
const json = process.argv.includes("--json");
const signOff = process.argv.includes("--sign-off");
const stages: { name: string; passed: boolean; error?: string }[] = [];
const failures: string[] = [];

function git(...args: string[]) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : null;
}

function runStage(name: string, ...args: string[]) {
  const result = spawnSync("npm", args, { cwd: root, stdio: ["ignore", 2, 2] });
  const passed = result.status === 0;
  const error = passed ? undefined : result.error?.message ?? `Exited with ${result.signal ?? result.status}`;
  stages.push({ name, passed, error });
  if (error) failures.push(`${name}: ${error}`);
  return passed;
}

const commit = git("rev-parse", "HEAD");
const changes = git("status", "--porcelain=v1", "--untracked-files=all");
const expectedNode = readFileSync(join(root, ".nvmrc"), "utf8").trim().replace(/^v/u, "");
const expectedTypeScript: string = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"))
  .packages["node_modules/typescript"].version;
if (process.versions.node !== expectedNode) failures.push(`Expected Node ${expectedNode}, got ${process.versions.node}`);
if (ts.version !== expectedTypeScript) failures.push(`Expected TypeScript ${expectedTypeScript}, got ${ts.version}`);

runStage("test typecheck", "run", "typecheck:test");
const built = runStage("build", "run", "build");
const observed: AcceptanceResult[] = [];
if (built) {
  const files = [...new Set(contract.map(({ suite }) => join(directory, suite)))];
  for await (const event of run({ cwd: root, files, isolation: "none" })) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const { file, name, skip, todo, details } = event.data;
    if (event.type === "test:pass" && details.type === "suite") continue;
    const status = skip ? "skipped" : todo ? "todo" : event.type === "test:pass" ? "passed" : "failed";
    const error = event.type === "test:fail" ? String(event.data.details.error.cause ?? event.data.details.error) : undefined;
    observed.push({ suite: basename(file ?? ""), name, status, error });
    if (!json) console.log(`${status} ${name}`);
  }
}
const evidence = verifyEvidence(observed);
failures.push(...evidence.failures);
if (signOff) runStage("full Vitest suite", "test");
const clean = !!commit && changes === "" && git("status", "--porcelain=v1", "--untracked-files=all") === ""
  && git("rev-parse", "HEAD") === commit;
if (signOff && !clean) failures.push("Sign-off requires the same clean Git revision before and after the audit.");
const passed = failures.length === 0;
if (json) {
  console.log(JSON.stringify({
    commit, clean, changes, signOff, toolchain: { node: process.version, typescript: ts.version },
    passed, stages, cases: evidence.cases, scopeDecisions, defects, failures,
  }, null, 2));
} else {
  for (const failure of failures) console.error("FAIL", failure);
  for (const item of observed) if (item.error) console.error(item.error);
  console.log(`${evidence.cases.filter(item => item.status === "passed").length}/${evidence.cases.length} required Phase II cases passed.`);
}
if (!passed) process.exitCode = 1;
