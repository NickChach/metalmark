import assert from "node:assert/strict";
import { cpSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import { writeFixtureFiles } from "../../fixtures/write-fixture-files.ts";
import { serveDashboard } from "../phase-iii/browser-support.mjs";
import { commitBaseline } from "../phase-iii/project.ts";
import { optIn, panel, project, root, valid } from "./project.ts";

// Exercise the built CLI and both real HTTP workers without requiring a Next.js build or Chromium.
function stage(dir) {
  cpSync(join(root, "dist"), join(dir, "dist"), { recursive: true, filter: path => path !== join(root, "dist/visualiser") });
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"), "dir");
  writeFixtureFiles(dir, { "package.json": '{"type":"module"}', "dist/visualiser/index.html": "<!doctype html>" });
  return join(dir, "dist/metalmark");
}

for (const enabled of [false, true]) {
  test("CM-UI / " + (enabled ? "workers inherit startup permission" : "requests cannot elevate startup permission"), async () => {
    using app = createTempDirectory("mapper-dashboard");
    using p = project();
    commitBaseline(p.dir);
    writeFileSync(join(p.dir, panel), valid);
    const server = await serveDashboard(stage(app.path), p.dir, ...(enabled ? [optIn] : []));
    try {
      const get = path => fetch(server.url + "/api/" + path, { signal: AbortSignal.timeout(30_000) });
      if (!enabled) {
        const response = await get("project?run-external-code=true");
        assert.ok([200, 400, 403, 404].includes(response.status));
        await response.arrayBuffer();
        assert.deepEqual(p.events(), []);
      }
      const current = await get("project");
      assert.equal(current.status, 200);
      const projectReport = await current.json();
      const comparison = await get("comparison");
      assert.equal(comparison.status, 200);
      const { diagnostics } = await comparison.json();
      if (enabled) {
        assert.deepEqual(projectReport.diagnostics, []);
        assert.deepEqual(diagnostics.head, []);
        assert.deepEqual(diagnostics.baseline.map(d => [d.file, d.code]), [[panel, "TS2322"]]);
        assert.ok(p.transforms().some(event => event.file === panel));
      } else {
        assert.deepEqual(p.events(), []);
        for (const entries of [projectReport.diagnostics, diagnostics.baseline, diagnostics.head]) {
          assert.ok(entries.some(d => /mapper/i.test(d.message) && /-run-external-code\b/.test(d.message)),
            "Worker must report incomplete coverage and the CLI flag");
        }
      }
    } finally {
      await server.close();
    }
  });
}
