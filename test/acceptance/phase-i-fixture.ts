import assert from "node:assert/strict";

interface Location { file: string; line: number; column: number }
interface Probe extends Location { kind: string; from: string; to: string; present: boolean }

export function buildPhaseIFixture({ assertedKeys = false } = {}) {
  const key = (name: string) => `"${name}"${assertedKeys ? " as const" : ""}`;
  const files: Record<string, string> = {
    "base.json": JSON.stringify({
      compilerOptions: {
        strict: true, types: [], module: "esnext", moduleResolution: "bundler", jsx: "preserve", experimentalDecorators: true,
      },
    }),
    "model.ts": [
      "export function price() { return 1; }",
      "export const Card = () => null;",
      "export interface Shape { count: number }",
      "export class Base { static run() { return 1; } }",
      "export const box: Shape = { count: 1 };",
    ].join("\n"),
    "barrel.ts": 'export * from "./model";',
    "node_modules/vitest/package.json": '{"name":"vitest","types":"index.d.ts"}',
    "node_modules/vitest/index.d.ts": "interface Register { (name: string, cb: () => void): void; only: Register } export declare const it: Register, describe: Register;",
    "excluded.ts": "export const excluded = true;",
  };
  const price = "function:model.ts#price";
  const shape = "interface:model.ts#Shape";
  const count = "property:model.ts#Shape%23count";
  const base = "class:model.ts#Base";
  const card = "variable:model.ts#Card";
  const probes: Probe[] = [];
  const roots: string[] = [];
  const transitive: { id: string; via: string }[] = [];

  // Each marker identifies the independently expected evidence column in the fixture.
  for (const form of ["named", "alias", "namespace", "barrel"] as const) {
    const file = form + ".tsx";
    roots.push(file);
    const module = form === "barrel" ? "barrel" : "model";
    const names = ["price", "Shape", "Base", "Card", "box"];
    const refs = names.map(name => form === "namespace" ? "api." + name : form === "alias" ? name + "Alias" : name);
    const [fn, type, cls, tag, obj] = refs;
    const bindings = names.map((name, i) => form === "alias" ? name + " as " + refs[i] : name);
    const imports = form === "namespace" ? "* as api" : "{ " + bindings.join(", ") + " }";
    const lines: string[] = [];
    function row(from: string, kind: string, to: string, marked: string, present = true) {
      const column = marked.indexOf("§") + 1;
      assert.ok(column > 0 && marked.indexOf("§", column) === -1);
      lines.push(marked.replace("§", ""));
      const probe = { from, kind, to, file, line: lines.length, column, present };
      probes.push(probe);
      return probe;
    }
    const id = (kind: string, name: string) => kind + ":" + file + "#" + name;
    const terminal = (ref: string) => ref.replace(/\w+$/, "§$&");
    const functionValue = form === "namespace" ? `§api[${key("price")}]` : '§' + fn;
    const classBase = form === "namespace" ? `(api[§${key("Base")}])` : terminal(cls);
    row("file:" + file, "IMPORTS", "file:" + module + ".ts", 'import ' + imports + ' from §"./' + module + '";');
    lines.push('import * as runner from "vitest";', "declare const flag: boolean, maybe: (() => number) | undefined;");
    row(id("function", "invoke"), "CALLS", price, 'export function invoke() { return §' + fn + '(); }');
    lines.push("export function entry() { return invoke(); }");
    transitive.push({ id: id("function", "entry"), via: id("function", "invoke") });
    row(id("method", "Owner%23m"), "CALLS", price, 'class Owner { m() { return [1].map(() => §' + fn + '()); } }');
    row(id("property", "Field%23n"), "CALLS", price, 'class Field { n = §' + fn + '(); }');
    row(id("class", "Ctor"), "CALLS", price, 'class Ctor { constructor(n = §' + fn + '()) {} }');
    row(id("enum-member", "Code.Ok"), "CALLS", price, 'enum Code { Ok = §' + fn + '() }');
    row(id("variable", "factory"), "CALLS", base, 'const factory = () => §new ' + cls + '();');
    row(id("function", "staticCall"), "CALLS", "method:model.ts#Base.run", `function staticCall() { return §${cls}[${key("run")}](); }`);
    row(id("variable", "fallback"), "REFERENCES", price, `const fallback = maybe ?? ${functionValue};`);
    row(id("variable", "conditional"), "REFERENCES", price, 'const conditional = flag && §' + fn + ';');
    row(id("function", "defaulted"), "REFERENCES", price, 'function defaulted([f = §' + fn + ']: [(() => number)?]) { return f(); }');
    const defaultBinding = row(id("variable", "a"), "REFERENCES", price,
      'const { a = §' + fn + ', b: unrelated } = {} as { a?: () => number; b: string };');
    probes.push({ ...defaultBinding, from: id("variable", "unrelated"), present: false });
    row(id("function", "read"), "READS", count, 'function read() { return ' + obj + '.§count; }');
    const updateCount = row(id("function", "update"), "WRITES", count, `function update() { ${obj}[§${key("count")}]++; }`);
    probes.push({ ...updateCount, kind: "READS" });
    row(id("function", "dynamicKey"), "WRITES", count,
      `function dynamicKey(key: "count") { ${obj}[§(key as "count")]++; }`, false);
    row(id("function", "bind"), "READS", count, 'function bind({ §count: n }: ' + type + ') { return n; }');
    row(id("type-alias", "Alias"), "TYPE_DEPENDS_ON", shape, 'type Alias = Array<' + terminal(type) + '>;');
    row(id("property", "Holder%23value"), "TYPE_DEPENDS_ON", shape, 'interface Holder { value: ' + terminal(type) + ' }');
    row(id("variable", "inferred"), "TYPE_DEPENDS_ON", shape, 'const §inferred = ' + obj + ';');
    row(id("interface", "Extended"), "EXTENDS", shape, 'interface Extended extends ' + terminal(type) + ' {}');
    row(id("class", "Child"), "EXTENDS", base, `class Child extends ${classBase} {}`);
    row(id("class", "Impl"), "IMPLEMENTS", shape, 'class Impl implements ' + terminal(type) + ' { count = 0; }');
    row(id("class", "Page"), "RENDERS", card, 'class Page { view() { return [0].map(() => <§' + tag + ' />); } }');
    row("file:" + file, "TESTS", price, 'runner.describe("suite", () => runner.it.only("case", () => §' + fn + '()));');
    row("file:" + file, "TESTS", base, 'runner.it("make", () => §new ' + cls + '());');
    row(id("function", "shadow"), "CALLS", price, 'function shadow(price: () => number) { return §price(); }', false);
    row(id("function", "shadowTag"), "RENDERS", card, 'function shadowTag(Card: () => null) { return <§Card />; }', false);
    lines.push("interface Other { count: number }");
    row(id("function", "ambiguous"), "READS", count, 'function ambiguous(x: ' + type + ' | Other) { return x.§count; }', false);
    row(id("variable", "callable"), "CALLS", card, 'const callable = () => §' + tag + '();');
    row(id("function", "stored"), "CALLS", price, 'function stored() { const later = () => §' + fn + '(); return later; }', false);
    row(id("function", "argument"), "REFERENCES", price, 'function argument() { return [1].map(§' + fn + '); }');
    row(id("class", "Registry"), "REFERENCES", price, 'class Registry { handler = §' + fn + '; }');
    row(id("method", "Choose%23pick"), "REFERENCES", price, 'class Choose { pick() { return §' + fn + '; } }');
    row(id("property", "Cache%23stored"), "READS", count, 'class Cache { stored = ' + obj + '.§count; }');
    row(id("method", "Counter%23set"), "WRITES", count, 'class Counter { set() { ' + obj + '.§count = 4; } }');
    row(id("function", "assignment"), "READS", count, 'function assignment() { let n; ({ §count: n } = ' + obj + '); return n; }');
    row(id("function", "writeOnly"), "READS", count, 'function writeOnly() { ' + obj + '.§count = 4; }', false);
    row(id("type-alias", "Query"), "TYPE_DEPENDS_ON", price, 'type Query = typeof ' + terminal(fn) + ';');
    row(id("method", "Service%23run"), "TYPE_DEPENDS_ON", shape, 'class Service { run(x: ' + terminal(type) + ') { return x; } }');
    row(id("variable", "View"), "RENDERS", card, 'const View = () => <§' + tag + ' />;');
    row(id("class", "DeclaredBase"), "EXTENDS", base, 'declare class DeclaredBase extends ' + terminal(cls) + ' {}');
    row(id("class", "Contract"), "IMPLEMENTS", shape, 'abstract class Contract implements ' + terminal(type) + ' { abstract count: number; }');
    row("file:" + file, "TESTS", card, 'runner.it("callable", () => §' + tag + '());');
    row("file:" + file, "TESTS", "method:model.ts#Base.run", `runner.it("method", () => §${cls}[${key("run")}]());`);
    row("file:" + file, "IMPORTS", "file:model.ts", 'const load = () => import(§"./model");');
    lines.push('type Wrapped = ({ count: number });');
    row(id("function", "wrapped"), "READS", id("property", "Wrapped%23count"), 'function wrapped(x: Wrapped) { return x.§count; }');

    const renderDefault = row(id("variable", "rendered"), "RENDERS", card,
      'const { rendered = <§' + tag + ' />, sibling } = {} as { rendered?: unknown; sibling: string };');
    probes.push({ ...renderDefault, from: id("variable", "sibling"), present: false });

    const countField = id("property", "WithParameter%23total");
    const parameterDefault = row(countField, "CALLS", price,
      'class WithParameter { constructor(public total = §' + fn + '(), plain = 0) { type Local = typeof total; } }');
    probes.push({ ...parameterDefault, from: id("class", "WithParameter") });
    probes.push({
      ...parameterDefault, from: id("class", "WithParameter"), kind: "TYPE_DEPENDS_ON", to: countField, present: false,
    });
    const update = row(id("function", "tick"), "WRITES", countField,
      'function tick(x: WithParameter) { x.§total++; }');
    probes.push({ ...update, kind: "READS" });

    const objectCall = row(id("property", "settings.amount"), "CALLS", price,
      `const settings = { [${key("amount")}]: §${fn}() };`);
    probes.push({ ...objectCall, from: id("variable", "settings") });

    if (form === "named") {

      const signed = id("method", "Signed%23-1");
      row(signed, "CALLS", price, 'class Signed { [-1]() { return §' + fn + '(); } }');
      row(id("function", "signedCall"), "CALLS", signed, 'function signedCall(x: Signed) { return §x[-1](); }');
      transitive.push({ id: id("function", "signedCall"), via: signed });

      const enumRead = row(id("enum-member", "Level.High"), "READS", id("enum-member", "Level.Low"),
        'enum Level { Low = 1, High = §Low + 1 }');
      probes.push({ ...enumRead, from: id("enum", "Level") });
      probes.push({ ...enumRead, to: id("enum", "Level") });

      const objectRead = row(id("property", "snapshot.box"), "READS", "variable:model.ts#box",
        'const snapshot = ({ §' + obj + ' });');
      probes.push({ ...objectRead, from: id("variable", "snapshot") });

      lines.push('function key(): "run" { return "run"; }');
      row(id("class", "Computed"), "CALLS", id("function", "key"), 'class Computed { [§key()]() {} }');
      lines.push('function decorate(): ParameterDecorator { return () => {}; }');
      const decorator = row(id("class", "Decorated"), "CALLS", id("function", "decorate"),
        'class Decorated { run(@§decorate() x: number) { return x; } }');
      probes.push({ ...decorator, from: id("method", "Decorated%23run"), present: false });

      lines.push("function Button(props: { onClick: () => number }) { return null; }");
      row(id("function", "Toolbar"), "REFERENCES", price,
        'function Toolbar() { return <Button onClick={§' + fn + '} />; }');
      row(id("variable", "ready"), "CALLS", price, 'const ready = (() => §' + fn + '())();');

      const first = id("enum-member", "Stage.First");
      const next = id("enum-member", "Stage.Next");
      const last = id("enum-member", "Stage.Last");
      const autoIncrement = row(next, "READS", first, "enum Stage { First = 4, §Next, Last, Reset = 9, AfterReset }");
      const enumLine = lines[autoIncrement.line - 1];
      probes.push(
        { ...autoIncrement, from: last, to: next, column: enumLine.indexOf("Last") + 1 },
        { ...autoIncrement, from: id("enum-member", "Stage.Reset"), to: last, present: false },
        { ...autoIncrement, from: id("enum-member", "Stage.AfterReset"), to: id("enum-member", "Stage.Reset"),
          column: enumLine.indexOf("AfterReset") + 1 },
      );
      row(id("function", "stage"), "READS", last, "function stage() { return Stage.§Last; }");

      lines.push('declare const choices: { one: number; two: number };',
        'function pickKey(): "one" { return "one"; }');
      const computedBinding = row(id("variable", "picked"), "CALLS", id("function", "pickKey"),
        "const { [§pickKey()]: picked, two } = choices;");
      probes.push({ ...computedBinding, from: id("variable", "two"), present: false });
      lines.push("function getTwo() { return two; }");

      const total = id("property", "Accessor%23total");
      const getter = row(total, "CALLS", price, 'class Accessor { get total() { return §' + fn + '(); } set total(n: number) {} }');
      probes.push({ ...getter, from: id("class", "Accessor") });
      row(id("function", "readAccessor"), "READS", total, "function readAccessor(x: Accessor) { return x.§total; }");
      row(id("function", "writeAccessor"), "WRITES", total, "function writeAccessor(x: Accessor) { x.§total = 1; }");

      lines.push("function format(parts: TemplateStringsArray) { return parts[0]; }");
      row(id("variable", "label"), "CALLS", id("function", "format"), 'const label = §format`total`;');
      row(id("type-alias", "CountType"), "TYPE_DEPENDS_ON", count, 'type CountType = ' + type + '[§"count"];');
    }

    files[file] = lines.join("\n");
  }

  files["tsconfig.json"] = JSON.stringify({ extends: "./base.json", files: roots });
  return { files, roots, probes, transitive, price };
}
