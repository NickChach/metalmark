import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const root = fileURLToPath(new URL("../../../", import.meta.url));

function checkDashboardNotices(app) {
  const notices = readFileSync(join(app, "THIRD_PARTY_NOTICES.txt"), "utf8").replaceAll("\r\n", "\n");
  // Compare the packed notices with the actual client libraries, including Next's vendored copies.
  for (const file of [
    "next/license.md", "classcat/LICENSE.md", "zustand/LICENSE", "@swc/helpers/LICENSE",
    "@xyflow/react/LICENSE", "@xyflow/system/LICENSE",
    "d3-color/LICENSE", "d3-dispatch/LICENSE", "d3-drag/LICENSE", "d3-ease/LICENSE", "d3-interpolate/LICENSE",
    "d3-selection/LICENSE", "d3-timer/LICENSE", "d3-transition/LICENSE", "d3-zoom/LICENSE",
    "next/dist/compiled/process/LICENSE", "next/dist/compiled/react/LICENSE", "next/dist/compiled/react-dom/LICENSE",
    "next/dist/compiled/react-server-dom-turbopack/LICENSE", "next/dist/compiled/scheduler/LICENSE",
  ]) {
    const text = readFileSync(join(root, "visualiser/node_modules", file), "utf8").replaceAll("\r\n", "\n").trimEnd();
    assert.ok(notices.includes(text), `Missing or outdated notice for ${file}`);
  }
  // The prebuilt polyfills and downloaded web fonts have no separate local licence files.
  for (const attribution of [
    "Denis Pushkarev", "GitHub, Inc.", "Sindre Sorhus",
    "The M+ FONTS Project Authors", "The Goldman Project Authors",
    "SIL OPEN FONT LICENSE Version 1.1", "OTHER DEALINGS IN THE FONT SOFTWARE.",
  ]) {
    assert.ok(notices.includes(attribution), `Missing notice for ${attribution}`);
  }
}

export function packDashboard(dir) {
  // The audit has already done the production build. Exercise the exact npm file selection.
  const [pack] = JSON.parse(execFileSync("npm", [
    "pack", "--ignore-scripts", "--json", "--pack-destination", dir,
  ], { cwd: root, encoding: "utf8" }));
  const files = pack.files.map(file => file.path);
  for (const path of ["dist/metalmark", "dist/dashboard/report-worker.js", "dist/visualiser/index.html"]) {
    assert.ok(files.includes(path), `Missing ${path}`);
  }
  assert.ok(files.some(path => path.endsWith(".woff2")));
  assert.ok(files.every(path => !/^(?:test|src|visualiser|node_modules)\//.test(path)));
  const app = join(dir, "node_modules", "metalmark");
  mkdirSync(app, { recursive: true });
  execFileSync("tar", ["-xzf", join(dir, pack.filename), "-C", app, "--strip-components=1"]);
  checkDashboardNotices(app);
  const manifest = JSON.parse(readFileSync(join(app, "package.json"), "utf8"));
  // Reuse only the declared production dependencies, without access to the Next app.
  for (const name of Object.keys(manifest.dependencies)) {
    const link = join(dir, "node_modules", name);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(join(root, "node_modules", name), link, "junction");
  }
  return join(app, manifest.bin.metalmark);
}

export async function serveDashboard(cli, cwd, ...options) {
  const child = spawn(cli, ["-visualiser", "-port", "0", ...options], {
    cwd, stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", chunk => { log = (log + chunk).slice(-16000); });
  }
  // Attach before awaiting readiness, including the case where the CLI fails to spawn.
  const exited = once(child, "close");
  try {
    for (let attempt = 0; attempt < 300; attempt++) {
      if (child.exitCode !== null || child.signalCode !== null) break;
      const url = log.match(/http:\/\/127\.0\.0\.1:\d+/u)?.[0];
      if (url) return { url, async close() { child.kill(); await exited; } };
      await Promise.race([delay(100), exited]);
    }
    throw new Error("Local dashboard failed to start.\n" + log);
  } catch (error) {
    child.kill();
    await exited;
    throw error;
  }
}
