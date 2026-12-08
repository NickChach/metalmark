import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { MatrixProject, SymbolsReport } from "./project.ts";

export function checkSymbols({ check, fixture: { roots, files } }: MatrixProject, symbols: SymbolsReport, nodeIds: ReadonlySet<string>) {
  const { parameterSignatures } = symbols;
  for (const file of roots) {
    const identity = (kind: string, name: string) => kind + ":" + file + "#" + name;
    const declarations = [
      ["function", "invoke", "invoke()"], ["variable", "fallback", "fallback ="],
      ["class", "Field", "Field {"], ["property", "Field%23n", "n ="],
      ["method", "Owner%23m", "m()"], ["type-alias", "Alias", "Alias ="],
      ["interface", "Holder", "Holder {"], ["enum", "Code", "Code {"],
      ["enum-member", "Code.Ok", "Ok ="], ["property", "Wrapped%23count", "count:", "type Wrapped"],
      ["variable", "unrelated", "unrelated"],
    ];
    if (file === "named.tsx") {
      declarations.push(["property", "WithParameter%23total", "total ="], ["method", "Signed%23-1", "[-1]"]);
      check("symbols.declarations." + file, !nodeIds.has(identity("property", "WithParameter%23plain")), "plain constructor parameter has no property node");
      check("symbols.declarations." + file, symbols.symbols.find(s => s.id === identity("property", "WithParameter%23total"))?.inferredType === "number",
        "inferred constructor parameter property type");
    }
    const lines = files[file].split("\n");
    for (const [kind, name, token, context] of declarations) {
      const line = lines.findIndex(s => s.includes(token) && (!context || s.startsWith(context)));
      assert.ok(line >= 0);
      const symbol = symbols.symbols.find(s => s.id === identity(kind, name));
      check("symbols.declarations." + file, symbol?.file === file && symbol.line === line + 1 && symbol.column === lines[line].indexOf(token) + 1,
        "symbol identity and location: " + identity(kind, name));
    }
    check("symbols.declarations." + file, symbols.symbols.find(s => s.id === identity("property", "Field%23n"))?.inferredType === "number",
      "inferred field type in " + file);
    const settings = symbols.symbols.find(s => s.id === identity("property", "settings.amount"));
    const settingsLine = lines.findIndex(line => line.startsWith("const settings ="));
    check("symbols.declarations." + file, settings?.file === file && settings.inferredType === "number" && settings.line === settingsLine + 1
      && settings.column === lines[settingsLine].indexOf("[") + 1, "computed property identity, type and location in " + file);
    const shadowLine = lines.findIndex(line => line.startsWith("function shadow("));
    assert.ok(shadowLine >= 0);
    const expectedSignature = {
      kind: "FunctionDeclaration", name: "shadow", file, line: shadowLine + 1, column: 1,
      ownerIds: [identity("function", "shadow")],
      parameters: [{ name: "price", type: "() => number", optional: false, rest: false, hasDefault: false }],
    };
    check("symbols.parameters." + file, Array.isArray(parameterSignatures) && parameterSignatures.some(signature => isDeepStrictEqual(signature, expectedSignature)),
      "shadow parameter signature in " + file);
  }
}

export function checkLineShift({ path, clean, check, fixture: { files } }: MatrixProject, symbols: SymbolsReport) {
  writeFileSync(join(path, "model.ts"), "\n" + files["model.ts"]);
  const shifted = clean<SymbolsReport>("symbols");
  check("symbols.line-shift", shifted.symbols.length === symbols.symbols.length && symbols.symbols.every(s => shifted.symbols.some(n =>
    n.id === s.id && n.column === s.column && n.line === s.line + Number(s.file === "model.ts"))), "IDs survive line shifts");
  writeFileSync(join(path, "model.ts"), files["model.ts"]);
}
