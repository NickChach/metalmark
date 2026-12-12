#!/usr/bin/env node

import { UnknownSymbolIdError } from "./graph/dependency-traversal.ts";
import { callsCommand } from "./cli/calls-command.ts";
import { cyclesCommand } from "./cli/cycles-command.ts";
import { diffCommand } from "./cli/diff-command.ts";
import { experimentCommand } from "./cli/experiment-command.ts";
import { impactCommand } from "./cli/impact-command.ts";
import { projectCommand, type ProjectCommand } from "./cli/project-command.ts";
import { visualiserCommand } from "./cli/visualiser-command.ts";
import { buildTypeScriptGraph } from "./analysis/graph/typescript-graph.ts";
import { inspectTypeScriptProject } from "./project/typescript-project.ts";
import { listTypeScriptSymbols } from "./analysis/symbols/typescript-symbols.ts";

const commands = new Map<string, ProjectCommand>([
  ["inspect", projectCommand("Show the configuration and source files TypeScript loaded.", inspectTypeScriptProject)],
  ["symbols", projectCommand(
    "List top-level symbols, class methods, and enum members.",
    listTypeScriptSymbols,
  )],
  ["calls", callsCommand],
  ["graph", projectCommand(
    "Build the symbol dependency graph with source locations.",
    configFile => {
      const { configPath, diagnostics, sourceFiles, nodes, edges, parameterSignatures } =
        buildTypeScriptGraph(configFile, { includeDiagnostics: true });
      return { configPath, diagnostics, sourceFiles, nodes, edges, parameterSignatures };
    },
  )],
  ["impact", impactCommand],
  ["cycles", cyclesCommand],
  ["diff", diffCommand],
  ["experiment", experimentCommand],
  ["visualiser", visualiserCommand],
]);

function commandUsage(name: string, entry: ProjectCommand) {
  const options = entry.extraUsage?.replaceAll("--", "-") ?? "";
  return `metalmark -${name} [-project <tsconfig.json>]${options}`;
}

const usage = [
  "Usage:",
  ...Array.from(commands, ([name, entry]) => "  " + commandUsage(name, entry)),
  "  metalmark -help",
  "",
  "The project defaults to ./tsconfig.json. Bare commands and double-dash options also work.",
  "",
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
