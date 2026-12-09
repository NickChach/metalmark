import { createRequire } from "node:module";

interface MdxNode {
  type: string;
  position?: { start: { offset?: number }; end: { offset?: number } };
  children?: readonly MdxNode[];
  name?: string | null;
  attributes?: readonly MdxNode[];
  value?: string | MdxNode | null;
  data?: unknown;
}

interface CopiedText {
  generatedStart: number;
  originalStart: number;
  length: number;
}

interface MdxParser {
  parse(source: string): MdxNode;
}

const require = createRequire(import.meta.url);
let parser: MdxParser | undefined;

function parseMdx(source: string) {
  if (!parser) {
    // Load the parser only when a project contains MDX. The package's public
    // rendering types require a JSX runtime, which the parser itself doesn't use.
    const mdx: { createProcessor(options: { format: "mdx" }): MdxParser } = require("@mdx-js/mdx");
    parser = mdx.createProcessor({ format: "mdx" });
  }
  return parser.parse(source);
}

function lineStarts(text: string, separator: RegExp) {
  return [0, ...Array.from(text.matchAll(separator), match => match.index + match[0].length)];
}

function lastIndexAtOrBefore(length: number, atOrBefore: (index: number) => boolean) {
  let start = 0;
  let end = length;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    if (atOrBefore(middle)) start = middle + 1;
    else end = middle;
  }
  return start - 1;
}

function declaresDefaultExport(node: MdxNode) {
  const data = node.data as { estree?: { body?: readonly {
    type: string;
    specifiers?: readonly { exported?: { name?: string; value?: string } }[];
    exported?: { name?: string; value?: string };
  }[] } } | undefined;
  return data?.estree?.body?.some(statement =>
    statement.type === "ExportDefaultDeclaration"
    || statement.exported?.name === "default"
    || statement.specifiers?.some(({ exported }) => exported?.name === "default" || exported?.value === "default")
  );
}

/** Keep executable MDX syntax and record the original positions of copied text. */
export function projectMdx(source: string) {
  const root = parseMdx(source);
  const chunks: string[] = [];
  const copied: CopiedText[] = [];
  const originalLines = lineStarts(source, /\r\n|[\r\n]/gu);
  let length = 0;
  function emit(text: string, originalStart?: number) {
    if (text && originalStart !== undefined) copied.push({ generatedStart: length, originalStart, length: text.length });
    chunks.push(text);
    length += text.length;
  }

  // MDX removes Markdown container prefixes from multiline expressions. Match their
  // normalized lines back within the node's original span to recover the columns.
  function emitValue(value: string, start: number, end: number) {
    const lines = value.split(/\r\n|[\r\n]/u);
    const firstLine = lastIndexAtOrBefore(originalLines.length, index => originalLines[index] <= start);
    for (const [index, line] of lines.entries()) {
      if (index) emit("\n");
      const from = index === 0 ? start : originalLines[firstLine + index];
      if (from === undefined) {
        emit(line);
        continue;
      }
      const next = originalLines[firstLine + index + 1] ?? source.length;
      const text = source.slice(from, Math.min(next, end)).replace(/\r?\n$|\r$/u, "");
      const match = text.endsWith(line) ? text.length - line.length : text.indexOf(line);
      emit(line, match >= 0 ? from + match : undefined);
    }
  }

  function emitExpression(node: MdxNode, start: number, end: number) {
    emit("{");
    if (typeof node.value === "string") emitValue(node.value, start + 1, end - 1);
    // Keep trailing line comments inside the expression.
    emit("\n}");
  }

  function emitBody(node: MdxNode): void {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start !== undefined && end !== undefined) {
      switch (node.type) {
        case "mdxFlowExpression":
        case "mdxTextExpression":
          emitExpression(node, start, end);
          return;
        case "mdxJsxFlowElement":
        case "mdxJsxTextElement":
          emit("<");
          if (node.name) emit(node.name, start + 1);
          for (const attr of node.attributes ?? []) {
            const attrStart = attr.position?.start.offset;
            const attrEnd = attr.position?.end.offset;
            if (attrStart === undefined || attrEnd === undefined) continue;
            emit(" ");
            if (attr.type === "mdxJsxExpressionAttribute") {
              emitExpression(attr, attrStart, attrEnd);
              continue;
            }
            if (attr.name) emit(attr.name, attrStart);
            if (typeof attr.value === "string") emit(`={${JSON.stringify(attr.value)}}`);
            else if (attr.value) {
              emit("=");
              emitExpression(attr.value, source.indexOf("{", attrStart + (attr.name?.length ?? 0)), attrEnd);
            }
          }
          if (source.slice(end - 2, end) === "/>") {
            emit(" />");
          } else {
            emit(">");
            for (const child of node.children ?? []) emitBody(child);
            emit(`</${node.name ?? ""}>`);
          }
          return;
      }
    }
    for (const child of node.children ?? []) emitBody(child);
  }

  const statements = root.children?.filter(node => node.type === "mdxjsEsm") ?? [];
  for (const node of statements) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start !== undefined && end !== undefined && typeof node.value === "string") {
      emitValue(node.value, start, end);
      emit("\n;\n");
    }
  }

  let bodyName = "__metalmarkMdxContent";
  while (source.includes(bodyName)) bodyName += "_";
  if (!statements.some(declaresDefaultExport)) emit("export default ");
  emit(`function ${bodyName}() { return <>`);
  for (const node of root.children ?? []) {
    if (node.type !== "mdxjsEsm") emitBody(node);
  }
  emit("</>; }\n");

  const text = chunks.join("");
  const generatedLines = lineStarts(text, /\r\n|[\r\n\u2028\u2029]/gu);
  return {
    text,
    bodyName,
    originalLocation(line: number, column: number) {
      const offset = generatedLines[line - 1] + column - 1;
      const index = lastIndexAtOrBefore(copied.length, index => copied[index].generatedStart <= offset);
      const span = copied[index];
      if (!span || offset >= span.generatedStart + span.length) return undefined;
      const originalOffset = span.originalStart + offset - span.generatedStart;
      const originalLine = lastIndexAtOrBefore(originalLines.length, index => originalLines[index] <= originalOffset);
      return { line: originalLine + 1, column: originalOffset - originalLines[originalLine] + 1 };
    },
  };
}
