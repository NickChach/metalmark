import { join } from "node:path";
import { createFileSystemLayer, createFileSystemWithLib } from "typescript/fs";
import { expect, test } from "vitest";
import { projectFiles } from "../../src/project/project-files.ts";
import { createTempDirectory } from "../fixtures/temp-directory.ts";
import { writeFixtureFiles } from "../fixtures/write-fixture-files.ts";

test.each(["file", "directory", "full"] as const)("project reads respect %s visibility", mode => {
  using dir = createTempDirectory("project-files");
  writeFixtureFiles(dir.path, { "src/hidden.mdx": "disk", "visible.mdx": "disk", "empty.mdx": "disk" });
  const hidden = join(dir.path, "src/hidden.mdx");
  const visible = join(dir.path, "visible.mdx");
  const empty = join(dir.path, "empty.mdx");
  const layer = mode === "full"
    ? createFileSystemWithLib([[empty, ""]])
    : createFileSystemLayer([[empty, ""]], { removedPaths: [mode === "file" ? hidden : join(dir.path, "src")] });
  const files = projectFiles(dir.path, undefined, layer);
  const listed = [...files.paths(".mdx", () => true)];
  expect(listed.sort()).toEqual(mode === "full" ? [empty] : [empty, visible]);
  expect(files.fileExists(hidden)).toBe(false);
  expect(files.readFile(hidden)).toBeUndefined();
  expect(files.fileExists(visible)).toBe(mode !== "full");
  expect(files.readFile(visible)).toBe(mode === "full" ? undefined : "disk");
  expect(files.fileExists(empty)).toBe(true);
  expect(files.readFile(empty)).toBe("");
});
