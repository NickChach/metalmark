import { createTempDirectory } from "./temp-directory.ts";
import { writeTypeScriptProject } from "./write-typescript-project.ts";

export function singleFileProject(
  file: string,
  source: readonly string[],
  compilerOptions?: Readonly<Record<string, unknown>>,
): Disposable & { configPath: string } {
  using resources = new DisposableStack();
  const { path } = resources.use(createTempDirectory("single-file"));
  const configPath = writeTypeScriptProject(path, { compilerOptions, files: [file] }, { [file]: source.join("\n") });
  const fixture = resources.move();
  return { configPath, [Symbol.dispose]: () => fixture.dispose() };
}
