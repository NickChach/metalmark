import { spawnSync } from "node:child_process";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

test("impact --per-target prints a JSON report for each requested symbol", async () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "metalmark-cli-"));
  const configPath = join(fixture.path, "tsconfig.json");
  writeFileSync(configPath, '{ "files": ["store.ts"] }');
  writeFileSync(join(fixture.path, "store.ts"), [
    "function price() {}",
    "function tax() {}",
    "function checkout() { price(); tax(); }",
    "function invoice() { tax(); }",
  ].join("\n"));

  const price = "function:store.ts#price";
  const tax = "function:store.ts#tax";
  const checkout = "function:store.ts#checkout";
  const invoice = "function:store.ts#invoice";
  const cliPath = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const outputPath = join(fixture.path, "impact-output.txt");
  await using outputFile = await open(outputPath, "w");
  const result = spawnSync(process.execPath, [
    cliPath, "impact", "--project", "tsconfig.json",
    "--symbol", tax, "--symbol", price, "--per-target", "--no-paths",
  ], {
    cwd: fixture.path,
    stdio: ["ignore", outputFile.fd, outputFile.fd],
    timeout: 10_000,
  });

  const output = readFileSync(outputPath, "utf8");
  expect(result.error).toBeUndefined();
  expect(result.status, output).toBe(0);
  expect(JSON.parse(output)).toEqual({
    configPath,
    targetIds: [price, tax],
    byTarget: [
      { targetId: price, dependents: [{ id: checkout, distance: 1, targetId: price }] },
      { targetId: tax, dependents: [
        { id: checkout, distance: 1, targetId: tax },
        { id: invoice, distance: 1, targetId: tax },
      ] },
    ],
  });
});
