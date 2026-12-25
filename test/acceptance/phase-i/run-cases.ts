import { fileURLToPath } from "node:url";
import { cliInputCases } from "./cli-input.ts";
import { constructorCase } from "./constructors.ts";
import { depthOneCases } from "./depth-one.ts";
import { electronCases } from "./electron.ts";
import { unresolvedCases } from "./unresolved.ts";
import { mdxCase } from "./mdx.ts";

const cli = fileURLToPath(new URL("../../../dist/metalmark", import.meta.url));
const cases = [...depthOneCases(cli), constructorCase(cli), mdxCase(cli), ...electronCases(cli), ...cliInputCases(cli), ...unresolvedCases(cli)];
const results = cases.map(({ name, run }) => {
  try {
    run();
    return { name, status: "passed" };
  } catch (error) {
    return { name, status: "failed", error: error instanceof Error ? error.stack : String(error) };
  }
});
console.log(JSON.stringify(results));
if (results.some(({ status }) => status !== "passed")) process.exitCode = 1;
