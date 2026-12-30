import { queryCycles } from "../application.ts";
import { projectCommand } from "./project-command.ts";

export const cyclesCommand = projectCommand(
  "Find circular dependencies and the relationship kinds within each component.",
  queryCycles,
);
