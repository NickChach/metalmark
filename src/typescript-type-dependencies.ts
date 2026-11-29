import { dirname } from "node:path";
import type { EntityName, Identifier, Node } from "typescript/ast";
import {
  isClassDeclaration, isIdentifier, isImportTypeNode, isInterfaceDeclaration, isQualifiedName, isSourceFile,
  isTypeAliasDeclaration, isTypeReferenceNode,
} from "typescript/ast/is";
import { type Checker, type Symbol, SymbolFlags } from "typescript/sync";
import type { DependencyRelationship } from "./dependency-graph.ts";
import { getSymbolIdentity, relativeSourcePath } from "./source-identity.ts";
import { namedTopLevelDeclarations } from "./typescript-declarations.ts";
import type { TypeScriptProjectContext } from "./typescript-project.ts";

function referencedTypeName(node: Node): Identifier | undefined {
  let name: EntityName | undefined;
  if (isTypeReferenceNode(node)) {
    name = node.typeName;
  } else if (isImportTypeNode(node) && !node.isTypeOf) {
    name = node.qualifier;
  }
  if (name && isQualifiedName(name)) return isIdentifier(name.right) ? name.right : undefined;
  return name;
}

function resolveTypeIds(
  binding: Symbol | undefined,
  checker: Checker,
  projectDirectory: string,
  localFiles: ReadonlySet<string>,
): Set<string> {
  const ids = new Set<string>();
  if (!binding) return ids;
  const target = binding.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(binding) : binding;

  for (const handle of target.declarations) {
    if (!isClassDeclaration.Handle(handle) && !isInterfaceDeclaration.Handle(handle) && !isTypeAliasDeclaration.Handle(handle)) {
      continue;
    }
    const declaration = handle.resolve();
    if (!declaration?.name?.text || !isSourceFile(declaration.parent)) continue;
    const file = declaration.parent.fileName;
    if (!localFiles.has(file)) continue;
    const kind = isClassDeclaration(declaration) ? "class"
      : isInterfaceDeclaration(declaration) ? "interface"
      : "type-alias";
    ids.add(getSymbolIdentity(projectDirectory, { kind, file, name: declaration.name.text }).id);
  }
  return ids;
}

export function collectTypeScriptTypeDependencies(
  { configPath, project, sourceFiles }: TypeScriptProjectContext,
): DependencyRelationship[] {
  const projectDirectory = dirname(configPath);
  const localFiles = new Set(sourceFiles);
  const { checker, program } = project;
  const relationships: DependencyRelationship[] = [];

  for (const path of sourceFiles) {
    const source = program.getSourceFile(path);
    if (!source) throw new Error(`TypeScript could not load the source file at ${path}`);
    const file = relativeSourcePath(projectDirectory, path);
    const references: { name: Identifier; fromIds: readonly string[] }[] = [];

    for (const { kind, node, names } of namedTopLevelDeclarations(source)) {
      const fromIds = Array.from(names, name =>
        getSymbolIdentity(projectDirectory, { kind, file: path, name: name.text }).id,
      );
      if (!fromIds.length) continue;

      const visit = (child: Node): void => {
        const name = referencedTypeName(child);
        if (name) references.push({ name, fromIds });
        child.forEachChild(visit);
      };
      visit(node);
    }
    if (!references.length) continue;

    const bindings = checker.getSymbolAtLocation(references.map(({ name }) => name));
    for (const [index, { name, fromIds }] of references.entries()) {
      const toIds = resolveTypeIds(bindings[index], checker, projectDirectory, localFiles);
      if (!toIds.size) continue;
      const { line, character } = source.getLineAndCharacterOfPosition(name.getStart(source));
      const evidence = { file, line: line + 1, column: character + 1 };
      for (const from of fromIds) {
        for (const to of toIds) {
          relationships.push({ from, kind: "TYPE_DEPENDS_ON", to, evidence });
        }
      }
    }
  }
  return relationships;
}
