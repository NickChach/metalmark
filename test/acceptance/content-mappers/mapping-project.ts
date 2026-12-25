import assert from "node:assert/strict";
import { SpanMapFeature, SpanMapKind, type SpanMapSegmentTuple } from "typescript/ast";
import { config, panel, project } from "./project.ts";

interface Segment {
  original: string;
  generated?: string;
  kind?: SpanMapKind;
  features?: SpanMapFeature;
}

// Literal strings are generated only. A segment names a unique piece of the original
// document. Reusing the same piece creates multiple compiler projections of one site.
export function output(document: string, ...parts: (string | Segment)[]) {
  let text = "";
  const mappings: SpanMapSegmentTuple[] = [];
  for (const part of parts) {
    if (typeof part === "string") {
      text += part;
      continue;
    }
    const { original, generated = original, kind = SpanMapKind.Verbatim, features } = part;
    const start = document.indexOf(original);
    assert.ok(start >= 0 && start === document.lastIndexOf(original), "Expected unique fragment " + original);
    const tuple: SpanMapSegmentTuple = [text.length, generated.length, start, original.length, kind];
    if (features !== undefined) tuple.push(features);
    mappings.push(tuple);
    text += generated;
  }
  return { text, extension: ".ts", mappings };
}

const money = 'import { price } from "./money"\n';
const script = money + 'import "authored"\r\n'
  + 'export function __VLS_quote(n: number) {\r\n'
  + '  /*💶*/ return price(n) + String(n)\n'
  + '}\n';
export const document = '<panel>\r\n\r\n<script>' + script + '</script>\n</panel>';
export const shifted = '\n\n\n' + document;
function scriptOutput(source: string) {
  return output(source,
    'import "synthetic"\nfunction prepare() { return price(0) }\n'
    + 'type Model = { value: number }\nconst wrapper = prepare()\n',
    { original: script, features: SpanMapFeature.All & ~SpanMapFeature.Rename },
    'export default function component() { return String(wrapper) }\n');
}

export const repeat = "src/Repeat.panel";
const expressions = '🙂 price(1);price(2)\r\nprice(3)';
const first = { original: "price(1)" };
const second = { original: "price(2)" };
const repeated = {
  ...output(expressions, money, first, ";", first, ";", second, ";\n"),
  supplemental: [output(expressions, money, first, ";", { original: "price(3)" }, ";\nexport const extra = price(4)")],
};

export const fidelity = "src/Fidelity.panel";
const references = [
  "export const selected = unit-price",
  "export const split = pri|ce;",
  "export const hidden = price",
  "export const visible = [price!]",
  "export const masked = price",
  "export const ambiguous = unit-cost",
  "export const retained = tax",
].join("\n");
const bindings = output(references, money + 'import { tax } from "./tax"\n',
  { original: "export const selected = " }, { original: "unit-price", generated: "price", kind: SpanMapKind.Alias }, "\n",
  { original: "export const split = pri" }, { original: "ce;" }, "\n",
  { original: "export const hidden = price", features: SpanMapFeature.All & ~SpanMapFeature.References }, "\n",
  { original: "export const visible = ", features: SpanMapFeature.All & ~SpanMapFeature.References },
  { original: "price!" }, "\n",
  { original: "export const masked = price", features: SpanMapFeature.None }, "\n",
  { original: "export const ambiguous = " }, "true ? ",
  { original: "unit-cost", generated: "price", kind: SpanMapKind.Atom }, " : ",
  { original: "unit-cost", generated: "tax", kind: SpanMapKind.Atom }, "\n",
  { original: "export const retained = tax" }, "\n", { original: "tax" }, "(42)\n");

export const empty = "src/Empty.panel";
export const generated = "src/Generated.panel";
export const documents = {
  [panel]: document, [repeat]: expressions, [fidelity]: references, [empty]: "", [generated]: "<blank/>",
};

export function mapperConfig(projections: Record<string, unknown>) {
  const outputs = Object.fromEntries(Object.entries(projections).map(([text, result]) => ["input:" + text, result]));
  return JSON.stringify({ ...config, contentMappers: [{ package: "panel-mapper", options: { outputs } }] });
}

export function mappingProject() {
  const outputs = {
    [document]: scriptOutput(document), [shifted]: scriptOutput(shifted),
    [expressions]: repeated, [references]: bindings,
    "": output("", "export const fromEmpty = 1"),
    "<blank/>": output("<blank/>", money + "export const fromBlank = price(5)"),
  };
  return project({
    ...documents,
    "tsconfig.json": mapperConfig(outputs),
    "src/tax.ts": "export function tax(n: number) { return n }\n",
    "src/native.ts": money + "export const total = price(6)\n",
    "node_modules/authored/index.d.ts": "export {}",
    "node_modules/synthetic/index.d.ts": "export {}",
  });
}

export function partialProject() {
  const heading = "export function total(n: number) {";
  const value = "export const selected = ";
  const expression = "price(7)";
  const original = [
    '"fabricated"', heading + " return price(n) }", value + "choice", expression,
  ].join("\r");
  const main = output(original,
    money, "import ", { original: '"fabricated"' }, "\n",
    "type InternalResult = { value: number }\nconst helper = null! as InternalResult\n",
    { original: heading }, "\nvoid 0;\n", { original: " return pri" }, { original: "ce(n) }" }, "\n",
    { original: value }, "helper\n", { original: expression }, "\n");
  const supplemental = [
    output(original, 'import { price } from "external"\n', { original: expression }, "\n"),
    output(original, money, "declare const n: number\n", { original: "price(n)" }, "\n"),
  ];
  return project({
    [panel]: original,
    "tsconfig.json": mapperConfig({ [original]: { ...main, supplemental } }),
    "node_modules/fabricated/index.d.ts": "export {}",
    "node_modules/external/index.d.ts": "export function price(n: number): string",
  });
}

export function conflictingAliasProject() {
  const header = "export const selected = ";
  const original = header + "price";
  const main = output(original, money, { original });
  const extra = output(original, 'import { tax } from "./tax"\n', { original: header },
    { original: "price", generated: "tax", kind: SpanMapKind.Alias });
  return project({
    [panel]: original,
    "tsconfig.json": mapperConfig({ [original]: { ...main, supplemental: [extra] } }),
    "src/tax.ts": "export function tax(n: number) { return n }\n",
  });
}
