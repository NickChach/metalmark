#!/usr/bin/env node

import { parseArgs } from "node:util";
import { resolveTypeScriptCalls } from "./typescript-calls.ts";
import { buildTypeScriptGraph } from "./typescript-graph.ts";
import { inspectTypeScriptProject } from "./typescript-project.ts";
import { listTypeScriptSymbols } from "./typescript-symbols.ts";

interface ProjectCommand {
  description: string;
  query: (configFile: string) => unknown;
}

const commands = new Map<string, ProjectCommand>([
  ["inspect", {
    description: "Show the configuration and source files TypeScript loaded.",
    query: inspectTypeScriptProject,
  }],
  ["symbols", {
    description: "List top-level functions, variables, classes, interfaces, and type aliases.",
    query: listTypeScriptSymbols,
  }],
  ["calls", {
    description: "Resolve direct calls between named top-level functions.",
    query: resolveTypeScriptCalls,
  }],
  ["graph", {
    description: "Build the symbol dependency graph with call-site evidence.",
    query(configFile) {
      const { configPath, nodes, edges } = buildTypeScriptGraph(configFile);
      return { configPath, nodes, edges };
    },
  }],
]);

const usage = [
  "Usage:",
  ...Array.from(commands.keys(), name => `  metalmark ${name} --project <tsconfig.json>`),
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

    const { values } = parseArgs({ args, options: { project: { type: "string" } } });
    if (!values.project) {
      throw new Error(`The ${command} command requires --project <tsconfig.json>.`);
    }

    console.log(JSON.stringify(entry.query(values.project), null, 2));
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
