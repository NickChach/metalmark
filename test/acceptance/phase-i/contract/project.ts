import { acceptance, acrossModules, unit, type Claim } from "./evidence.ts";

const symbolSource = "List symbols";
const projectSource = "Inspect a TypeScript project";

export const projectClaims: readonly Claim[] = [
  {
    id: "ingestion.files",
    deliverable: "ingestion",
    source: projectSource,
    promise: "Report the selected config chain, roots, and compiler-loaded local files with config-relative paths.",
    cases: [
      acceptance("configured", "An inherited config selects exact roots and follows imports while excluding external declarations.", "ingestion.configured-files"),
      unit("path-mapping", "Paths and included local declaration files match the configured program.", "project/configuration",
        "ingestion honors inherited configuration and lists files reached through imports"),
      ...[false, true].map(preserve => unit(`preserve-symlinks-${preserve}`, "Keep the logical paths selected by the compiler.",
        "project/configuration",
        `tracks each compiler path to a directory symlink target with preserveSymlinks=${preserve}`)),
    ],
  },
  {
    id: "ingestion.config-boundaries",
    deliverable: "ingestion",
    source: projectSource,
    promise: "Expose direct project references and reject invalid configs and missing configured files with compiler diagnostics.",
    cases: [
      unit("references", "List direct references and analyze a referenced config separately.", "project/configuration",
        "ingestion reports direct project references in a solution config"),
      unit("invalid-config", "Report a TypeScript error for an invalid config.", "project/diagnostics",
        "ingestion reports TypeScript diagnostics for invalid configuration"),
      ...["missing.ts", "missing"].map(file => unit(file.endsWith(".ts") ? "missing-with-extension" : "missing-without-extension",
        "Reject a missing root with its compiler diagnostic.",
        "project/configuration", `ingestion rejects a missing configured file ${file}`)),
    ],
  },
  {
    id: "symbols.declarations",
    deliverable: "symbols",
    source: symbolSource,
    promise: "Index supported top-level declarations, member declarations, and individual bindings with source-derived IDs and locations.",
    cases: [
      ...acrossModules("symbols.declarations", "Check declaration kinds, IDs, positions and representative inferred types."),
      unit("bindings", "Destructuring produces separate declarations for the names introduced.", "analysis/symbols/typescript-symbols",
        "extracts named top-level declarations and individual destructured bindings"),
      unit("overload", "Report the implementation location for a same-file overloaded function.", "analysis/symbols/typescript-symbols",
        "overloads produce one symbol located at the implementation when present"),
      unit("method-overload", "Distinguish static and instance declaration locations.", "analysis/symbols/typescript-symbols",
        "distinguishes static methods from instance overloads and locates their implementations"),
      unit("escaped-ids", "Names and source paths containing separators keep distinct IDs.", "analysis/graph/nodes-and-edges",
        "preserves distinct symbol IDs for enum members and file paths with separators"),
      acceptance("line-shift", "Adding a line shifts only locations in that module and leaves IDs intact.", "symbols.line-shift"),
    ],
  },
  {
    id: "symbols.signatures",
    deliverable: "symbols",
    source: symbolSource,
    promise: "Report compiler-resolved parameter types and flags at supported callable declarations with their location and owner IDs.",
    cases: [
      ...acrossModules("symbols.parameters", "Report the shadowing callable's name, type, flags, location and owner."),
      unit("callable-kinds", "Cover declarations, overloads, callables and nested callbacks.", "analysis/symbols/typescript-parameters",
        "reports parameter types for callable declarations regardless of return annotations or symbol indexing"),
      unit("binding-owners", "A signature in a binding default belongs to the supplied bindings.", "analysis/symbols/typescript-parameters",
        "attributes parameter signatures in destructuring defaults to the affected bindings"),
    ],
  },
];
