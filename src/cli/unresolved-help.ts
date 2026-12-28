export const callEvidenceHelp = [
  "  no-local-target marks a visited call without a local edge. unsupported-scope marks a skipped scope.",
  "  Each call reports an exclusive end position and a destination, with optional supporting evidence.",
  "  Destinations include standard-library, node-builtin, external-dependency, project-local, dynamic and unknown.",
  "  evidence.wellKnownSymbol identifies a verified symbol key. global-binding records the global name in evidence.global.",
  "  Indexed constructor aliases retain CALLS. globalConstructor gives the global name, basis and destination on call evidence.",
  "  callImplementations groups traced local candidates by site, including calls through indexed variables.",
  "  resolved and alternatives are exhaustive. partial and unknown retain limitations. Candidates add no graph edges.",
  "  Dynamic calls can include evidence.signature or evidence.signatureCandidates for declared contracts.",
].join("\n");

export const unresolvedHelp = [
  "  -include-unresolved adds an unresolved array with source locations and reasons.",
  "  Imports: computed-specifier has no static destination, relative-path retains an unverified path,",
  "  unresolved-module has no module resolution, unknown-package has no usable package identity.",
  callEvidenceHelp,
  "  An empty array does not guarantee complete coverage. Check diagnostics too.",
].join("\n");
