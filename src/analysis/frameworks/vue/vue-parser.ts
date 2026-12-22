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
}

interface Expression {
  loc: { start: { offset: number }; source: string };
}

interface Element {
  tag: string;
  tagType: number;
  loc: Expression["loc"] & { end: { offset: number } };
  props: {
    name: string;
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
    script?: Block;
    scriptSetup?: Block;
    template?: Block;
  };
  resolveOptions(options: { onError(): void }): unknown;
  parseTemplate(text: string, options: unknown): unknown;
  forEachElementNode(root: unknown): Iterable<Element>;
  forEachInterpolationNode(root: unknown): Iterable<{ content: Expression }>;
}

const packageName = "@vue/content-mapper";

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
      documents.push({ mapping, parser, script, scriptSetup, template });
    }
  }
  return documents;
}

export type VueDocument = ReturnType<typeof vueDocuments>[number];

export function templateSyntax(parser: Parser, template: Block) {
  if (template.lang !== "html") return;
  let invalid = false;
  const root = parser.parseTemplate(template.content, parser.resolveOptions({ onError() { invalid = true; } }));
  if (invalid) return;
  const tags: { name: string; offset: number; local: boolean }[] = [];
  const scopes: { end: number; names: string[] }[] = [];
  const expressions: { text: string; offset: number; directive: string }[] = [];
  function add({ loc }: Expression, directive: string) {
    expressions.push({ text: loc.source, offset: template.offset + loc.start.offset, directive });
  }
  for (const element of parser.forEachElementNode(root)) {
    const offset = template.offset + element.loc.start.offset + 1;
    while (scopes.length && scopes.at(-1)!.end <= element.loc.start.offset) scopes.pop();
    for (const prop of element.props) {
      if (prop.arg && !prop.arg.isStatic) add(prop.arg, "argument");
      if (prop.name === "for") {
        if (!prop.forParseResult) continue;
        const { source, value, key, index } = prop.forParseResult;
        add(source, "for");
        const names = [value, key, index].flatMap(alias => alias ? [alias.loc.source.trim()] : []);
        scopes.push({ end: element.loc.end.offset, names });
      } else if (prop.exp && prop.name !== "slot") {
        const dynamic = element.tag === "component" && prop.name === "bind" && prop.arg?.loc.source === "is";
        add(prop.exp, dynamic ? "component" : prop.name);
      } else if (!prop.exp && prop.name === "bind" && prop.arg?.isStatic) add(prop.arg, "bind");
    }
    // Options API tags can be emitted entirely as type lookups even when
    // shadowed. A loop-local name cannot establish a registration by spelling.
    if (element.tagType === 1 && element.tag !== "component") {
      const local = scopes.some(scope => scope.names.includes(element.tag.split(".")[0]));
      tags.push({ name: element.tag, offset, local });
    }
  }
  for (const node of parser.forEachInterpolationNode(root)) add(node.content, "interpolation");
  return { tags, expressions };
}
