import { expect, test } from "vitest";
import { layoutImpactSymbols, minimumCanvasWidth } from "./impact-graph-layout";

test.each([1, 6, 100])("a row of %i dependents stays readable within the scrollable graph", count => {
  const change = { id: "change", name: "change", distance: 0, label: "Changed", changed: true };
  const callers = Array.from({ length: count }, (_, i) => ({ id: String(i), name: "caller" + i, distance: 1, label: "Direct", changed: false }));
  const rows = new Map([[0, [change]], [1, callers]]);
  const width = 320;
  const canvas = Math.max(width, minimumCanvasWidth(rows));
  const [root, ...nodes] = layoutImpactSymbols(rows, { width, height: 300 });
  expect(root.position.x + root.width / 2).toBeCloseTo(canvas / 2);
  expect(nodes).toHaveLength(count);
  let right = 0;
  for (const { position, width } of nodes) {
    expect(width).toBeGreaterThanOrEqual(130);
    expect(position.x).toBeGreaterThan(right);
    right = position.x + width;
  }
  expect(right).toBeLessThan(canvas);
});
