import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { nodeCases } from "../node-cases.ts";
import { verifyCases } from "../verify-cases.ts";
import { requiredCases } from "./contract.ts";

const directory = fileURLToPath(new URL(".", import.meta.url));
const files = Object.keys(requiredCases).map(file => join(directory, file));
const requirements = Object.entries(requiredCases).flatMap(([suite, names]) => names.map(name => ({ suite, name })));
const observed = [];
const suiteFailures: string[] = [];
for await (const result of nodeCases(files, message => suiteFailures.push(message))) {
  observed.push(result);
  if (result.error) console.error("FAIL", result.name, result.error);
  else if (result.status === "passed") console.log("PASS", result.name);
}
const { cases, failures } = verifyCases(requirements, observed);
for (const failure of [...suiteFailures, ...failures]) console.error(failure);
if (suiteFailures.length || failures.length) process.exitCode = 1;
console.log(cases.filter(item => item.status === "passed").length + "/" + cases.length + " required Phase III cases passed.");
