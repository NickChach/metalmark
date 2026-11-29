#!/usr/bin/env node

import { parseArgs } from "node:util";
import { dependencyKinds } from "./dependency-graph.ts";
import { findDependents, findDependentsByTarget, UnknownSymbolIdError } from "./dependency-traversal.ts";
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
  ["impact", {
    description: "Find direct and transitive dependents of selected symbols, files, or packages.",
    extraUsage: " --symbol <id> [--symbol <id> ...] [--max-depth <n>] [--edge-kind <kind> ...] [--per-target] [--no-paths]",
    run(command, args) {
      const { values } = parseArgs({
        args,
        options: {
          project: { type: "string" },
          symbol: { type: "string", multiple: true },
          "max-depth": { type: "string" },
          "edge-kind": { type: "string", multiple: true },
          "per-target": { type: "boolean" },
          "no-paths": { type: "boolean" },
        },
      });
      const configFile = requireProject(command, values.project);
      if (!values.symbol?.length) throw new Error("The impact command requires --symbol <id>.");

      const depth = values["max-depth"];
      const maxDepth = depth === undefined ? undefined : Number(depth);
      if (depth !== undefined && (!/^\d+$/u.test(depth) || !Number.isSafeInteger(maxDepth))) {
        throw new Error("--max-depth must be a non-negative safe integer.");
      }
      const edgeKinds = values["edge-kind"]?.map(value => {
        const kind = dependencyKinds.find(kind => kind === value);
        if (!kind) throw new Error(`Unknown edge kind "${value}". Expected one of ${dependencyKinds.join(", ")}.`);
        return kind;
      });
      const options = {
        edgeKinds: edgeKinds && new Set(edgeKinds),
        includePaths: !values["no-paths"],
      };

      const graph = buildTypeScriptGraph(configFile, { includeDiagnostics: true, includeParameterSignatures: false });
      const findImpact = values["per-target"] ? findDependentsByTarget : findDependents;
      const metadata = { configPath: graph.configPath, diagnostics: graph.diagnostics };
      try {
        return {
          ...metadata,
          ...(options.edgeKinds && { edgeKinds: [...options.edgeKinds].sort() }),
          ...findImpact(graph, values.symbol, maxDepth, options),
        };
      } catch (error) {
        if (!(error instanceof UnknownSymbolIdError) || !graph.diagnostics) throw error;
        process.exitCode = 1;
        return {
          ...metadata,
          error: { code: "UNKNOWN_SYMBOL_ID", symbolId: error.id, message: error.message },
        };
      }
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
      console.error(`${error.message} Use the symbols command for symbol IDs or the graph command for all node IDs.`);
  } else {
    console.error(error instanceof Error ? error.message : error);
  }
  process.exitCode = 1;
}
