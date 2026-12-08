import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";

type Entry = { contents: Buffer } | { target: string } | { directory: true };

export function snapshotFixture(directory: string): ReadonlyMap<string, Entry> {
  const entries = new Map<string, Entry>();
  for (const name of readdirSync(directory, { encoding: "utf8", recursive: true }).sort()) {
    const path = join(directory, name);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) entries.set(name, { target: readlinkSync(path) });
    else if (stat.isDirectory()) entries.set(name, { directory: true });
    else entries.set(name, { contents: readFileSync(path) });
  }
  return entries;
}
