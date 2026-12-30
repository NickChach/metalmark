// Run inside a fresh CLI process. Wrap Reporting before Application loads its imports.
import { writeFileSync } from "node:fs";
import { mock } from "node:test";

const reporting = new Set<unknown>();
const delegated: string[] = [];
async function observe(module: string, record: (value: unknown) => void) {
  const entry = new URL("../../../dist/" + module + ".js", import.meta.url);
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

await observe("reporting", value => reporting.add(value));
await observe("application", value => {
  const report = value && typeof value === "object" && "report" in value ? value.report : value;
  if (reporting.has(report)) delegated.push(JSON.stringify(report, null, 2) + "\n");
});
await import(new URL("../../../dist/cli.js", import.meta.url).href);
writeFileSync("delegated.json", JSON.stringify(delegated));
