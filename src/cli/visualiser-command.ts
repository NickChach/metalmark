import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { projectOptions, requireProject, type ProjectCommand } from "./project-command.ts";
import { serveDashboard } from "../dashboard/server.ts";

export const visualiserCommand: ProjectCommand = {
  description: "Explore a TypeScript project, including Git changes when available. Use -sample for a demo.",
  extraUsage: " [--sample] [--port <port>]",
  async run(command, args) {
    const { values } = parseArgs({
      args,
      options: {
        ...projectOptions,
        sample: { type: "boolean" },
        port: { type: "string" },
      },
    });
    if (values.sample && values.project !== undefined) throw new Error("Specify either -sample or -project.");
    if (values.port !== undefined && (!/^\d+$/u.test(values.port) || Number(values.port) > 65535)) {
      throw new Error("-port must be an integer between 0 and 65535.");
    }

    const request = values.sample ? undefined : requireProject(command, values);
    const project = request && { ...request, configFile: resolve(request.configFile) };
    if (project && !existsSync(project.configFile)) throw new Error(`Project configuration not found: ${project.configFile}`);
    const directory = join(import.meta.dirname, "../../dist/visualiser");
    await serveDashboard(directory, project, Number(values.port ?? 3000));
  },
};
