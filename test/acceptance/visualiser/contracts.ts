import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { isBuiltin } from "node:module";
import { promisify } from "node:util";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";
import { isExpressionStatement, isImportDeclaration, isNamedImports, isStringLiteral } from "typescript/ast/is";
import { ModuleKind } from "typescript/sync";
import { collectImportSites } from "../../../src/analysis/relationships/imports/import-sites.ts";
import { resolveLiteralModule } from "../../../src/analysis/syntax/typescript-imports.ts";
import { withTypeScriptProject } from "../../../src/project/compiler.ts";

const root = resolve(import.meta.dirname, "../../..");
const config = join(root, "visualiser/tsconfig.json");

test("visualiser typechecks with no unused contract imports", async () => {
  await promisify(execFile)(process.execPath, [
    "visualiser/node_modules/typescript/bin/tsc", "-p", config, "--noEmit", "--noUnusedLocals", "--incremental", "false",
  ], { cwd: root, encoding: "utf8", timeout: 60_000 });
});

const { dependencies, clients } = withTypeScriptProject(config, context => {
  const dependencies = [];
  const clients = new Set<string>();
  for (const file of context.sourceFiles) {
    const from = relative(root, file);
    if (!from.startsWith("visualiser/") && !graphModule(from)) continue;
    if (/\.(test|d)\.tsx?$/.test(from) || from.startsWith("visualiser/.next/")) continue;
    const source = context.project.program.getSourceFile(file);
    assert.ok(source, file);
    const first = source.statements[0];
    if (first && isExpressionStatement(first) && isStringLiteral(first.expression)
      && first.expression.text === "use client") clients.add(from);
    for (const { syntax, kind, specifierNode } of collectImportSites(source, context, new Set())) {
      if (!specifierNode) continue;
      const resolved = resolveLiteralModule(context, specifierNode, ModuleKind.ESNext);
      const target = resolved && !resolved.isExternalLibraryImport
        ? relative(root, resolved.resolvedFileName) : specifierNode.text;
      const bindings = isImportDeclaration(syntax) && syntax.importClause?.namedBindings;
      const names = bindings && isNamedImports(bindings)
        ? bindings.elements.map(binding => (binding.propertyName ?? binding.name).text) : [];
      dependencies.push({ from, target, names, kind });
    }
  }
  return { dependencies, clients };
});

const model = dependencies.filter(edge => edge.from.startsWith("visualiser/report-model/"));
function graphModule(file: string) {
  return file === "src/graph.ts" || file.startsWith("src/graph/");
}

test("report model uses both public dashboard contracts", () => {
  const types = model.filter(edge => edge.target === "src/reporting.ts" && edge.kind === "type-only")
    .flatMap(edge => edge.names);
  const required = ["DashboardProjectReport", "DashboardComparisonReport"];
  assert.deepEqual(required.filter(name => !types.includes(name)), [], "Missing type imports from src/reporting.ts");
});

test("report model has no private engine or server imports", () => {
  assert.deepEqual(model.filter(({ target }) => (target.startsWith("src/") && !graphModule(target)
    && target !== "src/reporting.ts") || /^typescript(?:\/|$)/.test(target)), []);
});

test("client shares graph traversal and cycles without loading compiler or server modules", () => {
  // Follow runtime edges only. Public report types can themselves refer to compiler-owned types.
  const reachable = new Set(clients);
  const shared = new Set<string>();
  const forbidden = [];
  for (const file of reachable) {
    for (const edge of dependencies) {
      if (edge.from !== file || edge.kind === "type-only") continue;
      const { target } = edge;
      if (graphModule(target) || target.startsWith("visualiser/")) {
        reachable.add(target);
        if (graphModule(target) && file.startsWith("visualiser/")) {
          for (const name of edge.names) shared.add(name);
        }
      } else if (target.startsWith("src/") || isBuiltin(target) || /^(typescript|@mdx-js\/mdx)(\/|$)/.test(target)) {
        forbidden.push(edge);
      }
    }
  }
  assert.deepEqual(forbidden, []);
  for (const name of ["traceDependents", "findDependencyCycles"]) assert.ok(shared.has(name), name);
});
