import { isBuiltin } from "node:module";
import { dirname, resolve } from "node:path";
import { ModuleKind, type ResolvedModule } from "typescript/sync";
import type { CompilerRelationship } from "../file-relationships.ts";
import type { ImportEvidence } from "../../../graph/dependency-graph.ts";
import { escapeIdComponent, fileNode, relativeSourcePath, type FileNode } from "../../../graph/source-identity.ts";
import type { TypeScriptProjectContext } from "../../../project/typescript-project.ts";
import type { TypeScriptDeclarationIndex } from "../../symbols/typescript-declaration-index.ts";
import { compilerLocation } from "../../source-mapping/source-locations.ts";
import { collectImportSites } from "./import-sites.ts";

export interface PackageNode {
  id: string;
  kind: "package";
  name: string;
}

function packageName(specifier: string): string | undefined {
  return /^(?:@[\w.-]+\/)?[\w-][\w.-]*(?=\/|$)/u.exec(specifier)?.[0];
}

function resolvedPackageName(specifier: string, resolved: ResolvedModule): string | undefined {
  const requested = packageName(specifier);
  // Use the installed name even when a path mapping supplies a different specifier.
  const path = (resolved.originalPath ?? resolved.resolvedFileName).replaceAll("\\", "/");
  const boundary = "/node_modules/";
  const position = path.lastIndexOf(boundary);
  const installed = (position === -1 ? undefined : packageName(path.slice(position + boundary.length)))
    ?? resolved.packageId?.name;
  if (installed?.startsWith("@types/") && !requested?.startsWith("@types/")) {
    // Declaration packages stand in for the runtime package in dependency reports.
    const name = installed.slice("@types/".length);
    return name.includes("__") ? `@${name.replace("__", "/")}` : name;
  }
  return installed ?? requested;
}

export function collectTypeScriptImports(context: TypeScriptProjectContext, index: TypeScriptDeclarationIndex) {
  const projectDirectory = dirname(context.configPath);
  const { program } = context.project;
  const nodes = new Map<string, FileNode | PackageNode>();
  const relationships: CompilerRelationship[] = [];
  for (const { source, file } of index.sourceFiles()) {
    const importer = fileNode(file);
    for (const { syntax, specifierNode, kind, lookup } of collectImportSites(source, context)) {
      const specifier = specifierNode.text;
      const builtin = specifier.startsWith("node:") && isBuiltin(specifier);
      let resolved: ResolvedModule | undefined;
      if (!builtin) {
        if (lookup === "module-specifier") {
          resolved = program.getResolvedModuleFromModuleSpecifier(specifierNode);
        } else {
          // The compiler may not have cached resolutions for wrapped literals or require calls.
          const mode = lookup === "require-call" ? ModuleKind.CommonJS : ModuleKind.ESNext;
          resolved = program.getResolvedModule(source.fileName, specifier, mode)
            ?? context.resolveModule(specifier, dirname(source.fileName), mode);
        }
      }
      let target: FileNode | PackageNode;
      let resolution: ImportEvidence["resolution"] = "typescript";
      if (builtin || resolved?.isExternalLibraryImport) {
        const name = resolved ? resolvedPackageName(specifier, resolved) : specifier;
        if (!name) continue;
        target = { id: `package:${escapeIdComponent(name)}`, kind: "package", name };
        if (builtin) resolution = "node-builtin";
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
          file, ...compilerLocation(source, specifierNode, { syntax }),
          import: { specifier, kind, resolution },
        },
      });
    }
  }
  return { nodes: nodes.values(), relationships };
}
