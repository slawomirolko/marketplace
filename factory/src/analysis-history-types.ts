export interface RunRow {
  id: string;
  projectId: string;
  workflow: string;
  tool: string;
  agent: string;
  status: string;
  startedAt: string;
  finishedAt?: string | null;
  baselineTokens?: number | null;
  fingerprint?: string | null;
  error?: string | null;
}

export interface StageEvidence {
  workflowStatus?: string;
  requests?: number;
  modelRequests?: number;
  checksPassed?: boolean;
  changes?: string[];
  checks?: { ok: boolean; detail: string }[];
  gitActions?: { action: string; accepted: boolean; repo: string }[];
  pullRequests?: { number: number; title: string; url: string }[];
  denied?: number;
  answers?: Record<string, string>;
}

export interface StageRow {
  runId: string;
  stage: string;
  status: string;
  capturedTokens?: number | null;
  systemChars?: number | null;
  toolCount?: number | null;
  requestBytes?: number | null;
  deltaVsBaseline?: number | null;
  note?: string | null;
  finishedAt?: string | null;
  requests?: number | null;
  workflowStatus?: string | null;
  checksPassed?: boolean | null;
  evidence?: StageEvidence | null;
}

export interface LastRun {
  run: RunRow;
  stale: boolean;
  changedFiles: string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every((entry) => typeof entry === "string");
const isCheck = (value: unknown): value is { ok: boolean; detail: string } => isRecord(value) && typeof value.ok === "boolean" && typeof value.detail === "string";
const isGitAction = (value: unknown): value is { action: string; accepted: boolean; repo: string } =>
  isRecord(value) && typeof value.action === "string" && typeof value.accepted === "boolean" && typeof value.repo === "string";
const isPullRequest = (value: unknown): value is { number: number; title: string; url: string } =>
  isRecord(value) && isFiniteNumber(value.number) && typeof value.title === "string" && typeof value.url === "string";
const isAnswers = (value: unknown): value is Record<string, string> => isRecord(value) && Object.values(value).every((entry) => typeof entry === "string");

const isStageEvidence = (value: unknown): value is StageEvidence => {
  if (!isRecord(value)) return false;
  return (
    (value.workflowStatus === undefined || typeof value.workflowStatus === "string") &&
    (value.requests === undefined || isFiniteNumber(value.requests)) &&
    (value.modelRequests === undefined || isFiniteNumber(value.modelRequests)) &&
    (value.checksPassed === undefined || typeof value.checksPassed === "boolean") &&
    (value.changes === undefined || isStringArray(value.changes)) &&
    (value.checks === undefined || (Array.isArray(value.checks) && value.checks.every(isCheck))) &&
    (value.gitActions === undefined || (Array.isArray(value.gitActions) && value.gitActions.every(isGitAction))) &&
    (value.pullRequests === undefined || (Array.isArray(value.pullRequests) && value.pullRequests.every(isPullRequest))) &&
    (value.denied === undefined || isFiniteNumber(value.denied)) &&
    (value.answers === undefined || isAnswers(value.answers))
  );
};

export const parseStageEvidence = (value: unknown): StageEvidence | null => {
  if (typeof value !== "string" || value.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.warn(`analysis history: invalid stage evidence JSON: ${reason}`);
    return null;
  }
  if (!isStageEvidence(parsed)) {
    console.warn("analysis history: invalid stage evidence shape");
    return null;
  }
  return parsed;
};
