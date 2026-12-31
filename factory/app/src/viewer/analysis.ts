import { formatCount } from "../format.ts";
import type { AnalysisConsent, AnalysisHistory, AnalysisRun, AnalysisStage, OpenCodeAuditStep } from "../types.ts";

export const ANALYSIS_TOOL = "opencode";

export interface StepRow {
  id: string;
  title: string;
  test: string | null;
  tool: string;
  agents: string[];
  total: number | null;
  delta: number | null;
  verdict: string | null;
  state: string;
  measured?: boolean;
}

export interface VerdictCounts {
  steps: number;
  improved: number;
  unchanged: number;
  worse: number;
}

export interface StateCounts {
  applied: number;
  approved: number;
  suggested: number;
  notApplicable: number;
}

export const normalizeStep = (raw: OpenCodeAuditStep): StepRow => {
  const id = raw.step ?? raw.id ?? "";
  return {
    id,
    title: raw.title ?? raw.changes ?? id,
    test: raw.test ?? null,
    tool: raw.tool ?? "",
    agents: raw.agents ?? [],
    total: raw.totalTokens ?? raw.total ?? null,
    delta: raw.verdict === "first" ? null : (raw.deltaTokens ?? raw.delta ?? null),
    verdict: raw.verdict ?? null,
    state: raw.state ?? raw.status ?? "suggested",
  };
};

export const normalizeSteps = (steps: OpenCodeAuditStep[] | undefined): StepRow[] => (steps ?? []).map(normalizeStep);

export const verdictOfDelta = (delta: number | null): "improved" | "worse" | "unchanged" | null => {
  if (delta === null) {
    return null;
  }
  if (delta < 0) {
    return "improved";
  }
  if (delta > 0) {
    return "worse";
  }
  return "unchanged";
};

export interface StepMeasurement {
  present: boolean;
  delta: number | null;
  verdict: string | null;
  measured: boolean;
}

export const measurementOf = (row: StepRow, measured: Map<string, number | null>): StepMeasurement => {
  const delta = measured.get(row.id);
  if (delta === undefined) {
    return { present: false, delta: null, verdict: row.verdict, measured: false };
  }
  if (delta === null) {
    return { present: true, delta: null, verdict: row.verdict, measured: false };
  }
  return { present: true, delta, verdict: verdictOfDelta(delta), measured: true };
};

export const withMeasuredStages = (rows: StepRow[], measured: Map<string, number | null>): StepRow[] =>
  rows.map((row) => {
    const measurement = measurementOf(row, measured);
    if (!measurement.measured) {
      return row;
    }
    return { ...row, delta: measurement.delta, verdict: measurement.verdict, measured: true };
  });

export const verdictText = (verdict: string | null): string => {
  switch (verdict) {
    case null:
      return "—";
    case "unchanged":
      return "no change";
    default:
      return verdict;
  }
};

export const verdictCounts = (rows: StepRow[]): VerdictCounts =>
  rows.reduce<VerdictCounts>(
    (counts, row) => ({
      steps: counts.steps + 1,
      improved: counts.improved + (row.verdict === "improved" ? 1 : 0),
      unchanged: counts.unchanged + (row.verdict === "unchanged" ? 1 : 0),
      worse: counts.worse + (row.verdict === "worse" ? 1 : 0),
    }),
    { steps: 0, improved: 0, unchanged: 0, worse: 0 },
  );

export const stateCounts = (rows: StepRow[]): StateCounts =>
  rows.reduce<StateCounts>(
    (counts, row) => ({
      applied: counts.applied + (row.state === "applied" ? 1 : 0),
      approved: counts.approved + (row.state === "approved" ? 1 : 0),
      suggested: counts.suggested + (row.state === "suggested" ? 1 : 0),
      notApplicable: counts.notApplicable + (row.state === "not-applicable" ? 1 : 0),
    }),
    { applied: 0, approved: 0, suggested: 0, notApplicable: 0 },
  );

export const runIdOf = (run: AnalysisRun | null): string | null => run?.runId ?? run?.id ?? null;

export const analysisConsentRecorded = (consent: AnalysisConsent | null): boolean => Boolean(consent && (consent.consented === true || consent.recorded === true));

export const currentStage = (run: AnalysisRun | null): AnalysisStage | null => {
  if (!run) {
    return null;
  }
  return run.stages.find((stage) => stage.status === "running") ?? run.stages.at(-1) ?? null;
};

export const runIsRunning = (run: AnalysisRun | null): boolean => run?.status === "running";

export const runsNewestFirst = (runs: AnalysisRun[]): AnalysisRun[] =>
  [...runs].sort((left, right) => {
    const leftAt = Date.parse(left.startedAt ?? left.finishedAt ?? "");
    const rightAt = Date.parse(right.startedAt ?? right.finishedAt ?? "");
    if (Number.isNaN(leftAt) && Number.isNaN(rightAt)) {
      return 0;
    }
    if (Number.isNaN(leftAt)) {
      return 1;
    }
    if (Number.isNaN(rightAt)) {
      return -1;
    }
    return rightAt - leftAt;
  });

export const measuredStageDetails = (history: AnalysisHistory | null): Map<string, AnalysisStage> => {
  if (!history) {
    return new Map();
  }
  const completed = runsNewestFirst(history.runs.filter((run) => run.status === "completed"));
  const newest = completed[0] ?? (history.lastRun?.status === "completed" ? history.lastRun : null);
  return new Map((newest?.stages ?? []).map((stage) => [stage.stage, stage]));
};

export const measuredStages = (history: AnalysisHistory | null): Map<string, number | null> =>
  new Map([...measuredStageDetails(history).entries()].map(([stage, detail]) => [stage, detail.metrics?.deltaVsBaseline ?? null]));

const checksText = (checksPassed: boolean | null | undefined): string => {
  if (checksPassed === true) {
    return "checks passed";
  }
  if (checksPassed === false) {
    return "checks failed";
  }
  return "checks unknown";
};

export const stageWorkflowText = (stage: AnalysisStage | undefined): string => {
  const status = stage?.sandbox?.workflowStatus ?? null;
  const checksPassed = stage?.sandbox?.checksPassed;
  if (!stage || (status === null && (checksPassed === undefined || checksPassed === null))) {
    return "—";
  }
  return `${status ?? "unknown"} · ${checksText(checksPassed)}`;
};

export const stageRequestsText = (stage: AnalysisStage | undefined): string => {
  const requests = stage?.sandbox?.requests;
  if (requests === null || requests === undefined) {
    return "—";
  }
  return formatCount(requests);
};
