import { basename } from "node:path";
import { run } from "node:test";

export async function* nodeCases(
  files: string[], onSuiteFailure: (message: string) => void, isolation: "none" | "process" = "none",
) {
  for await (const event of run({ files, isolation, concurrency: 1 })) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const { file, name, skip, todo, details } = event.data;
    const status = skip ? "skipped" : todo ? "todo" : event.type === "test:pass" ? "passed" : "failed";
    const error = event.type === "test:fail" ? String(event.data.details.error.cause ?? event.data.details.error) : undefined;
    const suite = basename(file ?? "");
    // Suite hooks can fail independently of individual cases. Suites have no case in the inventory.
    if (details.type === "suite") {
      if (event.type === "test:fail") onSuiteFailure(`${suite} / ${name}: ${error}`);
      continue;
    }
    yield { suite, name, status, error } as const;
  }
}
