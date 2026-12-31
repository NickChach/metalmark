import assert from "node:assert/strict";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const { serveDashboard } = await import(new URL("../../../dist/dashboard/server.js", import.meta.url).href);
const project = process.argv[2] === "sample" ? undefined : {
  configFile: join(process.cwd(), "tsconfig.json"), runExternalCode: false,
};
writeFileSync("index.html", "<title>Dashboard fixture</title>");
await using server = await serveDashboard(process.cwd(), project, 0);
const address = server.address();
assert.ok(address && typeof address !== "string");
for (const resource of ["project", "comparison"]) {
  const response = await fetch(`http://127.0.0.1:${address.port}/api/${resource}`, { signal: AbortSignal.timeout(30_000) });
  const missing = !project && resource === "comparison";
  assert.equal(response.status, missing ? 404 : 200, resource);
  if (!missing) assert.match(response.headers.get("content-type") ?? "", /^application\/json\b/);
  const body = await response.text();
  if (existsSync("worker.jsonl")) renameSync("worker.jsonl", resource + ".jsonl");
  if (missing) assert.equal(body, "");
  else writeFileSync(resource + ".json", body);
}
