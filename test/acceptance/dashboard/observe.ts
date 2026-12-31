// Node preloads this module in the HTTP process and each worker it starts.
import { appendFileSync } from "node:fs";
import { isMainThread } from "node:worker_threads";
import { observe } from "../observe-module.ts";

if (!isMainThread) {
  const reports = new Set<unknown>();
  await observe("reporting", value => reports.add(value));
  await observe("application", value => {
    const report = value && typeof value === "object" && "report" in value ? value.report : value;
    appendFileSync("worker.jsonl", JSON.stringify({ report, converted: reports.has(report) }) + "\n");
  });
}
