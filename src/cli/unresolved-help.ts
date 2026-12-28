export const callEvidenceHelp = [
  "  no-local-target marks a visited call without a local edge. unsupported-scope marks a skipped scope.",
  "  Each call reports an exclusive end position and a destination, with optional supporting evidence.",
  "  Destinations include standard-library, node-builtin, external-dependency, project-local, dynamic and unknown.",
  "  Dynamic calls can include evidence.signature or evidence.signatureCandidates for declared contracts.",
].join("\n");

export const unresolvedHelp = [
  "  -include-unresolved adds an unresolved array with source locations and reasons.",
  "  Imports: computed-specifier has no static destination, relative-path retains an unverified path,",
  "  unresolved-module has no module resolution, unknown-package has no usable package identity.",
  callEvidenceHelp,
  "  An empty array does not guarantee complete coverage. Check diagnostics too.",
].join("\n");
