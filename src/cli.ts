#!/usr/bin/env node

import { UnknownSymbolIdError } from "./dependency-traversal.ts";
import { impactCommand } from "./impact-command.ts";
import { projectCommand, type ProjectCommand } from "./project-command.ts";
import { resolveTypeScriptCalls } from "./typescript-calls.ts";
import { buildTypeScriptGraph } from "./typescript-graph.ts";
import { inspectTypeScriptProject } from "./typescript-project.ts";
import { listTypeScriptSymbols } from "./typescript-symbols.ts";

const commands = new Map<string, ProjectCommand>([
  ["inspect", projectCommand("Show the configuration and source files TypeScript loaded.", inspectTypeScriptProject)],
  ["symbols", projectCommand(
    "List top-level symbols, class methods, and enum members.",
    listTypeScriptSymbols,
  )],
  ["calls", projectCommand("Resolve calls and construction sites to local symbols.", resolveTypeScriptCalls)],
  ["graph", projectCommand(
    "Build the symbol dependency graph with source locations.",
    configFile => {
      const { configPath, diagnostics, nodes, edges, parameterSignatures } =
        buildTypeScriptGraph(configFile, { includeDiagnostics: true });
      return { configPath, diagnostics, nodes, edges, parameterSignatures };
    },
  )],
  ["impact", impactCommand],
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
