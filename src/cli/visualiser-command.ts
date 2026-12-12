import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { requireProject, type ProjectCommand } from "./project-command.ts";

export const visualiserCommand: ProjectCommand = {
  description: "Explore a TypeScript project, including Git changes when available. Use -sample for a demo.",
  extraUsage: " [--sample] [--port <port>]",
  async run(command, args) {
    const { values } = parseArgs({
      args,
      options: {
        project: { type: "string" },
        sample: { type: "boolean" },
        port: { type: "string" },
      },
    });
    if (values.sample && values.project !== undefined) throw new Error("Specify either -sample or -project.");
    if (values.port !== undefined && (!/^\d+$/u.test(values.port) || Number(values.port) > 65535)) {
      throw new Error("-port must be an integer between 0 and 65535.");
    }

    // Resolve the user's config before starting Next in Metalmark's own visualiser directory.
    const project = values.sample ? "" : resolve(requireProject(command, values.project));
    if (project && !existsSync(project)) throw new Error(`Project configuration not found: ${project}`);
    const root = resolve(import.meta.dirname, "../..");
    const app = join(root, "visualiser");
    const next = join(app, "node_modules/next/dist/bin/next");
    if (!existsSync(next)) throw new Error(`Install the visualiser dependencies with npm ci --prefix "${app}".`);
    if (project && !existsSync(join(root, "dist/cli.js"))) throw new Error(`Build the CLI with npm run build in ${root}.`);

    const argv = [next, "dev", "--webpack", "--hostname", "127.0.0.1"];
    if (values.port !== undefined) argv.push("--port", values.port);
    const server = spawn(process.execPath, argv, {
      cwd: app, stdio: "inherit", env: { ...process.env, METALMARK_PROJECT: project },
    });
    const stop = () => server.kill("SIGTERM");
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      const [code, signal] = await once(server, "close");
      process.exitCode = code ?? (signal === "SIGINT" || signal === "SIGTERM" ? 0 : 1);
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
  },
};
