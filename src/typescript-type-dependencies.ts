import { dirname } from "node:path";
import {
  SyntaxKind, type EntityName, type Expression, type Identifier, type Node, type StringLiteralLikeNode,
} from "typescript/ast";
import {
  isClassDeclaration, isElementAccessExpression, isEnumDeclaration, isEnumMember, isHeritageClause, isIdentifier, isImportTypeNode,
  isInterfaceDeclaration, isParenthesizedExpression, isPropertyAccessExpression, isQualifiedName,
  isSourceFile, isStringLiteralLikeNode, isTypeAliasDeclaration, isTypeReferenceNode,
} from "typescript/ast/is";
import { type Checker, type Symbol, SymbolFlags } from "typescript/sync";
import type { DependencyRelationship } from "./dependency-graph.ts";
import { getSymbolIdentity, relativeSourcePath } from "./source-identity.ts";
import { enumMemberSymbolName, namedTopLevelDeclarations } from "./typescript-declarations.ts";
import type { TypeScriptProjectContext } from "./typescript-project.ts";

const typeDeclarationKinds = {
  [SyntaxKind.ClassDeclaration]: "class",
  [SyntaxKind.EnumDeclaration]: "enum",
  [SyntaxKind.InterfaceDeclaration]: "interface",
  [SyntaxKind.TypeAliasDeclaration]: "type-alias",
} as const;

type TypeRelationshipKind = Exclude<DependencyRelationship["kind"], "CALLS">;

interface TypeReference {
  name: Identifier | StringLiteralLikeNode;
  fromIds: readonly string[];
  kind: TypeRelationshipKind;
  classBase?: boolean;
}

function lastIdentifier(name: EntityName | undefined): Identifier | undefined {
  if (name && isQualifiedName(name)) return isIdentifier(name.right) ? name.right : undefined;
  return name;
}

function referencedTypeName(node: Node): Identifier | undefined {
  if (isTypeReferenceNode(node)) return lastIdentifier(node.typeName);
  if (isImportTypeNode(node) && !node.isTypeOf) return lastIdentifier(node.qualifier);
}

function baseClassName(expression: Expression): TypeReference["name"] | undefined {
  while (isParenthesizedExpression(expression)) {
    expression = expression.expression;
  }
  if (isPropertyAccessExpression(expression) && isIdentifier(expression.name)) return expression.name;
  if (isElementAccessExpression(expression) && isStringLiteralLikeNode(expression.argumentExpression)) {
    return expression.argumentExpression;
  }
  if (isIdentifier(expression)) return expression;
}

function* resolveTypeTargets(
  binding: Symbol | undefined,
  checker: Checker,
): Iterable<{ kind: string; file: string; name: string }> {
  if (!binding) return;
  const target = binding.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(binding) : binding;

  for (const handle of target.declarations) {
    if (isEnumMember.Handle(handle)) {
      const member = handle.resolve();
      if (!member || !isEnumDeclaration(member.parent)) continue;
      const owner = member.parent;
      if (!owner.name.text || !isSourceFile(owner.parent)) continue;
      const name = enumMemberSymbolName(owner.name.text, member);
      if (name === undefined) continue;
      const file = owner.parent.fileName;
      yield { kind: "enum-member", file, name };
      yield { kind: "enum", file, name: owner.name.text };
      continue;
    }
    if (!isClassDeclaration.Handle(handle) && !isInterfaceDeclaration.Handle(handle)
      && !isTypeAliasDeclaration.Handle(handle) && !isEnumDeclaration.Handle(handle)) {
      continue;
    }
    const declaration = handle.resolve();
    if (!declaration?.name?.text || !isSourceFile(declaration.parent)) continue;
    yield {
      kind: typeDeclarationKinds[declaration.kind],
      file: declaration.parent.fileName,
      name: declaration.name.text,
    };
  }
}

export function collectTypeScriptTypeRelationships(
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
    const references: TypeReference[] = [];

    for (const { kind: symbolKind, node, names } of namedTopLevelDeclarations(source)) {
      const fromIds = Array.from(names, name =>
        getSymbolIdentity(projectDirectory, { kind: symbolKind, file: path, name: name.text }).id,
      );
      if (!fromIds.length) continue;

      const visit = (child: Node): void => {
        if (isHeritageClause(child) && child.parent === node) {
          const kind = child.token === SyntaxKind.ExtendsKeyword ? "EXTENDS" : "IMPLEMENTS";
          const classBase = symbolKind === "class" && kind === "EXTENDS";
          for (const base of child.types) {
            const name = isTypeReferenceNode(base) ? lastIdentifier(base.typeName) : baseClassName(base.expression);
            if (name) references.push({ name, fromIds, kind, classBase });
            base.forEachChild(visit);
          }
          return;
        }
        const name = referencedTypeName(child);
        if (name) references.push({ name, fromIds, kind: "TYPE_DEPENDS_ON" });
        child.forEachChild(visit);
      };
      visit(node);
    }
    if (!references.length) continue;

    const bindings = checker.getSymbolAtLocation(references.map(({ name }) => name));
    for (const [index, { name, fromIds, kind, classBase }] of references.entries()) {
      const toIds = new Set<string>();
      for (const target of resolveTypeTargets(bindings[index], checker)) {
        if (!localFiles.has(target.file) || (classBase && target.kind !== "class")) continue;
        if (kind !== "TYPE_DEPENDS_ON" && (target.kind === "enum" || target.kind === "enum-member")) continue;
        toIds.add(getSymbolIdentity(projectDirectory, target).id);
      }
      if (!toIds.size) continue;
      const { line, character } = source.getLineAndCharacterOfPosition(name.getStart(source));
      const evidence = { file, line: line + 1, column: character + 1 };
      for (const from of fromIds) {
        for (const to of toIds) {
          relationships.push({ from, kind, to, evidence });
        }
      }
    }
  }
  return relationships;
}
