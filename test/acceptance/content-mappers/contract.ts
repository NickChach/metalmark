// Required observations are maintained independently of the test registrations.
const commands = ["inspect", "symbols", "calls", "graph", "impact", "cycles", "tests", "tests Git", "diff", "experiment"];

export const requiredCases = {
  "execution.ts": [
    "CM-SECURITY / compiler control records launch, transform and mapped error",
    "CM-DIAGNOSTICS / compiler control distinguishes a failed transform from an absent mapper",
    ...commands.flatMap(command => [
      `CM-SECURITY / ${command} defaults to no execution`,
      `CM-CONFIG / ${command} propagates execution permission`,
    ]),
    "CM-SECURITY / project configuration cannot opt itself in",
    "CM-SECURITY / a patch cannot introduce a new executable",
    "CM-SECURITY / Git rejects changed inherited options before launching either mapper",
    "CM-SECURITY / Git rejects snapshot-provided mapper manifests",
    "CM-SECURITY / experiments refuse edits to mapped text",
    "CM-MDX / imports found only through MDX report disabled and failed mappers",
    "CM-DIAGNOSTICS / missing cannot look like success",
    "CM-DIAGNOSTICS / invalid cannot look like success",
    "CM-DIAGNOSTICS / crash cannot look like success",
    "CM-REGRESSION / native reports stay identical with opt-in",
  ],
  "ingestion.ts": [
    "CM-CONFIG / disabled files are listed but never counted as mapped",
    "CM-CONFIG / active and disabled inspections are independent",
    "CM-CONFIG / compiler control verifies inherited eligibility and options",
    "CM-CONFIG / multiple mappers preserve options, exclusions and import-only sources",
    ...["scoped first", "unscoped first", "package alias"].flatMap(scenario =>
      ["active", "disabled", "failed"].map(status => `CM-CONFIG / mapper identity with ${scenario} when ${status}`)),
    "CM-CONFIG / mapper identity distinguishes versions of the same package by relative path",
    "CM-CONFIG / ambiguous mapper identity fails inspection without guessing",
    "CM-CONFIG / mapper include narrows the project glob",
    "CM-CONFIG / child registrations replace inherited mappers",
    "CM-CONFIG / solution reference and selected project remain separate",
    "CM-MDX / compiler control verifies the mixed project before augmentation",
    "CM-MDX / augmentation preserves inherited aliases, explicit roots and mapper eligibility",
    "CM-CONFIG / real Vue compiler control locates the intentional template error",
    "CM-CONFIG / real Vue inspection reports the five original mapped sources",
    "CM-MDX / real Vue and MDX both resolve their shared utility",
    "CM-MDX / a native experiment rechecks real Vue and MDX callers",
  ],
  "dashboard.mjs": [
    "CM-UI / requests cannot elevate startup permission",
    "CM-UI / workers inherit startup permission",
  ],
};
