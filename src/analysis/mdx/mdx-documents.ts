import { dirname } from "node:path";
import { fileNode, relativeSourcePath } from "../../graph/source-identity.ts";
import type { TypeScriptProjectContext } from "../../project/typescript-project.ts";
import type { ProjectDiagnostic } from "../../project/typescript-project-diagnostics.ts";
import { discoverMdx } from "./mdx-discovery.ts";
import { projectMdx } from "./mdx-projection.ts";

export function collectMdxDocuments(context: TypeScriptProjectContext) {
  const directory = dirname(context.configPath);
  const diagnostics: ProjectDiagnostic[] = [];
  const nodes = [];
  const projections = [];
  for (const { path, text, projectedPath, collision } of discoverMdx(context)) {
    const file = relativeSourcePath(directory, path);
    nodes.push(fileNode(file));
    if (collision) {
      diagnostics.push({
        code: "MDX_PROJECTION_COLLISION", severity: "warning", file,
        message: `MDX analysis could not use ${relativeSourcePath(directory, projectedPath)} because that path already exists.`,
      });
      continue;
    }
    try {
      projections.push({ ...projectMdx(text), file, path, projectedPath, projectedFile: relativeSourcePath(directory, projectedPath) });
    } catch (error) {
      if (!(error instanceof Error) || error.constructor.name !== "VFileMessage") throw error;
      const { place, ruleId } = error as Error & {
        place?: { start?: { line: number; column: number }; line?: number; column?: number };
        ruleId?: string;
      };
      // The parser puts the opening tag's location in the message when it hits EOF.
      const location = ruleId === "end-tag-mismatch" ? /\((\d+):(\d+)-\d+:\d+\)/u.exec(error.message) : null;
      const line = place?.start?.line ?? place?.line ?? (location ? Number(location[1]) : undefined);
      const column = place?.start?.column ?? place?.column ?? (location ? Number(location[2]) : undefined);
      diagnostics.push({ code: "MDX_PARSE_ERROR", severity: "error", file, message: error.message, line, column });
    }
  }
  return { nodes, projections, diagnostics };
}

export type MdxProjection = ReturnType<typeof collectMdxDocuments>["projections"][number];
