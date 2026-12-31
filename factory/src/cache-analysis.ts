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
import type { StageEvidence, StageRow } from "./analysis-history.ts";
import { applyStep, splitHeader } from "./analysis-mirror.ts";
import { markLeftoverStopped, recoverWith, removeLeftoverContainers } from "./analysis-recovery.ts";
import { STAGE_TIMEOUT_MS, containerName, defaultAnalysisRunner } from "./analysis-sandbox.ts";
import type { AnalysisRunner, LiveAnalysis, StartAnalysisInput, StageMeasurement, StageSpec, StepAudit } from "./cache-analysis-types.ts";
import { mirrorProject, openCodeBinary } from "./capture.ts";
import type { OpenCodeBinary } from "./capture.ts";
import { measurementStepsFor } from "./measurement-steps.ts";
import { auditOpenCode, charToTokens } from "./opencode-audit.ts";
import { defaultApprovalsFile, readApprovalSteps } from "./opencode-ledger.ts";
import type { SandboxScenario } from "./sandbox-runner.ts";
import { expandWorkflowDir } from "./workflow-yaml.ts";
import { workflowsDir } from "./workflows.ts";
import { writeFileAtomic } from "./paths.ts";
import { errorMessage } from "./errors.ts";
import type { WorkflowSpec } from "./types.ts";

export { defaultAnalysisRunner } from "./analysis-sandbox.ts";
export { applyStep } from "./analysis-mirror.ts";
export type {
  AnalysisRunner,
  LiveAnalysis,
  StageMeasurement,
  StageSpec,
  StartAnalysisInput,
  StepAudit,
} from "./cache-analysis-types.ts";

const CONSENT_KEEP = 20;
const CONTAINER_LOG = "container.log";
const HELLO_FILE = "hello.txt";
const HELLO_CONTENT = "Hello World\n";
const FIXTURE_GOAL = `In this disposable Hello World sandbox fixture, create ${HELLO_FILE} containing exactly Hello World, verify it, then commit the change and open a pull request.`;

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
  activeStages: Set<string>;
  cancelled: boolean;
}

type PlannedStage = { stage: string; kind: "baseline" | "prefix" };

interface StageOutcome {
  planned: PlannedStage;
  logFile: string;
  measurement?: StageMeasurement;
  note: string | null;
  error?: string;
}

const liveRuns = new Map<string, LiveRun>();

const liveRunIds = (projectDir: string): string[] => {
  const root = path.resolve(projectDir);
  return [...liveRuns.values()].filter((candidate) => candidate.projectDir === root).map((candidate) => candidate.runId);
};

const stagePlan = (workflow: string): PlannedStage[] => {
  const steps = measurementStepsFor(workflow).filter((step) => step.tool === "opencode");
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

const fixtureFiles = (token: string): Record<string, string> => ({
  "README.md": `# Disposable Hello World fixture ${token}\n\nThis folder is a fresh copy for one measured workflow run.\n`,
  "package.json": `${JSON.stringify({ name: `sandbox-fixture-${token}`, private: true, scripts: { test: "node -e \"const fs=require('node:fs');if(fs.readFileSync('hello.txt','utf8')!=='Hello World\\n')process.exit(1)\"" } }, null, 2)}\n`,
});

const agentCanWrite = (mirrorDir: string, agent: string): boolean => {
  const file = path.join(mirrorDir, ".opencode", "agents", `${agent}.md`);
  if (!fs.existsSync(file)) return true;
  const parsed = splitHeader(fs.readFileSync(file, "utf8"));
  if (!parsed) return true;
  const permission = parsed.fields.permission;
  if (!permission || typeof permission !== "object" || Array.isArray(permission)) return true;
  const record = permission as Record<string, unknown>;
  if (record.edit === undefined && record.write === undefined && record.bash === undefined) return true;
  const allowed = (value: unknown): boolean => {
    if (value === undefined) return false;
    if (typeof value === "string") return value !== "deny";
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return false;
    const broad = (value as Record<string, unknown>)["*"];
    if (broad !== undefined) return broad !== "deny";
    return entries.some(([, entry]) => entry === "allow");
  };
  return allowed(record.edit) || allowed(record.write) || allowed(record.bash);
};

const sandboxChecks = (workflow: string, mirrorDir: string): SandboxScenario["checks"] => {
  const spec = expandWorkflowDir(workflowsDir()).get(workflow);
  const nodes = spec?.nodes ?? [];
  const agents = [...new Set(nodes.flatMap((node) => [...(node.agent ? [node.agent] : []), ...(node.agents ?? []).map((entry) => entry.agent).filter((name): name is string => typeof name === "string")]))];
  const writes = agents.length === 0 || agents.some((agent) => agentCanWrite(mirrorDir, agent));
  if (!writes) return [];
  const text = nodes.map((node) => `${node.description ?? ""}\n${node.prompt ?? ""}`).join("\n");
  const delivers = /\bgh\s+pr\s+create\b|\bgit\s+(?:commit|push)\b|\bconventional commit\b/i.test(text);
  if (delivers) {
    return [
      { kind: "file", path: HELLO_FILE, equals: HELLO_CONTENT },
      { kind: "gitCommit", messageContains: "Add Hello World" },
      { kind: "pullRequest", titleContains: "Add Hello World" },
    ];
  }
  return agents.length === 0 ? [{ kind: "file", path: HELLO_FILE, equals: HELLO_CONTENT }] : [];
};

const sandboxScenario = (runId: string, stage: string, workflow: string, mirrorDir: string, files: Record<string, string>): SandboxScenario => ({
  id: `${runId}-${stage}`,
  workflow,
  goal: FIXTURE_GOAL,
  fixture: { assetsFrom: mirrorDir, files },
  answers: {},
  model: { driver: "hello-world" },
  gateway: { repository: "sandbox/project" },
  checks: sandboxChecks(workflow, mirrorDir),
  timeoutMs: STAGE_TIMEOUT_MS,
});

const stageSpec = (state: LiveRun, stage: string, runDir: string, audit: StepAudit, files: Record<string, string>): { spec: StageSpec; note: string | null } => {
  const mirrorDir = path.join(runDir, stage);
  fs.rmSync(mirrorDir, { recursive: true, force: true });
  mirrorProject(state.projectDir, mirrorDir);
  const applied = stage === "baseline" ? null : applyStep(stage, mirrorDir, audit);
  const spec: StageSpec = {
    name: containerName(state.projectId, state.runId, stage),
    logFile: path.join(mirrorDir, CONTAINER_LOG),
    mirrorDir,
    stage,
    runId: state.runId,
    projectId: state.projectId,
    scenario: sandboxScenario(state.runId, stage, state.workflow, mirrorDir, files),
  };
  return { spec, note: applied?.note ?? null };
};

const stageAudit = (projectDir: string, workflow: string): StepAudit => auditOpenCode({ projectDir, workflow, workflowsDir: workflowsDir() });

const finishFailure = (state: LiveRun, error: string): void => {
  finishRun(state.projectDir, state.runId, { status: "failed", finishedAt: new Date().toISOString(), error });
};

const removeRunDir = (state: LiveRun): void => {
  if (process.env.FACTORY_ANALYSIS_KEEP === "1") return;
  fs.rmSync(path.join(state.projectDir, ".factory", "analysis", state.runId), { recursive: true, force: true });
};

const tokensOf = (measurement: StageMeasurement): number => measurement.tokens ?? charToTokens(measurement.systemChars);

const recordRunningStage = (state: LiveRun, stage: string): void => {
  appendStage(state.projectDir, { runId: state.runId, stage, status: "running" });
};

const recordUnapprovedStage = (state: LiveRun, stage: string, note: string): void => {
  appendStage(state.projectDir, { runId: state.runId, stage, status: "unapproved", note });
};

const missingApprovalNote = (stage: string): string => `${stage} has no recorded approval; apply the step first.`;

const recordFailedStage = (state: LiveRun, stage: string, message: string, logFile: string): void => {
  updateStage(state.projectDir, state.runId, stage, { status: "failed", note: `${message} (log ${logFile})`, finishedAt: new Date().toISOString() });
};

const completedStagePatch = (measurement: StageMeasurement, deltaVsBaseline: number, note: string | null): Partial<StageRow> => ({
  status: "completed",
  capturedTokens: tokensOf(measurement),
  systemChars: measurement.systemChars,
  toolCount: measurement.toolCount,
  requestBytes: measurement.requestBytes,
  deltaVsBaseline,
  note,
  finishedAt: new Date().toISOString(),
  ...(measurement.requests !== undefined ? { requests: measurement.requests } : {}),
  ...(measurement.workflowStatus !== undefined ? { workflowStatus: measurement.workflowStatus } : {}),
  ...(measurement.checksPassed !== undefined ? { checksPassed: measurement.checksPassed } : {}),
  ...(measurement.evidence !== undefined ? { evidence: measurement.evidence } : {}),
});

const runParallelStages = async (state: LiveRun, plannedStages: PlannedStage[], approved: ReadonlySet<string>, audit: StepAudit, files: Record<string, string>): Promise<{ baselineTokens: number | null; failure: string | null }> => {
  const projectDir = state.projectDir;
  const runDir = path.join(projectDir, ".factory", "analysis", state.runId);
  const runnable: PlannedStage[] = [];
  for (const planned of plannedStages) {
    if (planned.kind === "prefix" && !approved.has(planned.stage)) {
      recordUnapprovedStage(state, planned.stage, missingApprovalNote(planned.stage));
      continue;
    }
    recordRunningStage(state, planned.stage);
    runnable.push(planned);
    state.activeStages.add(planned.stage);
  }
  state.stage = runnable[0]?.stage ?? null;
  const outcomes = await Promise.all(
    runnable.map(async (planned): Promise<StageOutcome> => {
      const logFile = path.join(runDir, planned.stage, CONTAINER_LOG);
      try {
        const { spec, note } = stageSpec(state, planned.stage, runDir, audit, files);
        const measurement = await state.runner.runStage(spec);
        return { planned, logFile, measurement, note };
      } catch (error) {
        return { planned, logFile, note: null, error: errorMessage(error) };
      }
    }),
  );
  if (state.cancelled) return { baselineTokens: null, failure: null };
  for (const outcome of outcomes) state.activeStages.delete(outcome.planned.stage);
  const baseline = outcomes.find((outcome) => outcome.planned.kind === "baseline" && outcome.measurement);
  const baselineTokens = baseline?.measurement ? tokensOf(baseline.measurement) : null;
  let failure: string | null = null;
  for (const outcome of outcomes) {
    if (!outcome.measurement || outcome.error) {
      const message = outcome.error ?? "stage failed";
      failure ??= message;
      recordFailedStage(state, outcome.planned.stage, message, outcome.logFile);
      continue;
    }
    const tokens = tokensOf(outcome.measurement);
    const delta = outcome.planned.kind === "baseline" ? 0 : tokens - (baselineTokens ?? tokens);
    updateStage(projectDir, state.runId, outcome.planned.stage, completedStagePatch(outcome.measurement, delta, outcome.note));
  }
  state.stage = null;
  return { baselineTokens, failure };
};

const runSequentialStages = async (state: LiveRun, plannedStages: PlannedStage[], approved: ReadonlySet<string>, audit: StepAudit, files: Record<string, string>): Promise<{ baselineTokens: number | null; failure: string | null }> => {
  const projectDir = state.projectDir;
  const runDir = path.join(projectDir, ".factory", "analysis", state.runId);
  let baselineTokens: number | null = null;
  let failure: string | null = null;
  for (const planned of plannedStages) {
    if (state.cancelled) return { baselineTokens, failure };
    if (failure) {
      recordUnapprovedStage(state, planned.stage, `not run: ${failure}`);
      continue;
    }
    if (planned.kind === "prefix" && !approved.has(planned.stage)) {
      recordUnapprovedStage(state, planned.stage, missingApprovalNote(planned.stage));
      continue;
    }
    recordRunningStage(state, planned.stage);
    state.stage = planned.stage;
    state.activeStages.add(planned.stage);
    const logFile = path.join(runDir, planned.stage, CONTAINER_LOG);
    try {
      const { spec, note } = stageSpec(state, planned.stage, runDir, audit, files);
      const measurement = await state.runner.runStage(spec);
      if (state.cancelled) return { baselineTokens, failure };
      const tokens = tokensOf(measurement);
      const delta = planned.kind === "baseline" ? 0 : tokens - (baselineTokens ?? tokens);
      if (planned.kind === "baseline") baselineTokens = tokens;
      updateStage(projectDir, state.runId, planned.stage, completedStagePatch(measurement, delta, note));
    } catch (error) {
      if (state.cancelled) return { baselineTokens, failure };
      failure = errorMessage(error);
      recordFailedStage(state, planned.stage, failure, logFile);
    } finally {
      state.activeStages.delete(planned.stage);
      state.stage = null;
    }
  }
  return { baselineTokens, failure };
};

const runStages = async (state: LiveRun): Promise<void> => {
  const projectDir = state.projectDir;
  const files = fixtureFiles(crypto.randomBytes(6).toString("hex"));
  try {
    const audit = stageAudit(projectDir, state.workflow);
    const plannedStages = stagePlan(state.workflow);
    const approved = approvedSteps(projectDir, state.workflow);
    const outcome = state.runner.parallelStages
      ? await runParallelStages(state, plannedStages, approved, audit, files)
      : await runSequentialStages(state, plannedStages, approved, audit, files);
    if (state.cancelled) return;
    if (outcome.failure) finishFailure(state, outcome.failure);
    else
      finishRun(projectDir, state.runId, {
        status: "completed",
        finishedAt: new Date().toISOString(),
        ...(outcome.baselineTokens === null ? {} : { baselineTokens: outcome.baselineTokens }),
        fingerprint: state.fingerprint,
      });
  } catch (error) {
    if (state.cancelled) return;
    finishFailure(state, errorMessage(error));
  } finally {
    if (state.cancelled) return;
    state.activeStages.clear();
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
  const state: LiveRun = { runId, projectId, projectDir, workflow: input.workflow, tool: input.tool, agent, binary, runner, stage: null, activeStages: new Set(), cancelled: false, fingerprint: resolved };
  liveRuns.set(runId, state);
  void runStages(state).catch(() => undefined);
  return runId;
};

export const stopAnalysis = async (runId: string): Promise<void> => {
  const state = liveRuns.get(runId);
  if (!state) return;
  state.cancelled = true;
  const stages = state.activeStages.size > 0 ? [...state.activeStages] : state.stage ? [state.stage] : [];
  const finishedAt = new Date().toISOString();
  if (stages.length > 0) {
    if (state.runner.stopRun) await state.runner.stopRun({ projectId: state.projectId, runId, stages });
    else {
      for (const stage of stages) await state.runner.remove?.(containerName(state.projectId, runId, stage));
    }
    for (const stage of stages) {
      updateStage(state.projectDir, runId, stage, { status: "stopped", finishedAt, note: "stopped from the viewer" });
    }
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
