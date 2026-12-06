import { realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { ScriptKind, SyntaxKind } from "typescript/ast";
import { isFunctionDeclaration } from "typescript/ast/is";
import { isExternalModule } from "typescript/ast/utils";
import { resolveAlias } from "../../analysis/syntax/typescript-bindings.ts";
import type { TypeScriptProjectContext } from "../../project/typescript-project.ts";
import { collectMovedDependencies, findDestinationBinding, verifyMovedReferences } from "./typescript-move-dependencies.ts";
import { checkRewiredNamedLinks, moduleSpecifierForMove, rewiredNamedLinks } from "./typescript-move-imports.ts";
import type { TransformationMode } from "./typescript-rename-experiment.ts";
import { runSourceTransformation, type SourceEdit } from "./typescript-source-edits.ts";
import { findFunction } from "./typescript-transformation-targets.ts";

function findDestination(context: TypeScriptProjectContext, file: string) {
  const path = resolve(dirname(context.configPath), file);
  const destination = context.sourceFiles.includes(path) ? context.project.program.getSourceFile(path) : undefined;
  if (!destination || destination.isDeclarationFile
    || (destination.scriptKind !== ScriptKind.TS && destination.scriptKind !== ScriptKind.TSX)
    || !isExternalModule(destination)) {
    throw new Error("--move-to requires an existing TypeScript module in the selected project.");
  }
  return destination;
}

export function moveTypeScriptFunction(
  configFile: string, symbolId: string, destinationFile: string, mode: TransformationMode,
) {
  if (!destinationFile.trim()) throw new Error("--move-to requires a destination file.");

  const report = runSourceTransformation(configFile, context => {
    const { source, node } = findFunction(context, symbolId);
    if (!node.name || !node.body || !isExternalModule(source)
      || !node.modifiers?.some(({ kind }) => kind === SyntaxKind.ExportKeyword)
      || node.modifiers.some(({ kind }) => kind === SyntaxKind.DefaultKeyword)) {
      throw new Error("Move requires a named function with a body and a direct named export.");
    }
    const destination = findDestination(context, destinationFile);
    const originPath = source.fileName;
    const destinationPath = destination.fileName;
    if (realpathSync.native(originPath) === realpathSync.native(destinationPath)) {
      throw new Error("Choose a destination different from the original module.");
    }

    const name = node.name.text;
    const { checker, program } = context.project;
    const destinationModule = checker.getSymbolAtLocation(destination);
    if (mode === "coordinated" && (findDestinationBinding(checker, destination, name)
      || (destinationModule && checker.getMemberInModuleExports(destinationModule, name)))) {
      throw new Error(`The destination already declares, imports, or exports "${name}".`);
    }

    const edits: SourceEdit[] = [];
    let forwarding = "";
    let dependencyImports: string[] = [];
    let references = new Map<number, string>();
    const redirected = new Map<string, string[]>();
    if (mode === "coordinated") {
      const toOrigin = moduleSpecifierForMove(program, destination, source);
      const toDestination = moduleSpecifierForMove(program, source, destination);
      const dependencies = collectMovedDependencies(checker, source, destination, node, toOrigin);
      ({ imports: dependencyImports, references } = dependencies);
      edits.push(...dependencies.removals);
      forwarding = `import { ${name} } from ${toDestination};\nexport { ${name} };`;
      for (const path of context.sourceFiles) {
        const file = program.getSourceFile(path);
        if (!file) continue;
        const rewrites = rewiredNamedLinks(program, checker, file, source, destination, name);
        if (path === destinationPath && rewrites.length) {
          throw new Error("The destination already imports or re-exports the function under another name.");
        }
        if (rewrites.length) {
          redirected.set(path, rewrites.flatMap(({ links }) => links));
          edits.push(...rewrites.map(({ edit }) => edit));
        }
      }
    }

    // Separate the insertion even when the last statement has no terminator or ends in a line comment.
    const start = node.getStart(source, true);
    const text = source.text.slice(start, node.end);
    const prefix = "\n\n" + (dependencyImports.length ? dependencyImports.join("\n") + "\n\n" : "");
    const insertion = destination.text.length;
    edits.push(
      { source, start, end: node.end, replacement: forwarding },
      { source: destination, start: insertion, end: insertion, replacement: prefix + text + "\n" },
    );
    const declarationStart = insertion + prefix.length + node.getStart(source) - start;
    if (mode === "isolated") return { edits };

    return {
      edits,
      validate({ project: { checker, program } }) {
        const destination = program.getSourceFile(destinationPath);
        const moved = destination?.statements.filter(isFunctionDeclaration).find(statement =>
          statement.getStart(destination) === declarationStart && statement.name?.text === name);
        if (!destination || !moved) throw new Error("The coordinated move did not produce the expected declaration.");

        const origin = program.getSourceFile(originPath);
        for (const file of [destination, origin]) {
          const module = file && checker.getSymbolAtLocation(file);
          const exported = module && checker.getMemberInModuleExports(module, name);
          if (!resolveAlias(checker, exported)?.declarations.some(handle => handle.resolve() === moved)) {
            throw new Error(`The coordinated move could not resolve "${name}" through ${file?.fileName ?? originPath}.`);
          }
        }
        for (const [path, links] of redirected) {
          const source = program.getSourceFile(path);
          if (!source) throw new Error(`The edited project could not load ${path}.`);
          checkRewiredNamedLinks(checker, source, destination, moved, name, links);
        }

        verifyMovedReferences(checker, moved, name, references);
      },
    };
  });

  return { ...report, operation: "move", symbolId, destination: destinationFile, mode };
}
