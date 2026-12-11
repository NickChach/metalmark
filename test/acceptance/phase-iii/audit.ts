import { basename, join } from "node:path";
import { run } from "node:test";
import { fileURLToPath } from "node:url";
import { requiredCases } from "./contract.ts";

const directory = fileURLToPath(new URL(".", import.meta.url));
const files = Object.keys(requiredCases).map(file => join(directory, file));
const remaining = new Set(Object.entries(requiredCases).flatMap(([file, names]) => names.map(name => file + " / " + name)));
const total = remaining.size;
let passed = 0;
for await (const event of run({ files, isolation: "none" })) {
  if (event.type !== "test:pass" && event.type !== "test:fail") continue;
  const { name, file, details, skip, todo } = event.data;
  if (event.type === "test:fail") {
    console.error("FAIL", name, String(event.data.details.error.cause ?? event.data.details.error));
    process.exitCode = 1;
  }
  if (details.type === "suite") continue;
  const id = basename(file ?? "") + " / " + name;
  if (!remaining.delete(id)) {
    console.error("Unexpected or duplicate case", id);
    process.exitCode = 1;
  } else if (skip || todo) {
    console.error("Required case skipped", id);
    process.exitCode = 1;
  } else if (event.type === "test:pass") {
    console.log("PASS", name);
    passed++;
  }
}
for (const missing of remaining) {
  console.error("Missing required case", missing);
  process.exitCode = 1;
}
console.log(passed + "/" + total + " required Phase III cases passed.");
