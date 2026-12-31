import type { StageEvidence, StageRow } from "./analysis-history-types.ts";

export interface StageMetricsView {
  capturedTokens: number | null;
  systemChars: number | null;
  toolCount: number | null;
  requestBytes: number | null;
  deltaVsBaseline: number | null;
}

export interface StageCompletionView {
  note: string | null;
  finishedAt: string | null;
}

export interface StageSandboxView {
  requests: number | null;
  workflowStatus: string | null;
  checksPassed: boolean | null;
  evidence: StageEvidence | null;
}

export interface StageView {
  runId: string;
  stage: string;
  status: string;
  metrics: StageMetricsView;
  completion: StageCompletionView;
  sandbox: StageSandboxView;
}

export const stageViewOf = (stage: StageRow): StageView => ({
  runId: stage.runId,
  stage: stage.stage,
  status: stage.status,
  metrics: {
    capturedTokens: stage.capturedTokens ?? null,
    systemChars: stage.systemChars ?? null,
    toolCount: stage.toolCount ?? null,
    requestBytes: stage.requestBytes ?? null,
    deltaVsBaseline: stage.deltaVsBaseline ?? null,
  },
  completion: {
    note: stage.note ?? null,
    finishedAt: stage.finishedAt ?? null,
  },
  sandbox: {
    requests: stage.requests ?? null,
    workflowStatus: stage.workflowStatus ?? null,
    checksPassed: stage.checksPassed ?? null,
    evidence: stage.evidence ?? null,
  },
});
