import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { runCli } from "../../../fixtures/run-cli.ts";
import { writerQuery } from "./edits.ts";
import type { Diagnostic, MatrixProject } from "./project.ts";

export function checkDependencyDiagnostics({ path, configPath, check, report, fixture: { files } }: MatrixProject) {
  const dependency = "node_modules/vitest/index.d.ts";
  const dependencyPath = join(path, dependency);
  const basePath = join(path, "base.json");
  const compiler = fileURLToPath(new URL("../../../../node_modules/typescript/bin/tsc", import.meta.url));
  const expectedDiagnostic: Diagnostic = {
    code: "TS2304", severity: "error", message: "Cannot find name 'MissingAuditType'.", file: dependency, line: 2, column: 27,
  };
  writeFileSync(dependencyPath, files[dependency] + "\nexport type AuditResult = MissingAuditType;");
  for (const skipLibCheck of [false, true]) {
    const { compilerOptions } = JSON.parse(files["base.json"]);
    writeFileSync(basePath, JSON.stringify({ compilerOptions: { ...compilerOptions, skipLibCheck } }));
    const result = runCli(compiler, path, ["--noEmit", "--pretty", "false", "-p", configPath], 30_000);
    const expected = skipLibCheck ? [] : [expectedDiagnostic];
    const tscDiagnostic = `${dependency}(2,27): error TS2304: ${expectedDiagnostic.message}`;
    check("diagnostics.skip-lib-check." + skipLibCheck, skipLibCheck ? result.status === 0 && !result.stdout.trim() : result.status === 2 && result.stdout.trim() === tscDiagnostic,
      `compiler dependency diagnostics with skipLibCheck=${skipLibCheck}`);
    const inspected = report<{ diagnostics?: Diagnostic[]; sourceFiles: string[] }>("inspect");
    check("diagnostics.skip-lib-check." + skipLibCheck, !inspected.sourceFiles.includes(dependency), "checked declaration stays outside the local source inventory");
    for (const [command, diagnosticReport] of [
      ["inspect", inspected],
      ["impact", report<{ diagnostics?: Diagnostic[] }>("impact", ...writerQuery)],
    ] as const) {
      check("diagnostics.skip-lib-check." + skipLibCheck, isDeepStrictEqual(diagnosticReport.diagnostics ?? [], expected), `${command} dependency diagnostics with skipLibCheck=${skipLibCheck}`);
    }
  }
  writeFileSync(basePath, files["base.json"]);
  writeFileSync(dependencyPath, files[dependency]);
  const restored = report<{ diagnostics?: Diagnostic[] }>("inspect");
  check("diagnostics.recovery", !restored.diagnostics?.length, "removed declaration error clears diagnostics");
}

export function checkSignatureDiagnostics({ path, check, report, fixture: { files, roots, probes } }: MatrixProject) {
  writeFileSync(join(path, "model.ts"), files["model.ts"].replace("function price()", "function price(required: number)"));
  const modified = report<{ diagnostics?: { code: string; file: string; line: number }[] }>("inspect");
  for (const file of roots) {
    const call = probes.find(p => p.file === file && p.from === "function:" + file + "#invoke")!;
    check("diagnostics.signature-change." + file, !!modified.diagnostics?.some(d => d.file === file && d.line === call.line && d.code === "TS2554"), "signature change diagnostic in " + file);
  }
}
