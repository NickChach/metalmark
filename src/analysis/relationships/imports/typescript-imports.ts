import { dirname, resolve } from "node:path";
import { ModuleKind, type ResolvedModule } from "typescript/sync";
import type { DependencyRelationship, ImportEvidence } from "../../../graph/dependency-graph.ts";
import { escapeIdComponent, fileNode, relativeSourcePath, type FileNode } from "../../../graph/source-identity.ts";
import type { TypeScriptProjectContext } from "../../../project/typescript-project.ts";
import type { TypeScriptDeclarationIndex } from "../../symbols/typescript-declaration-index.ts";
import { sourceLocation } from "../../syntax/typescript-ast.ts";
import { collectImportSites } from "./import-sites.ts";

interface PackageNode {
  id: string;
  kind: "package";
  name: string;
}

function packageName(specifier: string): string | undefined {
  return /^(?:@[\w.-]+\/)?[\w-][\w.-]*(?=\/|$)/u.exec(specifier)?.[0];
}

function resolvedPackageName(specifier: string, resolved: ResolvedModule): string | undefined {
  const requested = packageName(specifier);
  if (resolved.packageId) return requested ?? resolved.packageId.name;

  // Path mappings can resolve to node_modules without a package ID.
  const path = (resolved.originalPath ?? resolved.resolvedFileName).replaceAll("\\", "/");
  const boundary = "/node_modules/";
  const position = path.lastIndexOf(boundary);
  return (position === -1 ? undefined : packageName(path.slice(position + boundary.length))) ?? requested;
}

export function collectTypeScriptImports(context: TypeScriptProjectContext, index: TypeScriptDeclarationIndex) {
  const projectDirectory = dirname(context.configPath);
  const { program } = context.project;
  const nodes = new Map<string, FileNode | PackageNode>();
  const relationships: DependencyRelationship[] = [];
  for (const { source, file } of index.sourceFiles()) {
    const importer = fileNode(file);
    for (const { specifierNode, kind, lookup } of collectImportSites(source, context)) {
      const specifier = specifierNode.text;
      const resolved = lookup === "require-call"
        ? program.getResolvedModule(source.fileName, specifier, ModuleKind.CommonJS)
          ?? context.resolveRequire(specifier, dirname(source.fileName))
        : program.getResolvedModuleFromModuleSpecifier(specifierNode);
      let target: FileNode | PackageNode;
      let resolution: ImportEvidence["resolution"] = "typescript";
      if (resolved?.isExternalLibraryImport) {
        const name = resolvedPackageName(specifier, resolved);
        if (!name) continue;
        target = { id: `package:${escapeIdComponent(name)}`, kind: "package", name };
      } else if (resolved?.resolvedFileName) {
        target = fileNode(relativeSourcePath(projectDirectory, resolved.resolvedFileName));
      } else if (specifier.startsWith("./") || specifier.startsWith("../")) {
        // Bundlers can load literal assets that TypeScript leaves unresolved, such as CSS.
        target = fileNode(relativeSourcePath(projectDirectory, resolve(dirname(source.fileName), specifier)));
        resolution = "relative-path";
      } else {
        continue;
      }

      nodes.set(importer.id, importer);
      nodes.set(target.id, target);
      relationships.push({
        from: importer.id,
        kind: "IMPORTS",
        to: target.id,
        evidence: {
          file, ...sourceLocation(source, specifierNode),
          import: { specifier, kind, resolution },
        },
      });
    }
  }
  return { nodes: nodes.values(), relationships };
}
