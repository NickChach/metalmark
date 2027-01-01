import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { observe } from "./fixtures.ts";

for (const name of ["typescript", "mdx", "vue", "electron", "mixed"] as const) {
  test(name + " preserves graph and calls reports", () => {
    const expected = readFileSync(new URL("./expected/" + name + ".json", import.meta.url), "utf8");
    assert.deepEqual(observe(name), JSON.parse(expected));
  });
}
