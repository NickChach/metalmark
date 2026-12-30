import assert from "node:assert/strict";

// JSON.stringify silently turns a Map into {} and drops functions. Check before emission.
export function assertDetached(value: unknown, path = "report", ancestors = new Set<object>()) {
  if (value === undefined || value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") return assert.ok(Number.isFinite(value), path);
  assert.ok(typeof value === "object", path);
  assert.ok(!ancestors.has(value), path + " contains a cycle");
  const prototype = Object.getPrototypeOf(value);
  assert.ok(Array.isArray(value) || prototype === null || prototype === Object.prototype, path + " is not plain data");
  ancestors.add(value);
  for (const key of Reflect.ownKeys(value)) {
    assert.equal(typeof key, "string", path);
    const child = path + "." + String(key);
    const descriptor: PropertyDescriptor = Object.getOwnPropertyDescriptor(value, key)!;
    assert.ok("value" in descriptor, child + " is an accessor");
    assertDetached(descriptor.value, child, ancestors);
  }
  ancestors.delete(value);
}
