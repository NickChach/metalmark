import { spawnSync } from "node:child_process";
import { closeSync, mkdtempDisposableSync, openSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function runCli(entryPoint: string, cwd: string, args: readonly string[], timeout: number) {
  using output = mkdtempDisposableSync(join(tmpdir(), "metalmark-cli-output-"));
  const stdoutPath = join(output.path, "stdout");
  const stderrPath = join(output.path, "stderr");
  const stdoutFd = openSync(stdoutPath, "w");
  let stderrFd: number | undefined;

  try {
    stderrFd = openSync(stderrPath, "w");
    const result = spawnSync(process.execPath, [entryPoint, ...args], {
      cwd,
      stdio: ["ignore", stdoutFd, stderrFd],
      timeout,
    });
    if (result.error) throw result.error;
    return {
      status: result.status,
      signal: result.signal,
      stdout: readFileSync(stdoutPath, "utf8"),
      stderr: readFileSync(stderrPath, "utf8"),
    };
  } finally {
    closeSync(stdoutFd);
    if (stderrFd !== undefined) closeSync(stderrFd);
  }
}
