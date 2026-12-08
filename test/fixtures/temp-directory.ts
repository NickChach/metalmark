import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function createTempDirectory(name: string) {
  return mkdtempDisposableSync(join(tmpdir(), `metalmark-${name}-`));
}
