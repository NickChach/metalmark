import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { auditPhaseI } from "./phase-i/audit.ts";
import { auditPhaseII } from "./phase-ii/audit.ts";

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

const audits = new Map<string, (options: AuditOptions) => boolean | Promise<boolean>>([
  ["phase-i", auditPhaseI],
  ["phase-ii", auditPhaseII],
  ["phase-iii", auditPhaseIII],
]);
const usage = "Usage: npm run audit -- [phase-i | phase-ii | phase-iii] [--json] [--sign-off]";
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
  const [phase] = positionals;
  if (positionals.length > 1 || (phase !== undefined && !audits.has(phase))) {
    throw new Error("Choose one audit phase, or omit it to run all phases.");
  }
  if (values.json && phase !== "phase-i" && phase !== "phase-ii") {
    throw new Error("--json requires phase-i or phase-ii.");
  }
  if (values["sign-off"] && phase !== "phase-ii") {
    throw new Error("--sign-off requires phase-ii.");
  }

  const checkout = readCheckout();
  const build = phase === "phase-i" || phase === "phase-ii" ? "build:cli" : "build";
  const stages = [runStage("typecheck", "typecheck"), runStage("build", build)];
  const options: AuditOptions = {
    stages, json: values.json, signOff: values["sign-off"], checkout,
    isCheckoutClean: () => {
      if (!checkout.commit || checkout.changes !== "") return false;
      const current = readCheckout();
      return current.commit === checkout.commit && current.changes === "";
    },
  };
  for (const [name, audit] of audits) {
    if (phase !== undefined && name !== phase) continue;
    if (phase === undefined) console.log(`Running ${name} audit`);
    try {
      if (!await audit(options)) process.exitCode = 1;
    } catch (error) {
      console.error("FAIL", name, error);
      process.exitCode = 1;
    }
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  console.error(usage);
  process.exitCode = 1;
}
