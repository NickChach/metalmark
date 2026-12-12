import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdtempDisposableSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = join(root, "dist");

function buildCli(output) {
  execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "-p", "tsconfig.json", "--outDir", output], {
    cwd: root, stdio: "inherit",
  });
  const executable = join(output, "metalmark");
  writeFileSync(executable, '#!/usr/bin/env node\nimport "./cli.js";\n');
  chmodSync(executable, 0o755);
}

if (process.argv.includes("--with-visualiser")) {
  // Stage a clean distribution so failed builds leave the linked CLI usable.
  using stage = mkdtempDisposableSync(join(root, ".metalmark-build-"));
  buildCli(stage.path);
  for (const asset of ["index.html", "favicon.ico", "_next/static"]) {
    cpSync(join(root, "visualiser/out", asset), join(stage.path, "visualiser", asset), { recursive: true });
  }
  rmSync(dist, { recursive: true, force: true });
  renameSync(stage.path, dist);
} else {
  buildCli(dist);
}
