import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { inspectMappers } from "../../../project/content-mappers/mapped-sources.ts";
import type { SourceMappings } from "../../../project/content-mappers/source-mappings.ts";
import { insideDirectory } from "../../../project/project-files.ts";
import type { TypeScriptProjectContext } from "../../../project/typescript-project.ts";
import type { ProjectDiagnostic } from "../../../project/typescript-project-diagnostics.ts";

export interface Block {
  content: string;
  offset: number;
  lang: string;
  element: { start: number; end: number };
}

interface Expression {
  content?: string;
  loc: { start: { offset: number }; source: string };
}

interface Element {
  tag: string;
  tagType: number;
  loc: Expression["loc"];
  props: {
    type: number;
    name: string;
    loc: Expression["loc"];
    exp?: Expression;
    arg?: Expression & { isStatic: boolean };
    forParseResult?: { source: Expression; value?: Expression; key?: Expression; index?: Expression };
  }[];
}

// The analysed project's mapper supplies the SFC and template parsers. Keep its
// types local so native TypeScript projects need no Vue installation.
interface Parser {
  parse(text: string): {
    errors: { loc?: { start: { offset: number } }; message?: string }[];
    script?: Block & { src?: { text: string; offset: number } };
    scriptSetup?: Block;
    template?: Block;
  };
  resolveOptions(options: { onError(): void }): unknown;
  parseTemplate(text: string, options: unknown): unknown;
  forEachElementNode(root: unknown): Iterable<Element>;
  forEachInterpolationNode(root: unknown): Iterable<{ content: Expression }>;
}

const packageName = "@vue/content-mapper";

// The mapper exposes a template's inline content but drops its src attribute.
// Ask Vue for the attributes of this block only, without reading the external file.
function externalTemplateOffset(parser: Parser, source: string, template: Block) {
  const { start, end } = template.element;
  if (!source.slice(start, template.offset).includes("src")) return;
  const root = parser.parseTemplate(source.slice(start, end), parser.resolveOptions({ onError() {} }));
  const [block] = parser.forEachElementNode(root);
  const src = block?.props.find(prop => prop.type === 6 && prop.name === "src"); // Vue NodeTypes.ATTRIBUTE
  if (src) return start + src.loc.start.offset;
}

export function vueDocuments(context: TypeScriptProjectContext, sources: SourceMappings, diagnostics: ProjectDiagnostic[]) {
  if (!context.runExternalCode) return [];
  const candidates = [...sources.mapped.values()].filter(({ source, file }) =>
    !source.canonicalSourceFileName && file.endsWith(".vue") && source.contentMapper?.startsWith(packageName + "@"));
  if (!candidates.length) return [];

  const require = createRequire(context.configPath);
  const documents = [];
  for (const { package: name, mappedFiles, version } of inspectMappers(context)) {
    const active = new Set(mappedFiles);
    const identity = packageName + "@" + version;
    const matches = candidates.filter(m => active.has(m.file) && m.source.contentMapper === identity);
    if (!matches.length) continue;
    const manifest = require.resolve(name + "/package.json");
    const installed = JSON.parse(readFileSync(manifest, "utf8"));
    const entry = require.resolve(name);
    if (installed.name !== packageName || installed.version !== version || !insideDirectory(dirname(manifest), entry)) {
      throw new Error("Cannot verify the Vue parser for " + name);
    }
    const parser: Parser = require(entry);
    for (const mapping of matches) {
      const blocks = parser.parse(mapping.source.originalText);
      const { script, scriptSetup, template } = blocks;
      if (blocks.errors.length) {
        const { loc, message } = blocks.errors[0];
        diagnostics.push({
          code: "VUE_PARSE_ERROR", severity: "warning", file: mapping.file,
          ...(loc && mapping.originalLocation(loc.start.offset)),
          message: `${message ?? "Metalmark could not parse the Vue component."} Template dependencies may be missing.`,
        });
        continue;
      }
      if (!script && !scriptSetup && !template) continue;
      const unsupported = [script, scriptSetup].find(s => s && s.lang !== "ts" && s.lang !== "tsx");
      if (unsupported) {
        diagnostics.push({
          code: "VUE_UNSUPPORTED_SCRIPT", severity: "warning", file: mapping.file, ...mapping.originalLocation(unsupported.offset),
          message: "Vue dependency analysis requires TypeScript or TSX script blocks.",
        });
        continue;
      }
      const external = template && externalTemplateOffset(parser, mapping.source.originalText, template);
      if (external !== undefined) {
        diagnostics.push({
          code: "VUE_UNSUPPORTED_TEMPLATE", severity: "warning", file: mapping.file, ...mapping.originalLocation(external),
          message: "Metalmark cannot analyse external Vue templates. Template dependencies may be missing.",
        });
      }
      const inline = external === undefined ? template : undefined;
      const syntax = inline && templateSyntax(parser, inline);
      documents.push({ mapping, script, scriptSetup, template: inline, syntax });
    }
  }
  return documents;
}

export type VueDocument = ReturnType<typeof vueDocuments>[number];

// The mapper counts decoded UTF-16 units from each expression's start.
// Verify the entire conversion against Vue before relocating any token.
function mapEntities(parser: Parser, raw: string, text: string, offset: number, offsets: Map<number, number>) {
  const segments: { start: number; delta: number }[] = [];
  let decoded = "";
  let cursor = 0;
  for (const match of raw.matchAll(/&(?:#(?:x[\da-f]+|\d+)|[a-z][a-z0-9]*);/giu)) {
    // Use Vue's character reference rules for both named and numeric entities.
    const fragment = parser.parseTemplate(`<i :x="${match[0]}"/>`, parser.resolveOptions({ onError() {} }));
    const [element] = parser.forEachElementNode(fragment);
    decoded += raw.slice(cursor, match.index) + (element?.props[0]?.exp?.content ?? match[0]);
    cursor = match.index + match[0].length;
    segments.push({ start: decoded.length, delta: cursor - decoded.length });
  }
  if (decoded + raw.slice(cursor) !== text) return false;
  for (const [i, { start, delta }] of segments.entries()) {
    const end = segments[i + 1]?.start ?? text.length;
    for (let j = start; j < end; j++) offsets.set(offset + j, offset + j + delta);
  }
  return true;
}

function templateSyntax(parser: Parser, template: Block) {
  if (template.lang !== "html") return;
  let invalid = false;
  const root = parser.parseTemplate(template.content, parser.resolveOptions({ onError() { invalid = true; } }));
  if (invalid) return;
  const tags: { name: string; offset: number }[] = [];
  const expressions: { text: string; offset: number; directive: string }[] = [];
  const offsets = new Map<number, number>();
  const unmapped: number[] = [];
  function add({ loc, content }: Expression, directive: string) {
    const offset = template.offset + loc.start.offset;
    const text = content ?? loc.source;
    if (text !== loc.source && loc.source.includes("&")
      && !mapEntities(parser, loc.source, text, offset, offsets)) {
      unmapped.push(offset);
      return;
    }
    expressions.push({ text, offset, directive });
  }
  for (const element of parser.forEachElementNode(root)) {
    const offset = template.offset + element.loc.start.offset + 1;
    const component = element.tag === "component" || element.tag === "Component";
    for (const prop of element.props) {
      if (prop.arg && !prop.arg.isStatic) add(prop.arg, "argument");
      if (prop.name === "for") {
        if (prop.forParseResult) {
          const { source, value, key, index } = prop.forParseResult;
          add(source, "for");
          for (const pattern of [value, key, index]) if (pattern) add(pattern, "pattern");
        }
      } else if (prop.name === "slot") {
        if (prop.exp) add(prop.exp, "pattern");
      } else if (component && prop.name === "bind" && prop.arg?.isStatic && prop.arg.loc.source === "is") {
        add(prop.exp ?? prop.arg, "component");
      } else if (prop.exp) {
        add(prop.exp, prop.name);
      } else if (prop.name === "bind" && prop.arg?.isStatic) add(prop.arg, "bind");
    }
    // A registered tag is resolved independently of loop variables. Expressions
    // such as :is="Badge" still use the checker's lexical binding.
    if (element.tagType === 1 && !component) tags.push({ name: element.tag, offset });
  }
  for (const node of parser.forEachInterpolationNode(root)) add(node.content, "interpolation");
  return { tags, expressions, offsets, unmapped };
}
