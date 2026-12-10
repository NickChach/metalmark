import { expect, test } from "vitest";
import { createTempDirectory } from "../fixtures/temp-directory.ts";
import { writeTypeScriptProject } from "../fixtures/write-typescript-project.ts";
import type { ImpactReport } from "./impact-report.ts";
import { runProjectCommand } from "./project-cli.ts";

test("impact finds App rendered from a file-scope React entry point", () => {
  using fixture = createTempDirectory("entry-point-render");
  writeTypeScriptProject(fixture.path, {
    compilerOptions: { jsx: "preserve", module: "esnext", moduleResolution: "bundler", strict: true, types: [] },
    files: ["src/main.tsx"],
  }, {
    "src/App.tsx": "export default function App() { return null; }",
    "src/main.tsx": [
      'import App from "./App";',
      "declare const React: { StrictMode(props: { children?: unknown }): null };",
      "declare function createRoot(element: HTMLElement): { render(view: unknown): void };",
      'createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);',
    ].join("\n"),
  });

  const targetId = "function:src/App.tsx#App";
  const report = runProjectCommand<ImpactReport>(fixture.path, "impact", ["--symbol", targetId]);
  expect(report.diagnostics).toBeUndefined();
  expect(report.dependents).toEqual([{
    id: "file:src/main.tsx",
    targetId,
    distance: 1,
    path: [{
      from: "file:src/main.tsx",
      kind: "RENDERS",
      to: targetId,
      evidence: [{ file: "src/main.tsx", line: 4, column: 72 }],
    }],
  }]);
});
