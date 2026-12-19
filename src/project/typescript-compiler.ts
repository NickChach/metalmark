import type { FileSystemCallbacks } from "typescript/fs";
import { API } from "typescript/sync";

export function startCompiler(runExternalCode: boolean, fs?: FileSystemCallbacks) {
  try {
    return new API({ runExternalCode, fs });
  } catch (error) {
    const platform = `${process.platform}-${process.arch}`;
    if (error instanceof Error && (error.message.startsWith(`Unable to resolve @typescript/typescript-${platform}.`)
      || error.message.startsWith("Executable not found: "))) {
      throw new Error(
        `${error.message}\nMetalmark could not find the native TypeScript compiler for ${platform}. ` +
        "Check that TypeScript supports this platform and reinstall with npm optional dependencies enabled (--include=optional).",
        { cause: error },
      );
    }
    throw error;
  }
}
