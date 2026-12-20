import { dirname } from "node:path";
import { computeLineStarts, SpanMap, SpanMapFeature, type SourceFile } from "typescript/ast";
import { relativeSourcePath } from "../../graph/source-identity.ts";
import type { TypeScriptProjectContext } from "../typescript-project.ts";
import { mapperRegistrations } from "./registrations.ts";

export interface MappedSource {
  readonly source: SourceFile;
  readonly path: string;
  readonly file: string;
  readonly spans: SpanMap | undefined;
  readonly declarationFeature: SpanMapFeature;
  originalLocation(offset: number): { line: number; column: number };
}

function originalDocument(path: string, file: string, text: string) {
  let starts: number[] | undefined;
  return {
    path, file,
    originalLocation(offset: number) {
      const lines = starts ??= computeLineStarts(text);
      let first = 0;
      let last = lines.length;
      while (first + 1 < last) {
        const middle = Math.floor((first + last) / 2);
        if (lines[middle] <= offset) first = middle;
        else last = middle;
      }
      return { line: first + 1, column: offset - lines[first] + 1 };
    },
  };
}

function collectMappings({ configPath, sourceFiles, project: { program, parsedCommandLine } }: TypeScriptProjectContext) {
  const directory = dirname(configPath);
  const documents = new Map<string, ReturnType<typeof originalDocument>>();
  const mapped = new Map<string, MappedSource>();
  const documentSymbols = new Set<string>();
  const registrations = mapperRegistrations(parsedCommandLine.raw);
  // Keep native inspection independent of loading syntax trees.
  for (const path of registrations.length ? sourceFiles : []) {
    const source = program.getSourceFile(path);
    if (!source || (!source.contentMapper && !source.canonicalSourceFileName)) continue;

    const original = source.canonicalSourceFileName ?? source.fileName;
    let document = documents.get(original);
    if (!document) {
      document = originalDocument(original, relativeSourcePath(directory, original), source.originalText);
      documents.set(original, document);
    }
    // Zero-width anchors are for cursor positions. They can coincide with the start
    // of a token, but cannot supply evidence for any character of that token.
    const segments = source.spanMap?.segments;
    const spans = segments?.some(s => s.virtualStart === s.virtualEnd)
      ? new SpanMap(segments.filter(s => s.virtualStart !== s.virtualEnd))
      : source.spanMap;
    const identity = source.contentMapper;
    if (identity && spans?.segments.some(s => s.features & SpanMapFeature.DocumentSymbols)) documentSymbols.add(identity);
    mapped.set(relativeSourcePath(directory, path), {
      ...document, source, spans,
      get declarationFeature() {
        // Use definitions only for mappers that provide no document-symbol service
        // across the snapshot. An individual segment can still opt out.
        return identity && !documentSymbols.has(identity) ? SpanMapFeature.Definition : SpanMapFeature.DocumentSymbols;
      },
    });
  }
  return {
    directory, mapped,
    get files() {
      const files = sourceFiles.map(path => relativeSourcePath(directory, path));
      if (!mapped.size) return files.sort();
      return [...new Set(files.map(file => mapped.get(file)?.file ?? file))].sort();
    },
  };
}

export type SourceMappings = ReturnType<typeof collectMappings>;
const registries = new WeakMap<TypeScriptProjectContext, SourceMappings>();

/** Compiler paths, text and spans belong to one live snapshot, including MDX-augmented views. */
export function sourceMappings(context: TypeScriptProjectContext): SourceMappings {
  let registry = registries.get(context);
  if (!registry) {
    registry = collectMappings(context);
    registries.set(context, registry);
  }
  return registry;
}
