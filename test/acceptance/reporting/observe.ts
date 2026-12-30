// Run in a disposable CLI process. Observe the actual exports without prescribing converter names.
import { writeFileSync } from "node:fs";
import { mock } from "node:test";
import { assertDetached } from "./detached.ts";

const entry = new URL("../../../dist/reporting.js", import.meta.url);
const reporting = await import(entry.href);
const reports: string[] = [];
function observe(result: unknown) {
  assertDetached(result);
  reports.push(JSON.stringify(result, null, 2) + "\n");
}

const wrappers = Object.entries(reporting).map(([name, value]) => {
  if (typeof value !== "function") return [name, value];
  return [name, new Proxy(value, {
    apply(target, receiver, args) {
      const result = Reflect.apply(target, receiver, args);
      if (result instanceof Promise) return result.then(data => { observe(data); return data; });
      observe(result);
      return result;
    },
  })];
});
mock.module(entry, { exports: Object.fromEntries(wrappers) });
await import(new URL("../../../dist/cli.js", import.meta.url).href);
writeFileSync("observed.json", JSON.stringify(reports));
