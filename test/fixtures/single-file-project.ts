import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFixtureFiles } from "./write-fixture-files.ts";

export function singleFileProject(
  file: string,
  source: readonly string[],
  compilerOptions?: Readonly<Record<string, unknown>>,
): Disposable & { configPath: string } {
  using resources = new DisposableStack();
  const { path } = resources.use(mkdtempDisposableSync(join(tmpdir(), "metalmark-single-file-")));
  writeFixtureFiles(path, {
    "tsconfig.json": JSON.stringify({ compilerOptions, files: [file] }),
    [file]: source.join("\n"),
  });
  const fixture = resources.move();
  return {
    configPath: join(path, "tsconfig.json"),
    [Symbol.dispose]: () => fixture.dispose(),
  };
}
