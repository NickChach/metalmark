#!/usr/bin/env node

import { parseArgs } from "node:util";
import { findDependents, UnknownSymbolIdError } from "./dependency-traversal.ts";
import { resolveTypeScriptCalls } from "./typescript-calls.ts";
import { buildTypeScriptGraph } from "./typescript-graph.ts";
import { inspectTypeScriptProject } from "./typescript-project.ts";
import { listTypeScriptSymbols } from "./typescript-symbols.ts";

interface ProjectCommand {
  description: string;
  extraUsage?: string;
  run: (command: string, args: string[]) => unknown;
}

function requireProject(command: string, configFile: string | undefined): string {
  if (!configFile) throw new Error(`The ${command} command requires --project <tsconfig.json>.`);
  return configFile;
}

function projectCommand(description: string, query: (configFile: string) => unknown): ProjectCommand {
  return {
    description,
    run(command, args) {
      const { values } = parseArgs({ args, options: { project: { type: "string" } } });
      return query(requireProject(command, values.project));
    },
  };
}

const commands = new Map<string, ProjectCommand>([
  ["inspect", projectCommand("Show the configuration and source files TypeScript loaded.", inspectTypeScriptProject)],
  ["symbols", projectCommand(
    "List top-level functions, variables, classes, interfaces, type aliases, enums, and enum members.",
    listTypeScriptSymbols,
  )],
  ["calls", projectCommand("Resolve direct calls from top-level functions and variable initializers.", resolveTypeScriptCalls)],
  ["graph", projectCommand(
    "Build the symbol dependency graph with source locations.",
    configFile => {
      const { configPath, nodes, edges } = buildTypeScriptGraph(configFile);
      return { configPath, nodes, edges };
    },
  )],
  ["impact", {
    description: "Find direct and transitive dependents of the selected symbols.",
    extraUsage: " --symbol <id> [--symbol <id> ...] [--max-depth <n>]",
    run(command, args) {
      const { values } = parseArgs({
        args,
        options: {
          project: { type: "string" },
          symbol: { type: "string", multiple: true },
          "max-depth": { type: "string" },
        },
      });
      const configFile = requireProject(command, values.project);
      if (!values.symbol?.length) throw new Error("The impact command requires --symbol <id>.");

      const depth = values["max-depth"];
      if (depth !== undefined && !/^\d+$/u.test(depth)) {
        throw new Error("--max-depth must be a non-negative safe integer.");
      }
      const maxDepth = depth === undefined ? undefined : Number(depth);
      const graph = buildTypeScriptGraph(configFile);
      return { configPath: graph.configPath, ...findDependents(graph, values.symbol, maxDepth) };
    },
  }],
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

    console.log(JSON.stringify(entry.run(command, args), null, 2));
  }
} catch (error) {
  if (error instanceof UnknownSymbolIdError) {
    console.error(`${error.message} Use the symbols command to list IDs.`);
  } else {
    console.error(error instanceof Error ? error.message : error);
  }
  process.exitCode = 1;
}
