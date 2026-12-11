import assert from "node:assert/strict";
import { test } from "node:test";
import { createTempDirectory } from "../../fixtures/temp-directory.ts";
import type { ImpactReport } from "../../cli/impact-report.ts";
import { command, project } from "./project.ts";

const id = (name: string) => "function:trace.ts#" + name;
const source = [
  "function leaf() {}",
  "function left() { leaf(); leaf(); }",
  "function right() { leaf(); }",
  "function middle() { left(); right(); }",
  "function outer() { middle(); }",
  "function shortcut() { middle(); leaf(); }",
  "function unrelated() {}",
].join("\n");

function impact(dir: string, name: string): ImpactReport {
  project(dir, { "trace.ts": source });
  return command(dir, "impact", ["--symbol", id(name)]);
}

test("impact / counts each reachable symbol once at its minimum reverse distance", () => {
  using dir = createTempDirectory("phase-iii-impact");
  const { targetIds, dependents } = impact(dir.path, "leaf");
  assert.deepEqual(targetIds, [id("leaf")]);
  assert.deepEqual(dependents.map(d => [d.id, d.distance]).sort(), [
    [id("left"), 1], [id("middle"), 2], [id("outer"), 3], [id("right"), 1], [id("shortcut"), 1],
  ]);
});

test("paths / explains each hop in order with the call sites from the source", () => {
  using dir = createTempDirectory("phase-iii-path");
  const { dependents } = impact(dir.path, "leaf");
  const path = dependents.find(d => d.id === id("outer"))?.path;
  assert.ok(path);
  // Both arms of the diamond are valid shortest explanations.
  const arm = path[1]?.to === id("right") ? "right" : "left";
  const hop = (from: string, to: string, line: number, columns: number[]) => ({
    from: id(from), to: id(to), kind: "CALLS",
    evidence: columns.map(column => ({ file: "trace.ts", line, column })),
  });
  assert.deepEqual(path, [
    hop("outer", "middle", 5, [20]),
    hop("middle", arm, 4, arm === "left" ? [21] : [29]),
    arm === "left" ? hop("left", "leaf", 2, [19, 27]) : hop("right", "leaf", 3, [20]),
  ]);
  assert.deepEqual(dependents.find(d => d.id === id("left"))?.path, [hop("left", "leaf", 2, [19, 27])]);
});

test("impact / isolated change has no dependents", () => {
  using dir = createTempDirectory("phase-iii-isolated");
  assert.deepEqual(impact(dir.path, "unrelated").dependents, []);
});
