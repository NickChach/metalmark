#!/usr/bin/env node

import { inspectionReport, symbolReport } from "./reporting.ts";
import { UnknownSymbolIdError } from "./graph/dependency-traversal.ts";
import { callsCommand } from "./cli/calls-command.ts";
import { cyclesCommand } from "./cli/cycles-command.ts";
import { diffCommand } from "./cli/diff-command.ts";
import { experimentCommand } from "./cli/experiment-command.ts";
import { impactCommand } from "./cli/impact-command.ts";
import { testsCommand } from "./cli/tests-command.ts";
import { projectCommand, type ProjectCommand } from "./cli/project-command.ts";
import { visualiserCommand } from "./cli/visualiser-command.ts";
import { graphCommand } from "./cli/graph-command.ts";
import { inspectTypeScriptProject } from "./project/project-inspection.ts";
import { listTypeScriptSymbols } from "./analysis/symbols/typescript-symbols.ts";

const commands = new Map<string, ProjectCommand>([
  ["inspect", projectCommand(
    "Show the configuration and source files TypeScript loaded.",
    config => inspectionReport(inspectTypeScriptProject(config)),
  )],
  ["symbols", projectCommand(
    "List top-level symbols, scoped callables, class methods, and enum members.",
    config => symbolReport(listTypeScriptSymbols(config)),
  )],
  ["calls", callsCommand],
  ["graph", graphCommand],
  ["impact", impactCommand],
  ["tests", testsCommand],
  ["cycles", cyclesCommand],
  ["diff", diffCommand],
  ["experiment", experimentCommand],
  ["visualiser", visualiserCommand],
]);

function commandUsage(name: string, entry: ProjectCommand) {
  const options = entry.extraUsage?.replaceAll("--", "-") ?? "";
  return `metalmark -${name} [-project <tsconfig.json>] [-run-external-code]${options}`;
}

const usage = [
  "Usage:",
  ...Array.from(commands, ([name, entry]) => "  " + commandUsage(name, entry)),
  "  metalmark -help",
  "",
  "The project defaults to ./tsconfig.json. Bare commands and double-dash options also work.",
  "",
  "Use -run-external-code only for trusted projects. It permits configured content mappers to execute external programs.",
  ...Array.from(commands, ([name, { description }]) => `${name}  ${description}`),
].join("\n");

const [input, ...options] = process.argv.slice(2);
const command = input?.replace(/^-{1,2}/u, "");
const help = ["-h", "-help", "--help"];

try {
  if (input === undefined || (options.length === 0 && help.includes(input))) {
    console.log(usage);
  } else {
    const entry = commands.get(command);
    if (!entry) {
      throw new Error(`Unexpected command: ${command}\n\n${usage}`);
    }

    if (options.length === 1 && help.includes(options[0])) {
      console.log(commandUsage(command, entry) + "\n" + entry.description);
    } else {
      // Node's parseArgs expects long option names to begin with two dashes.
      const args = options.map(option => option.replace(/^-(?=[a-z])/u, "--"));
      const result = await entry.run(command, args);
      if (result) {
        if (result.exitCode !== undefined) process.exitCode = result.exitCode;
        console.log(JSON.stringify(result.report, null, 2));
      }
    }
  }
} catch (error) {
  if (error instanceof UnknownSymbolIdError) {
      console.error(`${error.message} Use the symbols command for symbol IDs or the graph command for all node IDs.`);
  } else {
    console.error(error instanceof Error ? error.message : error);
  }
  process.exitCode = 1;
}
