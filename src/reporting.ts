import type { GitDiffReport, TestsReport } from "./reporting/changes.ts";
import type { ExperimentReport } from "./reporting/experiment.ts";
import type { CyclesReport, GraphReport, ImpactReport, SnapshotReport, UnknownSymbolReport } from "./reporting/graph.ts";
import type { CallsReport, InspectionReport, SymbolReport } from "./reporting/project.ts";

export * from "./reporting/project.ts";
export * from "./reporting/graph.ts";
export * from "./reporting/changes.ts";
export * from "./reporting/dashboard.ts";
export * from "./reporting/experiment.ts";

/** Public JSON documents emitted by the CLI, including diagnostic error results. */
export type CommandReport =
  | InspectionReport | SymbolReport | CallsReport
  | GraphReport | SnapshotReport | ImpactReport | CyclesReport
  | TestsReport | GitDiffReport | ExperimentReport | UnknownSymbolReport;
