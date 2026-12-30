import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  ANALYSIS_IMAGE,
  appendStage,
  environmentFingerprint,
  finishRun,
  recordRun,
  updateStage,
} from "./analysis-history.ts";
import { containerName, defaultAnalysisRunner, stageSpecFor } from "./analysis-docker.ts";
import { markLeftoverStopped, recoverWith, removeLeftoverContainers } from "./analysis-recovery.ts";
import type { AnalysisRunner, LiveAnalysis, StartAnalysisInput, StepAudit } from "./cache-analysis-types.ts";
import { openCodeBinary } from "./capture.ts";
import type { OpenCodeBinary } from "./capture.ts";
import { MEASUREMENT_STEPS } from "./measurement-steps.ts";
import { auditOpenCode, charToTokens } from "./opencode-audit.ts";
import { defaultApprovalsFile, readApprovalSteps } from "./opencode-ledger.ts";
import { expandWorkflowDir } from "./workflow-yaml.ts";
import { workflowsDir } from "./workflows.ts";
import { writeFileAtomic } from "./paths.ts";
import { errorMessage } from "./errors.ts";
import type { WorkflowSpec } from "./types.ts";

export { defaultAnalysisRunner, dockerStageArgs } from "./analysis-docker.ts";
export { applyStep } from "./analysis-mirror.ts";
export type {
  AnalysisRunner,
  DockerStage,
  DockerStageInput,
  LiveAnalysis,
  StageMeasurement,
  StageSpec,
  StartAnalysisInput,
  StepAudit,
} from "./cache-analysis-types.ts";

const CONSENT_KEEP = 20;

interface LiveRun {
  runId: string;
  projectId: string;
  projectDir: string;
  workflow: string;
  tool: string;
  agent: string;
  binary: OpenCodeBinary;
  runner: AnalysisRunner;
  fingerprint: string;
  stage: string | null;
  cancelled: boolean;
}

const liveRuns = new Map<string, LiveRun>();

const liveRunIds = (projectDir: string): string[] => {
  const root = path.resolve(projectDir);
  return [...liveRuns.values()].filter((candidate) => candidate.projectDir === root).map((candidate) => candidate.runId);
};

const stagePlan = (workflow: string): { stage: string; kind: "baseline" | "prefix" }[] => {
  const steps = MEASUREMENT_STEPS.filter((step) => step.workflow === workflow && step.tool === "opencode");
  return [{ stage: "baseline", kind: "baseline" }, ...steps.map((step) => ({ stage: step.id, kind: "prefix" as const }))];
};

const firstStaticAgent = (spec: WorkflowSpec): string | undefined => {
  for (const node of spec.nodes) {
    if (node.kind !== "llm") continue;
    if (typeof node.agent === "string") return node.agent;
    const named = node.agents?.find((entry) => typeof entry.agent === "string")?.agent;
    if (typeof named === "string") return named;
  }
  return undefined;
};

const workflowAgent = (workflow: string): string => {
  const spec = expandWorkflowDir(workflowsDir()).get(workflow);
  const agent = spec ? firstStaticAgent(spec) : undefined;
  if (!agent) throw new Error(`workflow ${workflow} configures no static agent, so there is nothing to measure`);
  return agent;
};

export const consentFile = (projectDir: string): string => path.join(path.resolve(projectDir), ".factory", "analysis-consent.json");

export const readConsent = (projectDir: string): string[] => {
  const file = consentFile(projectDir);
  if (!fs.existsSync(file)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    const list = Array.isArray(parsed) ? parsed : (parsed as { fingerprints?: unknown } | null)?.fingerprints;
    return Array.isArray(list) ? list.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
};

export const recordConsent = (projectDir: string, fingerprint: string): string[] => {
  const fingerprints = [...new Set([...readConsent(projectDir), fingerprint])].slice(-CONSENT_KEEP);
  writeFileAtomic(consentFile(projectDir), `${JSON.stringify({ fingerprints }, null, 2)}\n`);
  return fingerprints;
};

const approvedSteps = (projectDir: string, workflow: string): Set<string> => {
  const approvals = defaultApprovalsFile(projectDir);
  if (!fs.existsSync(approvals)) return new Set();
  return new Set(readApprovalSteps({ approvals, workflow }));
};

const imageComponentOf = async (runner: AnalysisRunner): Promise<string> => {
  if (runner.available && !(await runner.available())) throw new Error("Docker is not available, so no analysis can run: install Docker or start its daemon.");
  if (!runner.imageComponent) return "image: absent";
  const image = await runner.imageComponent();
  if (image === "docker: absent") throw new Error("Docker is not available, so no analysis can run: install Docker or start its daemon.");
  return image;
};

const currentFingerprintOf = async (runner: AnalysisRunner, projectDir: string, image: string): Promise<string> =>
  runner.fingerprint ? runner.fingerprint(projectDir) : environmentFingerprint(projectDir, () => image);

const resolvedFingerprintOf = async (runner: AnalysisRunner, projectDir: string, image: string): Promise<string> =>
  runner.fingerprint ? runner.fingerprint(projectDir, image) : environmentFingerprint(projectDir, () => image);

const ensureImageOf = async (runner: AnalysisRunner, image: string): Promise<string> => {
  if (runner.ensureImage) {
    const ensured = await runner.ensureImage();
    return typeof ensured === "string" && ensured.length > 0 ? ensured : image;
  }
  if (image !== "image: absent") return image;
  await runner.pull?.();
  const pulled = runner.imageComponent ? await runner.imageComponent() : image;
  if (pulled === "image: absent" || pulled === "docker: absent") throw new Error(`the pinned image ${ANALYSIS_IMAGE} is neither present nor pullable, so no analysis can run.`);
  return pulled;
};

const stageAudit = (projectDir: string, workflow: string): StepAudit => auditOpenCode({ projectDir, workflow, workflowsDir: workflowsDir() });

const finishFailure = (state: LiveRun, error: string): void => {
  finishRun(state.projectDir, state.runId, { status: "failed", finishedAt: new Date().toISOString(), error });
};

const removeRunDir = (state: LiveRun): void => {
  if (process.env.FACTORY_ANALYSIS_KEEP === "1") return;
  fs.rmSync(path.join(state.projectDir, ".factory", "analysis", state.runId), { recursive: true, force: true });
};

const runStages = async (state: LiveRun): Promise<void> => {
  const projectDir = state.projectDir;
  const runDir = path.join(projectDir, ".factory", "analysis", state.runId);
  let baselineTokens: number | null = null;
  let failure: string | null = null;
  try {
    const audit = stageAudit(projectDir, state.workflow);
    const approved = approvedSteps(projectDir, state.workflow);
    for (const planned of stagePlan(state.workflow)) {
      if (state.cancelled) return;
      if (failure) {
        appendStage(projectDir, { runId: state.runId, stage: planned.stage, status: "unapproved", note: `not run: ${failure}` });
        continue;
      }
      if (planned.kind === "prefix" && !approved.has(planned.stage)) {
        appendStage(projectDir, { runId: state.runId, stage: planned.stage, status: "unapproved", note: `${planned.stage} has no recorded approval; apply the step first.` });
        continue;
      }
      appendStage(projectDir, { runId: state.runId, stage: planned.stage, status: "running" });
      state.stage = planned.stage;
      const logFile = path.join(runDir, planned.stage, "container.log");
      try {
        const { spec, note } = await stageSpecFor({
          projectDir,
          projectId: state.projectId,
          runId: state.runId,
          stage: planned.stage,
          runDir,
          opencodeBin: state.binary.path,
          agent: state.agent,
          audit,
        });
        const measurement = await state.runner.runStage(spec);
        if (state.cancelled) return;
        const capturedTokens = charToTokens(measurement.systemChars);
        const deltaVsBaseline = planned.kind === "baseline" ? 0 : capturedTokens - (baselineTokens ?? capturedTokens);
        if (planned.kind === "baseline") baselineTokens = capturedTokens;
        updateStage(projectDir, state.runId, planned.stage, {
          status: "completed",
          capturedTokens,
          systemChars: measurement.systemChars,
          toolCount: measurement.toolCount,
          requestBytes: measurement.requestBytes,
          deltaVsBaseline,
          note,
          finishedAt: new Date().toISOString(),
        });
      } catch (error) {
        if (state.cancelled) return;
        failure = errorMessage(error);
        updateStage(projectDir, state.runId, planned.stage, { status: "failed", note: `${failure} (log ${logFile})`, finishedAt: new Date().toISOString() });
      } finally {
        state.stage = null;
      }
    }
    if (state.cancelled) return;
    if (failure) finishFailure(state, failure);
    else
      finishRun(projectDir, state.runId, {
        status: "completed",
        finishedAt: new Date().toISOString(),
        ...(baselineTokens === null ? {} : { baselineTokens }),
        fingerprint: state.fingerprint,
      });
  } catch (error) {
    if (state.cancelled) return;
    finishFailure(state, errorMessage(error));
  } finally {
    if (state.cancelled) return;
    removeRunDir(state);
    liveRuns.delete(state.runId);
  }
};

export const startAnalysis = async (input: StartAnalysisInput, runner: AnalysisRunner = defaultAnalysisRunner()): Promise<string> => {
  const projectDir = path.resolve(input.projectDir);
  if (!fs.existsSync(projectDir) || !fs.statSync(projectDir).isDirectory()) throw new Error(`project folder ${projectDir} does not exist`);
  if (input.tool !== "opencode") throw new Error(`the analysis measures OpenCode: there is no ${input.tool} capture runner yet`);
  const agent = workflowAgent(input.workflow);
  const image = await imageComponentOf(runner);
  const binary = openCodeBinary();
  if (!binary.executable) throw new Error(`the OpenCode binary ${binary.path} is missing or not executable: set OPENCODE_BIN or install OpenCode.`);
  const current = await currentFingerprintOf(runner, projectDir, image);
  if (input.consent !== current) {
    throw new Error(`the consent fingerprint ${input.consent || "(none)"} does not match the current fingerprint ${current}: consent to the current environment first.`);
  }
  const resolvedImage = await ensureImageOf(runner, image);
  const resolved = await resolvedFingerprintOf(runner, projectDir, resolvedImage);
  recordConsent(projectDir, resolved);
  const runId = `analysis-${crypto.randomBytes(4).toString("hex")}`;
  const projectId = input.projectId?.trim() || path.basename(projectDir);
  recordRun(projectDir, { id: runId, projectId, workflow: input.workflow, tool: input.tool, agent, status: "running", startedAt: new Date().toISOString(), fingerprint: resolved });
  const state: LiveRun = { runId, projectId, projectDir, workflow: input.workflow, tool: input.tool, agent, binary, runner, stage: null, cancelled: false, fingerprint: resolved };
  liveRuns.set(runId, state);
  void runStages(state).catch(() => undefined);
  return runId;
};

export const stopAnalysis = async (runId: string): Promise<void> => {
  const state = liveRuns.get(runId);
  if (!state) return;
  state.cancelled = true;
  const running = state.stage;
  const finishedAt = new Date().toISOString();
  if (running) {
    const stages = [running];
    if (state.runner.stopRun) await state.runner.stopRun({ projectId: state.projectId, runId, stages });
    else await state.runner.remove?.(containerName(state.projectId, runId, running));
    updateStage(state.projectDir, runId, running, { status: "stopped", finishedAt, note: "stopped from the viewer" });
  }
  finishRun(state.projectDir, runId, { status: "stopped", finishedAt });
  fs.rmSync(path.join(state.projectDir, ".factory", "analysis", runId), { recursive: true, force: true });
  liveRuns.delete(runId);
};

export const liveAnalysisRun = (runId: string): LiveAnalysis | undefined => {
  const state = liveRuns.get(runId);
  return state ? { runId: state.runId, projectId: state.projectId, projectDir: state.projectDir, workflow: state.workflow, tool: state.tool, status: "running" } : undefined;
};

export const liveRunFor = (projectId: string, workflow: string): LiveAnalysis | undefined => {
  const state = [...liveRuns.values()].find((candidate) => candidate.projectId === projectId && candidate.workflow === workflow);
  return state ? liveAnalysisRun(state.runId) : undefined;
};

export const recoverAnalysis = async (input: { projectDir: string; projectId: string }, runner?: AnalysisRunner): Promise<{ removed: string[] }> => {
  const live = liveRunIds(input.projectDir);
  const removed = runner ? await recoverWith(runner, input.projectId, live) : removeLeftoverContainers(input.projectId, live);
  markLeftoverStopped(input.projectDir, input.projectId, live);
  return { removed: [...removed] };
};
