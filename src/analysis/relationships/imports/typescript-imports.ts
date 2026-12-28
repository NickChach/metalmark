import { isBuiltin } from "node:module";
import { dirname, resolve } from "node:path";
import type { Node } from "typescript/ast";
import { ModuleKind, type ResolvedModule } from "typescript/sync";
import { enclosingDeclaration, type UnresolvedRelationship } from "../../graph/unresolved.ts";
import type { CompilerRelationship } from "../file-relationships.ts";
import { escapeIdComponent, fileNode, relativeSourcePath, type FileNode } from "../../../graph/source-identity.ts";
import type { TypeScriptProjectContext } from "../../../project/typescript-project.ts";
import type { TypeScriptDeclarationIndex } from "../../symbols/typescript-declaration-index.ts";
import { compilerLocation } from "../../source-mapping/source-locations.ts";
import { resolveLiteralModule } from "../../syntax/typescript-imports.ts";
import { collectImportSites } from "./import-sites.ts";

export interface PackageNode {
  id: string;
  kind: "package";
  name: string;
}

function packageName(specifier: string): string | undefined {
  return /^(?:@[\w.-]+\/)?[\w-][\w.-]*(?=\/|$)/u.exec(specifier)?.[0];
}

export function installedPackageName(file: string) {
  const path = file.replaceAll("\\", "/");
  const boundary = "/node_modules/";
  const position = path.lastIndexOf(boundary);
  return position === -1 ? undefined : packageName(path.slice(position + boundary.length));
}

export function resolvedPackageName(specifier: string, resolved: ResolvedModule): string | undefined {
  const requested = packageName(specifier);
  // Use the installed name even when a path mapping supplies a different specifier.
  const installed = installedPackageName(resolved.originalPath ?? resolved.resolvedFileName) ?? resolved.packageId?.name;
  if (installed?.startsWith("@types/") && !requested?.startsWith("@types/")) {
    // Declaration packages stand in for the runtime package in dependency reports.
    const name = installed.slice("@types/".length);
    return name.includes("__") ? `@${name.replace("__", "/")}` : name;
  }
  return installed ?? requested;
}

/** Classify a literal using the caller's compiler view and the original source path. */
export function importTarget(
  directory: string, sourcePath: string, specifier: string, lookup: () => ResolvedModule | undefined,
) {
  const builtin = specifier.startsWith("node:") && isBuiltin(specifier);
  const resolved = builtin ? undefined : lookup();
  if (builtin || resolved?.isExternalLibraryImport) {
    const name = resolved ? resolvedPackageName(specifier, resolved) : specifier;
    if (!name) return { reason: "unknown-package" } as const;
    const target: PackageNode = { id: `package:${escapeIdComponent(name)}`, kind: "package", name };
    return { target, resolution: builtin ? "node-builtin" : "typescript" } as const;
  }
  if (resolved?.resolvedFileName) {
    return { target: fileNode(relativeSourcePath(directory, resolved.resolvedFileName)), resolution: "typescript" } as const;
  }
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    // Bundlers can load literal assets that TypeScript leaves unresolved, such as CSS.
    const target = fileNode(relativeSourcePath(directory, resolve(dirname(sourcePath), specifier)));
    return { target, resolution: "relative-path", reason: "relative-path" } as const;
  }
  return { reason: "unresolved-module" } as const;
}

export function collectTypeScriptImports(
  context: TypeScriptProjectContext, index: TypeScriptDeclarationIndex, includeUnresolved = false,
) {
  const projectDirectory = dirname(context.configPath);
  const { program } = context.project;
  const nodes = new Map<string, FileNode | PackageNode>();
  const relationships: CompilerRelationship[] = [];
  const loaders = includeUnresolved ? new Set<Node>() : undefined;
  const unresolved: UnresolvedRelationship[] = [];
  for (const { source, file, declarations } of index.sourceFiles()) {
    const importer = fileNode(file);
    for (const { syntax, specifierNode, kind, lookup } of collectImportSites(source, context, loaders)) {
      function record(reason: Extract<UnresolvedRelationship, { kind: "IMPORTS" }>["reason"]) {
        if (!includeUnresolved) return;
        unresolved.push({
          kind: "IMPORTS", file, ...compilerLocation(source, specifierNode ?? syntax, { syntax }),
          from: enclosingDeclaration(syntax, declarations), reason, importKind: kind, specifier: specifierNode?.text,
        });
      }
      if (!specifierNode) {
        record("computed-specifier");
        continue;
      }
      const specifier = specifierNode.text;
      const result = importTarget(projectDirectory, source.fileName, specifier, () => {
        if (lookup === "module-specifier" || lookup === "inline-type") {
          return program.getResolvedModuleFromModuleSpecifier(specifierNode);
        }
        const mode = lookup === "require-call" ? ModuleKind.CommonJS : ModuleKind.ESNext;
        return resolveLiteralModule(context, specifierNode, mode);
      });
      if (includeUnresolved && result.reason) {
        // Ambient declarations can satisfy type imports without a physical module.
        const declared = kind === "type-only" && context.project.checker.getSymbolAtLocation(specifierNode);
        if (!declared) record(result.reason);
      }
      if (!result.target || lookup === "inline-type") continue;
      const { target, resolution } = result;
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
  return { nodes: nodes.values(), relationships, unresolved, loaders };
}
