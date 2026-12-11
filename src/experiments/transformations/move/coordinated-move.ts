import type { FunctionDeclaration, SourceFile } from "typescript/ast";
import { isFunctionDeclaration } from "typescript/ast/is";
import { resolvesToDeclaration } from "../../../analysis/syntax/typescript-bindings.ts";
import type { TypeScriptProjectContext } from "../../../project/typescript-project.ts";
import { checkRewiredNamedLinks, rewiredNamedLinks } from "./module-links.ts";
import { moduleSpecifierForMove } from "./module-specifiers.ts";
import { collectMovedDependencies, findDestinationBinding, verifyMovedReferences } from "./move-dependencies.ts";

export function planCoordinatedMove(
  context: TypeScriptProjectContext, source: SourceFile, destination: SourceFile, node: FunctionDeclaration, name: string,
) {
  const { checker, program } = context.project;
  const binding = node.name && checker.getSymbolAtLocation(node.name);
  if (binding?.declarations.some(handle => handle.resolve() !== node)) {
    throw new Error("A coordinated move requires a function without merged declarations.");
  }
  const originPath = source.fileName;
  const destinationPath = destination.fileName;
  const destinationModule = checker.getSymbolAtLocation(destination);
  if (findDestinationBinding(checker, destination, name)
    || (destinationModule && checker.getMemberInModuleExports(destinationModule, name))) {
    throw new Error(`The destination already declares, imports, or exports "${name}".`);
  }
  const toOrigin = moduleSpecifierForMove(program, destination, source);
  const toDestination = moduleSpecifierForMove(program, source, destination);
  const dependencies = collectMovedDependencies(
    checker, source, destination, node, toOrigin, program.getCompilerOptions().verbatimModuleSyntax,
  );
  const edits = [...dependencies.edits];
  const forwarding = `import { ${name} } from ${toDestination};\nexport { ${name} };`;
  const redirected = new Map<string, string[]>();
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

  return {
    edits,
    forwarding,
    imports: dependencies.imports,
    validate({ project: { checker, program } }: TypeScriptProjectContext, declarationStart: number) {
      const destination = program.getSourceFile(destinationPath);
      const moved = destination?.statements.filter(isFunctionDeclaration).find(statement =>
        statement.getStart(destination) === declarationStart && statement.name?.text === name);
      if (!destination || !moved) throw new Error("The coordinated move did not produce the expected declaration.");

      const origin = program.getSourceFile(originPath);
      for (const file of [destination, origin]) {
        const module = file && checker.getSymbolAtLocation(file);
        const exported = module && checker.getMemberInModuleExports(module, name);
        if (!resolvesToDeclaration(checker, exported, moved)) {
          throw new Error(`The coordinated move could not resolve "${name}" through ${file?.fileName ?? originPath}.`);
        }
      }
      for (const [path, links] of redirected) {
        const source = program.getSourceFile(path);
        if (!source) throw new Error(`The edited project could not load ${path}.`);
        checkRewiredNamedLinks(checker, source, destination, moved, name, links);
      }

      verifyMovedReferences(checker, moved, name, dependencies.references);
    },
  };
}
