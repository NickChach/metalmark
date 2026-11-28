#!/usr/bin/env node

const usage = `Usage: metalmark [--help]

Metalmark provides symbol-level change impact analysis for TypeScript projects.
The impact command is under development.`;

const args = process.argv.slice(2);

if (args.length === 0 || (args.length === 1 && ["-h", "--help"].includes(args[0]))) {
  console.log(usage);
} else {
  console.error(`Unexpected arguments: ${args.join(" ")}\n\n${usage}`);
  process.exitCode = 1;
}
