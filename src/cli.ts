#!/usr/bin/env node

import { parseArgs } from "node:util";
import { inspectTypeScriptProject } from "./typescript-project.ts";
import { listTypeScriptSymbols } from "./typescript-symbols.ts";

const usage = `Usage:
  metalmark inspect --project <tsconfig.json>
  metalmark symbols --project <tsconfig.json>
  metalmark --help

inspect  Show the configuration and source files TypeScript loaded.
symbols  List top-level functions, variables, classes, interfaces, and type aliases.`;

const [command, ...args] = process.argv.slice(2);

try {
  if (command === undefined || (args.length === 0 && ["-h", "--help"].includes(command))) {
    console.log(usage);
  } else if (command === "inspect" || command === "symbols") {
    const { values } = parseArgs({ args, options: { project: { type: "string" } } });
    if (!values.project) {
      throw new Error(`The ${command} command requires --project <tsconfig.json>.`);
    }

    const query = command === "inspect" ? inspectTypeScriptProject : listTypeScriptSymbols;
    console.log(JSON.stringify(query(values.project), null, 2));
  } else {
    throw new Error(`Unexpected command: ${command}\n\n${usage}`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
