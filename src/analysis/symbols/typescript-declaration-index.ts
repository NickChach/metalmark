import { memberKeys } from "../syntax/typescript-member-keys.ts";
import { dirname } from "node:path";
import type { Node, SourceFile, Statement, StringLiteralLikeNode } from "typescript/ast";
import { ModuleKind, type NodeHandle, type Symbol } from "typescript/sync";
import { getSymbolIdentity, relativeSourcePath } from "../../graph/source-identity.ts";
import { sourceMappings, type MappedSource } from "../../project/content-mappers/source-mappings.ts";
import { declarationLocation, mappedDeclarationScopes, mappedStatements } from "../source-mapping/declaration-scope.ts";
import { generatedBindings } from "../source-mapping/generated-bindings.ts";
import { resolveLiteralModule } from "../syntax/typescript-imports.ts";
import { callbackNames } from "../relationships/calls/typescript-call-arguments.ts";
import { indexedDeclarations, type TopLevelDeclaration } from "./typescript-declarations.ts";
import type { TypeScriptProjectContext } from "../../project/typescript-project.ts";

export interface TopLevelSymbol extends Pick<TopLevelDeclaration, "kind" | "name" | "file" | "line" | "column"> {
  id: string;
}

interface SymbolDeclaration {
  symbol: TopLevelSymbol;
  node: Node;
  nameNode: Node;
  originalLocation?: { line: number; column: number };
  originalId?: string;
}

export interface SourceDeclarations {
  source: SourceFile;
  mapping?: MappedSource;
  statements: readonly Statement[];
  file: string;
  declarations: ReadonlyMap<Node, readonly TopLevelSymbol[]>;
  topLevel: ReadonlySet<Node>;
  symbolDeclarations: readonly SymbolDeclaration[];
}

interface IndexedSourceFile extends SourceDeclarations {
  symbols: readonly TopLevelSymbol[];
  variableBindings: ReadonlyMap<Node, TopLevelSymbol>;
}

export interface TypeScriptDeclarationIndex {
  keys: ReturnType<typeof memberKeys>;
  symbols: TopLevelSymbol[];
  resolveWrappedImport(literal: StringLiteralLikeNode): Symbol | undefined;
  resolveValue(binding: Symbol | undefined): Symbol | undefined;
  isGeneratedTypeMember(declarations: readonly NodeHandle[]): boolean;
  generatedNames: ReadonlySet<string>;
  generatedIds: ReadonlySet<string>;
  sourceFiles(): Iterable<SourceDeclarations>;
  resolveNode(node: Node): TopLevelSymbol | undefined;
  resolveDeclaration(handle: NodeHandle): { symbol: TopLevelSymbol; enumOwner?: TopLevelSymbol } | undefined;
  resolveVariable(handle: NodeHandle): TopLevelSymbol | undefined;
  resolveIndexedMember(binding: Symbol | undefined): TopLevelSymbol | undefined;
  resolveMember(binding: Symbol | undefined, kind: "method" | "property"): TopLevelSymbol | undefined;
}

function indexSourceDeclarations(
  source: SourceFile, path: string, directory: string,
  mapping: MappedSource | undefined, generated: ReturnType<typeof generatedBindings>,
  scopeSuffix: ReturnType<typeof mappedDeclarationScopes>,
  callbackName: ReturnType<typeof callbackNames>, keys: ReturnType<typeof memberKeys>,
): IndexedSourceFile {
  const declarations = new Map<Node, TopLevelSymbol[]>();
  const topLevel = new Set<Node>();
  const variableBindings = new Map<Node, TopLevelSymbol>();
  const symbolDeclarations: SymbolDeclaration[] = [];
  const representatives = new Map<string, { symbol: TopLevelSymbol; hasImplementation: boolean }>();
  const statements = mapping ? mappedStatements(mapping) : source.statements;
  for (const declaration of indexedDeclarations(source, path, statements, callbackName, keys.name)) {
    const identity = getSymbolIdentity(directory, declaration);
    const { node, nameNode, kind, name, line, column, hasImplementation } = declaration;
    const originalLocation = mapping && declarationLocation(mapping, declaration, generated.hidden);
    const symbol: TopLevelSymbol = { ...identity, kind, name, line, column };
    let originalId;
    if (mapping && originalLocation) {
      const canonical = getSymbolIdentity(directory, { kind, name, file: mapping.path });
      const suffix = scopeSuffix(canonical.id, node, originalLocation);
      symbol.id += suffix;
      originalId = canonical.id + suffix;
    } else if (mapping) {
      // A wrapper may shadow an authored declaration with the same name.
      symbol.id = `compiler:${nameNode.pos}:${identity.id}`;
      generated.record(mapping, node, nameNode, symbol.id);
    }
    symbolDeclarations.push({ symbol, nameNode, node, originalLocation, originalId });
    if (kind === "variable" && nameNode.parent) variableBindings.set(nameNode.parent, symbol);
    const bindings = declarations.get(node);
    if (bindings) {
      bindings.push(symbol);
    } else {
      declarations.set(node, [symbol]);
    }

    if (!declaration.scoped) topLevel.add(node);
    const earlier = representatives.get(symbol.id);
    if (!earlier || (hasImplementation && !earlier.hasImplementation)) {
      representatives.set(symbol.id, { symbol, hasImplementation });
    }
  }

  return {
    source, mapping, statements,
    file: relativeSourcePath(directory, path),
    declarations, topLevel,
    variableBindings,
    symbolDeclarations,
    symbols: Array.from(representatives.values(), ({ symbol }) => symbol),
  };
}

const indexes = new WeakMap<TypeScriptProjectContext, TypeScriptDeclarationIndex>();

/** Reuse the index for callers in the same live compiler view. */
export function indexTypeScriptDeclarations(context: TypeScriptProjectContext): TypeScriptDeclarationIndex {
  let index = indexes.get(context);
  if (!index) {
    index = createDeclarationIndex(context);
    indexes.set(context, index);
  }
  return index;
}

function createDeclarationIndex(context: TypeScriptProjectContext): TypeScriptDeclarationIndex {
  const { configPath, project, sourceFiles } = context;
  const { mapped } = sourceMappings(context);
  const generated = generatedBindings(project.checker);
  const scopeSuffix = mappedDeclarationScopes();
  const keys = memberKeys(project);
  const callbackName = callbackNames(project.checker);
  const directory = dirname(configPath);
  const { program } = project;
  const files = new Map<SourceFile["path"], IndexedSourceFile>();
  const symbols: TopLevelSymbol[] = [];

  for (const path of [...sourceFiles].sort()) {
    const source = program.getSourceFile(path);
    if (!source) throw new Error(`TypeScript could not load the source file at ${path}`);

    const mapping = mapped.get(relativeSourcePath(directory, path));
    if (mapping) generated.recordTypeMembers(mapping);
    const indexed = indexSourceDeclarations(source, path, directory, mapping, generated, scopeSuffix, callbackName, keys);
    files.set(source.path, indexed);
    for (const symbol of indexed.symbols) symbols.push(symbol);
  }

  const index: TypeScriptDeclarationIndex = {
    symbols, keys,
    resolveValue: generated.resolveValue,
    resolveWrappedImport(literal) {
      const resolved = resolveLiteralModule(context, literal, ModuleKind.ESNext);
      const source = resolved && program.getSourceFile(resolved.resolvedFileName);
      return source && project.checker.getSymbolAtLocation(source);
    },
    isGeneratedTypeMember: generated.isGeneratedTypeMember,
    generatedNames: generated.names,
    generatedIds: generated.ids,
    sourceFiles: () => files.values(),
    resolveNode(node) {
      return files.get(node.getSourceFile().path)?.declarations.get(node)?.[0];
    },
    resolveDeclaration(handle) {
      const declarations = files.get(handle.path)?.declarations;
      if (!declarations) return;
      const node = handle.resolve();
      if (!node) return;
      const symbol = declarations.get(node)?.[0];
      if (!symbol) return;

      const enumOwner = symbol.kind === "enum-member" && node.parent
        ? declarations.get(node.parent)?.[0]
        : undefined;
      return { symbol, enumOwner };
    },
    resolveVariable(handle) {
      const bindings = files.get(handle.path)?.variableBindings;
      if (!bindings) return;
      const node = handle.resolve();
      return node && bindings.get(node);
    },
    resolveIndexedMember(binding) {
      return index.resolveMember(binding, "property") ?? index.resolveMember(binding, "method");
    },
    resolveMember(binding, kind) {
      if (!binding?.declarations.length) return;
      const [first, ...others] = binding.declarations;
      const member = index.resolveDeclaration(first)?.symbol;
      if (member?.kind === kind && others.every(handle => index.resolveDeclaration(handle)?.symbol.id === member.id)) {
        return member;
      }
    },
  };
  return index;
}
