import { dirname, relative, sep } from "node:path";
import { insideDirectory } from "../../project/project-files.ts";
import type { TypeScriptProjectContext } from "../../project/typescript-project.ts";

export function* discoverMdx(
  { configPath, project, files }: TypeScriptProjectContext,
) {
  if (project.parsedCommandLine.fileNames.length === 0 && project.parsedCommandLine.projectReferences?.length) return;
  const root = dirname(configPath);
  const { outDir, declarationDir } = project.program.getCompilerOptions();
  const outputDirectories = [outDir, declarationDir].filter(path => path !== undefined).filter(path => path !== root);
  const excludedName = (name: string) => name.startsWith(".") || ["node_modules", "bower_components", "jspm_packages"].includes(name);
  function inScope(path: string) {
    return insideDirectory(root, path) && !relative(root, path).split(sep).some(excludedName)
      && !outputDirectories.some(directory => insideDirectory(directory, path));
  }

  const documents = Array.from(files.paths(".mdx", inScope));
  for (const path of documents.sort()) {
    const text = files.readFile(path);
    if (text === undefined) continue;
    const projectedPath = `${path}.tsx`;
    yield { path, text: text.replace(/^\uFEFF/u, ""), projectedPath, collision: files.fileExists(projectedPath) };
  }
}
