import { writeFixtureFiles } from "../phase-iv/project.ts";
import { prepare } from "../reporting/fixtures.ts";

const target = ["-symbol", "function:math.ts#double"];
export const experiments = {
  "return-type": [...target, "-return-type", "string"],
  parameters: [...target, "-parameters", ""],
  "interface-property": ["-symbol", "interface:box.ts#Box", "-interface-property", "size", "-property-type", "string"],
  "remove-import": ["-remove-import", "app.test.ts:2:1"],
  rename: [...target, "-rename", "twice", "-mode", "coordinated"],
  "move-to": [...target, "-move-to", "box.ts", "-mode", "coordinated"],
};

export function prepareExperiment(directory: string) {
  prepare(directory, "experiment");
  writeFixtureFiles(directory, { "box.ts": "export interface Box { size: number }\n" });
}
