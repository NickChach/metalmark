import { dirname, resolve } from "node:path";
import { ScriptKind, type SourceFile } from "typescript/ast";
import { isFunctionDeclaration } from "typescript/ast/is";
import { indexTypeScriptDeclarations } from "../analysis/symbols/typescript-declaration-index.ts";
import { UnknownSymbolIdError } from "../graph/dependency-traversal.ts";
import type { TypeScriptProjectContext } from "../project/typescript-project.ts";
import type { ProjectDiagnostic } from "../project/typescript-project-diagnostics.ts";
import { createTypeScriptExperimentRunner } from "./typescript-experiments.ts";

function findFunction(context: TypeScriptProjectContext, symbolId: string) {
  const index = indexTypeScriptDeclarations(context);
  const target = index.symbols.find(({ id }) => id === symbolId);
  if (!target) throw new UnknownSymbolIdError(symbolId);
  if (target.kind !== "function") throw new Error("--symbol must identify a top-level TypeScript function declaration.");

  for (const { source, file, symbolDeclarations } of index.sourceFiles()) {
    if (file !== target.file) continue;
    const declarations = symbolDeclarations.filter(({ symbol }) => symbol.id === symbolId);
    if (declarations.length > 1) throw new Error("Return-type experiments require a function with a single declaration.");

    const node = declarations[0]?.node;
    if (!node || !isFunctionDeclaration(node)) continue;
    if (source.scriptKind !== ScriptKind.TS && source.scriptKind !== ScriptKind.TSX) break;

    const binding = node.name && context.project.checker.getSymbolAtLocation(node.name);
    if (binding?.declarations.some(handle => {
      const declaration = handle.resolve();
      return declaration && declaration !== node && isFunctionDeclaration(declaration);
    })) {
      throw new Error("Return-type experiments require a function with a single declaration.");
    }
    return { source, node, file };
  }
  throw new Error("--symbol must identify a top-level TypeScript function declaration.");
}

/** Skip text shared by both annotations when mapping diagnostic positions across the edit. */
function changedRange(start: number, before: string, after: string) {
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
  let beforeEnd = before.length;
  let afterEnd = after.length;
  while (beforeEnd > prefix && afterEnd > prefix && before[beforeEnd - 1] === after[afterEnd - 1]) {
    beforeEnd--;
    afterEnd--;
  }
  return { start: start + prefix, beforeEnd: start + beforeEnd, afterEnd: start + afterEnd };
}

function locateDiagnostics(
  diagnostics: readonly ProjectDiagnostic[],
  source: SourceFile,
  isEditedFile: (file: string) => boolean,
  start: number,
  end: number,
  shift: number,
) {
  const entries = diagnostics.map(diagnostic => {
    const { file, line, column, ...details } = diagnostic;
    if (file === undefined || line === undefined || column === undefined || !isEditedFile(file)) {
      return { diagnostic, key: JSON.stringify(diagnostic) };
    }
    const offset = source.getPositionOfLineAndCharacter(line - 1, column - 1);
    if (offset >= start && offset < end) return { diagnostic, key: undefined };
    return { diagnostic, key: JSON.stringify({ ...details, file, offset: offset >= end ? offset + shift : offset }) };
  });
  return { entries, keys: new Set(entries.flatMap(({ key }) => key === undefined ? [] : [key])) };
}

export function experimentWithTypeScriptReturnType(configFile: string, symbolId: string, proposedType: string) {
  const returnType = proposedType.trim();
  if (!returnType) throw new Error("--return-type requires a TypeScript return type.");

  const { analyze, realpath } = createTypeScriptExperimentRunner(configFile);
  const baseline = analyze(context => {
    const { source, node, file } = findFunction(context, symbolId);
    const bodyStart = node.body?.getStart(source);
    const start = node.type?.getStart(source) ?? bodyStart;
    if (start === undefined) throw new Error("The selected function requires a return annotation or a function body.");

    const end = node.type?.end ?? start;
    const replacement = node.type ? returnType : `: ${returnType} `;
    const typeStart = start + (node.type ? 0 : 2);
    const shift = replacement.length - (end - start);
    const range = changedRange(start, source.text.slice(start, end), replacement);
    const directory = dirname(context.configPath);
    const targetPath = realpath(resolve(directory, file));
    const isEditedFile = (file: string) => realpath(resolve(directory, file)) === targetPath;
    return {
      file,
      content: source.text.slice(0, start) + replacement + source.text.slice(end),
      declarationStart: node.getStart(source),
      declarationEnd: node.end + shift,
      typeStart,
      typeEnd: typeStart + returnType.length,
      range,
      shift,
      isEditedFile,
      diagnostics: locateDiagnostics(context.reportMetadata.diagnostics ?? [], source, isEditedFile, range.start, range.beforeEnd, 0),
    };
  });

  return analyze(context => {
    const { program } = context.project;
    const path = resolve(dirname(context.configPath), baseline.file);
    const source = program.getSourceFile(path);
    const declaration = source?.statements.find(node => node.getStart(source) === baseline.declarationStart);
    if (!source || !declaration || !isFunctionDeclaration(declaration)
      || declaration.end !== baseline.declarationEnd
      || declaration.type?.getStart(source) !== baseline.typeStart || declaration.type.end !== baseline.typeEnd
      || program.getSyntacticDiagnostics(path).some(({ pos }) => pos >= baseline.typeStart && pos <= baseline.typeEnd)) {
      throw new Error("--return-type must be a single valid TypeScript return type.");
    }

    const { configPath, diagnostics } = context.reportMetadata;
    const { start, afterEnd } = baseline.range;
    const modified = locateDiagnostics(diagnostics ?? [], source, baseline.isEditedFile, start, afterEnd, -baseline.shift);
    return {
      configPath,
      symbolId,
      returnType,
      introducedDiagnostics: modified.entries
        .filter(({ key }) => key === undefined || !baseline.diagnostics.keys.has(key)).map(({ diagnostic }) => diagnostic),
      resolvedDiagnostics: baseline.diagnostics.entries
        .filter(({ key }) => key === undefined || !modified.keys.has(key)).map(({ diagnostic }) => diagnostic),
    };
  }, { files: new Map([[baseline.file, baseline.content]]) });
}
