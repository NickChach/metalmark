import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { auditCli } from "./cli/audit.ts";
import { auditBindings } from "./bindings/audit.ts";
import { auditContentMappers } from "./content-mappers/audit.ts";
import { auditDashboard } from "./dashboard/audit.ts";
import { auditInterfaces } from "./interfaces/audit.ts";
import { auditIntegrations } from "./integrations/audit.ts";
import { auditPhaseI } from "./phase-i/audit.ts";
import { auditPhaseII } from "./phase-ii/audit.ts";
import { auditPhaseIV } from "./phase-iv/audit.ts";
import { auditReporting } from "./reporting/audit.ts";
import { auditVisualiser } from "./visualiser/audit.ts";

export interface AuditStage {
  name: string;
  passed: boolean;
  error?: string;
}

export interface AuditOptions {
  stages: readonly AuditStage[];
  json: boolean;
  signOff: boolean;
  checkout: ReturnType<typeof readCheckout>;
  isCheckoutClean: () => boolean;
}

interface Audit {
  name: string;
  run(options: AuditOptions): boolean | Promise<boolean>;
  release: boolean;
  build: "build" | "build:cli";
  json: boolean;
  signOff: boolean;
}

const audits: Audit[] = [
  { name: "phase-i", run: auditPhaseI, release: true, build: "build:cli", json: true, signOff: false },
  { name: "phase-ii", run: auditPhaseII, release: true, build: "build:cli", json: true, signOff: true },
  { name: "phase-iii", run: auditPhaseIII, release: true, build: "build", json: false, signOff: false },
  { name: "tests", run: options => auditPhaseIV(options, true), release: true, build: "build:cli", json: true, signOff: false },
  { name: "phase-iv", run: auditPhaseIV, release: false, build: "build:cli", json: true, signOff: false },
  { name: "content-mappers", run: auditContentMappers, release: false, build: "build:cli", json: true, signOff: false },
  { name: "reporting", run: auditReporting, release: false, build: "build:cli", json: true, signOff: false },
  { name: "bindings", run: auditBindings, release: false, build: "build:cli", json: true, signOff: false },
  { name: "interfaces", run: auditInterfaces, release: false, build: "build:cli", json: true, signOff: false },
  { name: "integrations", run: auditIntegrations, release: false, build: "build:cli", json: true, signOff: false },
  { name: "dashboard", run: auditDashboard, release: false, build: "build:cli", json: true, signOff: false },
  { name: "visualiser", run: auditVisualiser, release: false, build: "build", json: true, signOff: false },
  { name: "cli", run: auditCli, release: false, build: "build:cli", json: true, signOff: false },
];
const names = (audits: Audit[]) => audits.map(audit => audit.name);
const usage = [
  `Usage: npm run audit -- [${names(audits).join(" | ")}] [--json] [--sign-off]`,
  "Release audit: " + names(audits.filter(audit => audit.release)).join(", "),
  "Opt-in audits: " + names(audits.filter(audit => !audit.release)).join(", "),
].join("\n");
const root = fileURLToPath(new URL("../../", import.meta.url));

function readCheckout() {
  function git(...args: string[]) {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    return result.status === 0 ? result.stdout.trim() : null;
  }
  return {
    commit: git("rev-parse", "HEAD"),
    changes: git("status", "--porcelain=v1", "--untracked-files=all"),
  };
}

function runStage(name: string, script: string): AuditStage {
  const result = spawnSync("npm", ["run", script], { cwd: root, stdio: ["ignore", 2, 2] });
  const passed = result.status === 0;
  const error = passed ? undefined : result.error?.message ?? `Exited with ${result.signal ?? result.status}`;
  return { name, passed, error };
}

function auditPhaseIII({ stages }: AuditOptions) {
  const failedStages = stages.filter(stage => !stage.passed);
  if (failedStages.length) {
    for (const { name, error } of failedStages) console.error("FAIL", name, error);
    return false;
  }

  // The in-process Node test runner supports one run per process.
  const result = spawnSync(process.execPath, ["test/acceptance/phase-iii/audit.ts"], { cwd: root, stdio: "inherit" });
  if (result.error) throw result.error;
  return result.status === 0;
}

export function auditPlan(positionals: string[], options: { json?: boolean; "sign-off"?: boolean }) {
  const [phase] = positionals;
  const selected = audits.filter(audit => phase === undefined ? audit.release : audit.name === phase);
  if (positionals.length > 1 || !selected.length) {
    throw new Error("Choose one audit phase, or omit it to run the release audit.");
  }
  const alternatives = new Intl.ListFormat("en-GB", { type: "disjunction" });
  if (options.json && (phase === undefined || !selected[0].json)) {
    throw new Error("--json requires " + alternatives.format(names(audits.filter(audit => audit.json))) + ".");
  }
  if (options["sign-off"] && (phase === undefined || !selected[0].signOff)) {
    throw new Error("--sign-off requires " + alternatives.format(names(audits.filter(audit => audit.signOff))) + ".");
  }
  const build = selected.some(audit => audit.build === "build") ? "build" : "build:cli";
  return { selected, build };
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      json: { type: "boolean", default: false },
      "sign-off": { type: "boolean", default: false },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const { selected, build } = auditPlan(positionals, values);
  const checkout = readCheckout();
  const stages = [runStage("typecheck", "typecheck"), runStage("build", build)];
  const options: AuditOptions = {
    stages, json: values.json, signOff: values["sign-off"], checkout,
    isCheckoutClean: () => {
      if (!checkout.commit || checkout.changes !== "") return false;
      const current = readCheckout();
      return current.commit === checkout.commit && current.changes === "";
    },
  };
  for (const { name, run } of selected) {
    if (!positionals.length) console.log(`Running ${name} audit`);
    try {
      if (!await run(options)) process.exitCode = 1;
    } catch (error) {
      console.error("FAIL", name, error);
      process.exitCode = 1;
    }
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    console.error(usage);
    process.exitCode = 1;
  }
}
