#!/usr/bin/env node

import { UnknownSymbolIdError } from "./graph/dependency-traversal.ts";
import { callsCommand } from "./cli/calls-command.ts";
import { cyclesCommand } from "./cli/cycles-command.ts";
import { diffCommand } from "./cli/diff-command.ts";
import { experimentCommand } from "./cli/experiment-command.ts";
import { impactCommand } from "./cli/impact-command.ts";
import { projectCommand, type ProjectCommand } from "./cli/project-command.ts";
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
      const { configPath, diagnostics, nodes, edges, parameterSignatures } =
        buildTypeScriptGraph(configFile, { includeDiagnostics: true });
      return { configPath, diagnostics, nodes, edges, parameterSignatures };
    },
  )],
  ["impact", impactCommand],
  ["cycles", cyclesCommand],
  ["diff", diffCommand],
  ["experiment", experimentCommand],
]);

const usage = [
  "Usage:",
  ...Array.from(commands, ([name, { extraUsage }]) => `  metalmark ${name} --project <tsconfig.json>${extraUsage ?? ""}`),
  "  metalmark --help",
  "",
  ...Array.from(commands, ([name, { description }]) => `${name}  ${description}`),
].join("\n");

const [command, ...args] = process.argv.slice(2);

try {
  if (command === undefined || (args.length === 0 && ["-h", "--help"].includes(command))) {
    console.log(usage);
  } else {
    const entry = commands.get(command);
    if (!entry) {
      throw new Error(`Unexpected command: ${command}\n\n${usage}`);
    }

    const { report, exitCode } = entry.run(command, args);
    if (exitCode !== undefined) process.exitCode = exitCode;
    console.log(JSON.stringify(report, null, 2));
  }
} catch (error) {
  if (error instanceof UnknownSymbolIdError) {
      console.error(`${error.message} Use the symbols command for symbol IDs or the graph command for all node IDs.`);
  } else {
    console.error(error instanceof Error ? error.message : error);
  }
  process.exitCode = 1;
}
