import { dirname, resolve } from "node:path";
import type { SourceFile } from "typescript/ast";
import { collectTypeScriptGraph } from "../../analysis/typescript-graph.ts";
import { compareDependencyGraphs } from "../../graph/dependency-graph.ts";
import type { TypeScriptProjectContext } from "../../project/typescript-project.ts";
import type { ProjectDiagnostic } from "../../project/typescript-project-diagnostics.ts";
import { createTypeScriptExperimentRunner } from "../typescript-experiments.ts";

export interface SourceEdit {
  source: SourceFile;
  start: number;
  end: number;
  replacement: string;
}

interface ChangedRange {
  editStart: number;
  beforeStart: number;
  beforeEnd: number;
  afterStart: number;
  afterEnd: number;
  shiftAfter: number;
}

interface EditedFile {
  path: string;
  content: string;
  ranges: ChangedRange[];
}

interface Transformation {
  edits: readonly SourceEdit[];
  validate?(context: TypeScriptProjectContext, offsetsForFile: (path: string) => (offset: number) => number): void;
}

function applySourceEdits(edits: readonly SourceEdit[], realpath: (path: string) => string) {
  const groups = new Map<string, SourceEdit[]>();
  for (const edit of edits) {
    const path = realpath(edit.source.fileName);
    const group = groups.get(path) ?? [];
    if (!group.some(({ start, end, replacement }) =>
      start === edit.start && end === edit.end && replacement === edit.replacement
    )) group.push(edit);
    groups.set(path, group);
  }

  const files = new Map<string, EditedFile>();
  for (const [physicalPath, group] of groups) {
    group.sort((left, right) => left.start - right.start || left.end - right.end);
    const source = group[0].source;
    let previous: SourceEdit | undefined;
    let shift = 0;
    const ranges: ChangedRange[] = [];
    for (const edit of group) {
      if (edit.start < 0 || edit.end < edit.start || edit.end > source.text.length
        || (previous && (edit.start < previous.end || edit.start === previous.start)) || edit.source.text !== source.text) {
        throw new Error(`Invalid or overlapping source edits in ${source.fileName}.`);
      }
      previous = edit;

      // Diagnostics in text shared by both versions can still be matched.
      const before = source.text.slice(edit.start, edit.end);
      const after = edit.replacement;
      if (before === after) continue;
      let prefix = 0;
      while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
      let beforeEnd = before.length;
      let afterEnd = after.length;
      while (beforeEnd > prefix && afterEnd > prefix && before[beforeEnd - 1] === after[afterEnd - 1]) {
        beforeEnd--;
        afterEnd--;
      }
      const beforeStart = edit.start + prefix;
      const shiftAfter = shift + after.length - before.length;
      ranges.push({
        editStart: edit.start,
        beforeStart,
        beforeEnd: edit.start + beforeEnd,
        afterStart: beforeStart + shift,
        afterEnd: edit.start + afterEnd + shift,
        shiftAfter,
      });
      shift = shiftAfter;
    }

    let content = source.text;
    for (const { start, end, replacement } of [...group].reverse()) {
      content = content.slice(0, start) + replacement + content.slice(end);
    }
    files.set(physicalPath, { path: source.fileName, content, ranges });
  }
  return files;
}

/** Map an unchanged position or the start of an edit to the edited text. */
function editedOffset(offset: number, ranges: readonly ChangedRange[]): number {
  let first = 0;
  let last = ranges.length;
  while (first < last) {
    const middle = Math.floor((first + last) / 2);
    if (ranges[middle].editStart < offset) first = middle + 1;
    else last = middle;
  }
  return offset + (ranges[first - 1]?.shiftAfter ?? 0);
}

function baselineOffset(offset: number, ranges: readonly ChangedRange[], modified: boolean) {
  let shift = 0;
  for (const range of ranges) {
    const start = modified ? range.afterStart : range.beforeStart;
    if (offset < start) break;
    const end = modified ? range.afterEnd : range.beforeEnd;
    if (offset < end) return undefined;
    shift = range.shiftAfter;
  }
  return modified ? offset - shift : offset;
}

function locateDiagnostics(
  context: TypeScriptProjectContext,
  files: ReadonlyMap<string, EditedFile>,
  realpath: (path: string) => string,
  modified: boolean,
) {
  const directory = dirname(context.configPath);
  const keys = new Set<string>();
  const entries = (context.reportMetadata.diagnostics ?? []).map(diagnostic => {
    const key = diagnosticKey(diagnostic);
    if (key !== undefined) keys.add(key);
    return { diagnostic, key };
  });
  return { entries, keys };

  function diagnosticKey({ file, line, column, ...details }: ProjectDiagnostic) {
    if (file !== undefined && line !== undefined && column !== undefined) {
      const path = resolve(directory, file);
      const edited = files.get(realpath(path));
      if (edited) {
        const source = context.project.program.getSourceFile(path) ?? context.project.program.getSourceFile(edited.path);
        if (!source) return undefined;
        const position = source.getPositionOfLineAndCharacter(line - 1, column - 1);
        const offset = baselineOffset(position, edited.ranges, modified);
        return offset === undefined ? undefined : JSON.stringify({ ...details, file, offset });
      }
    }
    return JSON.stringify({ ...details, file, line, column });
  }
}

export function runSourceTransformation(
  configFile: string,
  plan: (context: TypeScriptProjectContext) => Transformation,
) {
  const { analyze, realpath } = createTypeScriptExperimentRunner(configFile);
  const graphOptions = { includeParameterSignatures: false, includeInferredTypes: false };
  const baseline = analyze(context => {
    const { edits, validate } = plan(context);
    const files = applySourceEdits(edits, realpath);
    return {
      files,
      validate,
      diagnostics: locateDiagnostics(context, files, realpath, false),
      graph: collectTypeScriptGraph(context, graphOptions),
    };
  });
  const files = new Map([...baseline.files.values()].map(({ path, content }) => [path, content]));
  return analyze(context => {
    baseline.validate?.(context, path => {
      const ranges = baseline.files.get(realpath(path))?.ranges ?? [];
      return offset => editedOffset(offset, ranges);
    });
    const modified = locateDiagnostics(context, baseline.files, realpath, true);
    const graph = collectTypeScriptGraph(context, graphOptions);
    const graphDelta = compareDependencyGraphs(baseline.graph, graph);
    const removed = new Set(graphDelta.removedEdges.map(({ from, kind, to }) => JSON.stringify([from, kind, to])));
    const affectedMdxReferences = baseline.graph.edges.flatMap(({ from, to, kind, evidence }) => {
      if (!removed.has(JSON.stringify([from, kind, to]))) return [];
      const sites = evidence.filter(({ file }) => file.endsWith(".mdx"));
      return sites.length ? [{ from, to, kind, evidence: sites }] : [];
    });
    return {
      configPath: context.configPath,
      introducedDiagnostics: modified.entries
        .filter(({ key }) => key === undefined || !baseline.diagnostics.keys.has(key)).map(({ diagnostic }) => diagnostic),
      resolvedDiagnostics: baseline.diagnostics.entries
        .filter(({ key }) => key === undefined || !modified.keys.has(key)).map(({ diagnostic }) => diagnostic),
      graphDelta,
      ...(affectedMdxReferences.length > 0 && { affectedMdxReferences }),
    };
  }, { files });
}
