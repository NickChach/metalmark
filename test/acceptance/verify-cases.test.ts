import { expect, test } from "vitest";
import { verifyCases } from "./verify-cases.ts";

const item = { suite: "graph", name: "same name" };
const success = { ...item, status: "passed" };

test("evidence distinguishes suites and rejects missing and unexpected results", () => {
  const other = { ...success, suite: "paths" };
  expect(verifyCases([item], [other]).failures).toEqual([
    "graph / same name is missing", "Unregistered case paths / same name",
  ]);
  expect(verifyCases([item, other], [other, success]).failures).toEqual([]);
});

test("duplicate requirements and duplicate observations each invalidate passing evidence", () => {
  const requiredTwice = verifyCases([item, item], [success]);
  expect(requiredTwice.failures).toEqual(["Duplicate requirement graph / same name"]);
  expect(requiredTwice.passed(item.suite, item.name)).toBe(false);
  const observedTwice = verifyCases([item], [success, success]);
  expect(observedTwice.failures).toEqual(["Duplicate results for graph / same name"]);
  expect(observedTwice.passed(item.suite, item.name)).toBe(false);
});

test.each(["skipped", "todo", "failed"])("%s evidence cannot satisfy a claim", status => {
  const checked = verifyCases([item], [{ ...item, status }]);
  expect(checked.failures).toEqual(["graph / same name is " + status]);
  expect(checked.passed(item.suite, item.name)).toBe(false);
});
