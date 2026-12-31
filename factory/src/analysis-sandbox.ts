import { execFileSync } from "node:child_process";
import path from "node:path";
import { ANALYSIS_IMAGE, dockerImageComponent } from "./analysis-history.ts";
import type { StageEvidence } from "./analysis-history.ts";
import { removeLeftoverContainers } from "./analysis-recovery.ts";
import type { AnalysisRunner, StageMeasurement, StageSpec } from "./cache-analysis-types.ts";
import { charToTokens } from "./opencode-audit.ts";
import { runSandboxWorkflow } from "./sandbox-runner.ts";

export const STAGE_TIMEOUT_MS = 600_000;

export const containerName = (projectId: string, runId: string, stage: string): string => `factory-analysis-${projectId}-${runId}-${stage}`;

const removeContainer = (name: string): void => {
  try {
    execFileSync("docker", ["rm", "-f", name], { stdio: "ignore", timeout: 30_000 });
  } catch {
    return;
  }
};

export const runSandboxStage = async (spec: StageSpec): Promise<StageMeasurement> => {
  const stateRoot = path.join(path.dirname(spec.mirrorDir), `.sandbox-${spec.stage}`);
  const result = await runSandboxWorkflow({
    stateRoot,
    scenario: spec.scenario,
    logFile: spec.logFile,
    containerName: spec.name,
    timeoutMs: STAGE_TIMEOUT_MS,
    keepWorkspace: process.env.FACTORY_ANALYSIS_KEEP === "1",
  });
  if (!result.ok) {
    throw new Error(`${spec.stage} sandbox workflow did not finish: ${result.error ?? `status ${result.workflowStatus ?? "unknown"}`}`);
  }
  const failedChecks = result.checks.filter((check) => !check.ok);
  if (failedChecks.length > 0) {
    const detail = failedChecks.map((check) => check.detail).join("; ");
    throw new Error(`${spec.stage} sandbox workflow task checks failed: ${detail}`);
  }
  const metrics = result.gateway.agentModel;
  if (metrics.requests === 0) {
    throw new Error(`the ${spec.stage} sandbox workflow captured no agent request`);
  }
  const evidence: StageEvidence = {
    workflowStatus: result.workflowStatus,
    requests: metrics.requests,
    modelRequests: result.modelRequests.length,
    checksPassed: result.passed,
    changes: result.changes.files,
    checks: result.checks.map((check) => ({ ok: check.ok, detail: check.detail })),
    gitActions: result.gateway.gitActions,
    pullRequests: result.gateway.pullRequests.map((pullRequest) => ({ number: pullRequest.number, title: pullRequest.title, url: pullRequest.url })),
    denied: result.gateway.denied,
    ...(result.answersUsed ? { answers: result.answersUsed } : {}),
  };
  return {
    systemChars: metrics.systemChars,
    toolCount: metrics.toolCount,
    requestBytes: metrics.requestBytes,
    tokens: charToTokens(metrics.systemChars),
    requests: metrics.requests,
    workflowStatus: result.workflowStatus,
    checksPassed: result.passed,
    evidence,
  };
};

export const defaultAnalysisRunner = (): AnalysisRunner => ({
  imageComponent: () => dockerImageComponent(),
  pull: () => {
    execFileSync("docker", ["pull", ANALYSIS_IMAGE], { stdio: "ignore", timeout: 600_000 });
  },
  runStage: runSandboxStage,
  parallelStages: true,
  remove: (name) => removeContainer(name),
  recover: (projectId: string, liveRunIds: string[]) => removeLeftoverContainers(projectId, liveRunIds),
});
