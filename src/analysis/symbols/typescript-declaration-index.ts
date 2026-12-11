import { dirname } from "node:path";
import type { Node, SourceFile } from "typescript/ast";
import type { NodeHandle, Symbol } from "typescript/sync";
import { getSymbolIdentity, relativeSourcePath } from "../../graph/source-identity.ts";
import { locatedDeclarations, type TopLevelDeclaration } from "./typescript-declarations.ts";
import type { TypeScriptProjectContext } from "../../project/typescript-project.ts";

export interface TopLevelSymbol extends Pick<TopLevelDeclaration, "kind" | "name" | "file" | "line" | "column"> {
  id: string;
}

interface SymbolDeclaration {
  symbol: TopLevelSymbol;
  node: Node;
  nameNode: Node;
}

export interface SourceDeclarations {
  source: SourceFile;
  file: string;
  declarations: ReadonlyMap<Node, readonly TopLevelSymbol[]>;
  symbolDeclarations: readonly SymbolDeclaration[];
}

interface IndexedSourceFile extends SourceDeclarations {
  symbols: readonly TopLevelSymbol[];
  variableBindings: ReadonlyMap<Node, TopLevelSymbol>;
}

export interface TypeScriptDeclarationIndex {
  symbols: TopLevelSymbol[];
  sourceFiles(): Iterable<SourceDeclarations>;
  resolveDeclaration(handle: NodeHandle): { symbol: TopLevelSymbol; enumOwner?: TopLevelSymbol } | undefined;
  resolveVariable(handle: NodeHandle): TopLevelSymbol | undefined;
  resolveIndexedMember(binding: Symbol | undefined): TopLevelSymbol | undefined;
  resolveMember(binding: Symbol | undefined, kind: "method" | "property"): TopLevelSymbol | undefined;
}

function indexSourceDeclarations(source: SourceFile, path: string, directory: string): IndexedSourceFile {
  const declarations = new Map<Node, TopLevelSymbol[]>();
  const variableBindings = new Map<Node, TopLevelSymbol>();
  const symbolDeclarations: SymbolDeclaration[] = [];
  const representatives = new Map<string, { symbol: TopLevelSymbol; hasImplementation: boolean }>();
  for (const declaration of locatedDeclarations(source, path)) {
    const { id, file } = getSymbolIdentity(directory, declaration);
    const { node, nameNode, kind, name, line, column, hasImplementation } = declaration;
    const symbol: TopLevelSymbol = { id, kind, name, file, line, column };
    symbolDeclarations.push({ symbol, nameNode, node });
    if (kind === "variable" && nameNode.parent) variableBindings.set(nameNode.parent, symbol);
    const bindings = declarations.get(node);
    if (bindings) {
      bindings.push(symbol);
    } else {
      declarations.set(node, [symbol]);
    }

    const earlier = representatives.get(id);
    if (!earlier || (hasImplementation && !earlier.hasImplementation)) {
      representatives.set(id, { symbol, hasImplementation });
    }
  }

  return {
    source,
    file: relativeSourcePath(directory, path),
    declarations,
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

function createDeclarationIndex(
  { configPath, project, sourceFiles }: TypeScriptProjectContext,
): TypeScriptDeclarationIndex {
  const directory = dirname(configPath);
  const { program } = project;
  const files = new Map<SourceFile["path"], IndexedSourceFile>();
  const symbols: TopLevelSymbol[] = [];

  for (const path of [...sourceFiles].sort()) {
    const source = program.getSourceFile(path);
    if (!source) throw new Error(`TypeScript could not load the source file at ${path}`);

    const indexed = indexSourceDeclarations(source, path, directory);
    files.set(source.path, indexed);
    for (const symbol of indexed.symbols) symbols.push(symbol);
  }

  const index: TypeScriptDeclarationIndex = {
    symbols,
    *sourceFiles() {
      for (const { source, file, declarations, symbolDeclarations } of files.values()) {
        yield { source, file, declarations, symbolDeclarations };
      }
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
