import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTempDirectory } from "../fixtures/temp-directory.ts";
import { serveDashboard } from "./phase-iii/browser-support.mjs";
import { commitBaseline, project } from "./phase-iii/project.ts";

using temp = createTempDirectory("fresh-install");
const cwd = join(temp.path, "shop");
const price = "function:prices.ts#price";
const total = "function:prices.ts#total";
const source = "export function price() { return 10; }\nexport function total() { return price(); }\n";

project(cwd, {
  "package.json": JSON.stringify({ name: "shop", private: true }),
  ".gitignore": "node_modules/\n",
  "prices.ts": source,
});
commitBaseline(cwd);
writeFileSync(join(cwd, "prices.ts"), source.replace("return 10", "return 12"));

// Run the normal prepack build, then let npm resolve the consumer's dependency tree.
const [pack] = JSON.parse(execFileSync("npm", ["pack", "--json", "--pack-destination", temp.path], {
  encoding: "utf8", stdio: ["ignore", "pipe", "inherit"],
}));
execFileSync("npm", ["install", "--no-save", "--no-audit", "--no-fund", join(temp.path, pack.filename)], {
  cwd, stdio: "inherit",
});
const installed = JSON.parse(readFileSync(join(cwd, "node_modules/metalmark/package.json"), "utf8"));
assert.equal(installed.version, pack.version);

// Invoke npm's local executable directly so a global command cannot mask a missing bin.
const cli = join(cwd, "node_modules/.bin/metalmark");
const impact = JSON.parse(execFileSync(cli, ["-impact", "-symbol", price, "-edge-kind", "CALLS"], {
  cwd, encoding: "utf8", timeout: 30_000,
}));
assert.deepEqual(impact.targetIds, [price]);
assert.deepEqual(impact.dependents.map(({ id, distance }) => [id, distance]), [[total, 1]]);
console.log(`Installed ${pack.id} and verified the caller of price().`);

const server = await serveDashboard(cli, cwd);
try {
  async function get(path) {
    const response = await fetch(server.url + path, { signal: AbortSignal.timeout(30_000) });
    assert.equal(response.status, 200, `${path} returned HTTP ${response.status}`);
    return response;
  }

  const html = await (await get("/")).text();
  assert.match(html, /<title>Metalmark<\/title>/);
  const graph = await (await get("/api/project")).json();
  assert.equal(graph.name, "shop");
  assert.ok(graph.edges.some(edge => edge.from === total && edge.kind === "CALLS" && edge.to === price));
  const comparison = await (await get("/api/comparison")).json();
  assert.ok("changes" in comparison, comparison.unavailable);
  assert.deepEqual(comparison.changes.map(({ id, status }) => [id, status]), [[price, "modified"]]);
  console.log("Verified the installed dashboard, project graph and Git comparison.");
} finally {
  await server.close();
}

// Simulate an install that omitted optional dependencies in this disposable project.
const compiler = `@typescript/typescript-${process.platform}-${process.arch}`;
renameSync(join(cwd, "node_modules", compiler), join(temp.path, "omitted-compiler"));
const missing = spawnSync(cli, ["-inspect"], { cwd, encoding: "utf8", timeout: 30_000 });
assert.equal(missing.status, 1, missing.error?.message ?? missing.stderr);
assert.equal(missing.stdout, "");
assert.ok(missing.stderr.includes(`Unable to resolve ${compiler}`), missing.stderr);
assert.match(missing.stderr, /--include=optional/);
console.log("Verified recovery instructions for a missing native TypeScript compiler.");
