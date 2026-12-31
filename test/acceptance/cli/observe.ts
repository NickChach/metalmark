// Run inside a fresh CLI process. Wrap Reporting before Application loads its imports.
import { writeFileSync } from "node:fs";
import { observe } from "../observe-module.ts";

const reporting = new Set<unknown>();
const delegated: string[] = [];

await observe("reporting", value => reporting.add(value));
await observe("application", value => {
  const report = value && typeof value === "object" && "report" in value ? value.report : value;
  if (reporting.has(report)) delegated.push(JSON.stringify(report, null, 2) + "\n");
});
await import(new URL("../../../dist/cli.js", import.meta.url).href);
writeFileSync("delegated.json", JSON.stringify(delegated));
