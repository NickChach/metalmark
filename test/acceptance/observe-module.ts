import { mock } from "node:test";

export async function observe(module: string, record: (value: unknown) => void) {
  const entry = new URL("../../dist/" + module + ".js", import.meta.url);
  const exports = Object.entries(await import(entry.href)).map(([name, value]) => {
    if (typeof value !== "function") return [name, value];
    return [name, new Proxy(value, {
      apply(target, receiver, args) {
        const result = Reflect.apply(target, receiver, args);
        if (result instanceof Promise) return result.then(data => { record(data); return data; });
        record(result);
        return result;
      },
    })];
  });
  mock.module(entry, { exports: Object.fromEntries(exports) });
}
