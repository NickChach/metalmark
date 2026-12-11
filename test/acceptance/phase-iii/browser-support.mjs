import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const root = fileURLToPath(new URL("../../../", import.meta.url));

export function prepareDashboard(dir) {
  // Isolate generated Next files and the component fixture from the developer's checkout.
  const app = join(dir, "visualiser");
  cpSync(join(root, "visualiser"), app, {
    recursive: true,
    filter: path => !["node_modules", ".next", "tsconfig.tsbuildinfo", ".env.local", ".env"].includes(basename(path)),
  });
  for (const entry of ["package.json", "package-lock.json", "tsconfig.json", "src", "dist"]) {
    cpSync(join(root, entry), join(dir, entry), { recursive: true });
  }
  for (const base of ["", "visualiser"]) {
    symlinkSync(join(root, base, "node_modules"), join(dir, base, "node_modules"), "dir");
  }
  const fixture = "test/acceptance/phase-iii/workspace-fixture.tsx";
  cpSync(join(root, fixture), join(dir, fixture));
  const route = join(app, "app", "acceptance");
  mkdirSync(route);
  writeFileSync(join(route, "page.tsx"), 'export { default } from "../../../test/acceptance/phase-iii/workspace-fixture";\n');
  mkdirSync(join(route, "wide"));
  writeFileSync(join(route, "wide", "page.tsx"),
    'export { WideFixture as default } from "../../../../test/acceptance/phase-iii/workspace-fixture";\n');
  return app;
}

export async function serveDashboard(app, project) {
  const child = spawn(process.execPath, [
    join(app, "node_modules/next/dist/bin/next"), "dev", "--webpack", "-H", "127.0.0.1", "-p", "0",
  ], {
    cwd: app, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", METALMARK_PROJECT: project,
      NEXT_FONT_GOOGLE_MOCKED_RESPONSES: fileURLToPath(new URL("./font-response.cjs", import.meta.url)) },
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
