import { readFileSync } from "node:fs";

const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const json = file => JSON.parse(read(file));
const expected = json("package.json").version;
if (typeof expected !== "string" || !expected.trim()) throw new Error("Missing version in package.json");

function check(label, actual) {
  if (actual === expected) return;
  console.error(`${label} has ${JSON.stringify(actual) ?? "no version"}, expected "${expected}" from package.json`);
  process.exitCode = 1;
}

check("visualiser/package.json", json("visualiser/package.json").version);
for (const file of ["package-lock.json", "visualiser/package-lock.json"]) {
  const lock = json(file);
  check(file + " version", lock.version);
  check(file + ' packages[""].version', lock.packages?.[""]?.version);
}

const headings = [...read("whitepaper.md").matchAll(/^\*\*Technical Whitepaper, v([^*\s]+)\*\*\s*$/gm)];
if (headings.length !== 1) throw new Error("Expected one version heading in whitepaper.md");
check("whitepaper.md", headings[0][1]);
if (!process.exitCode) console.log(`All release versions match v${expected}.`);
