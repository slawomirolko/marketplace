import "./helpers/isolated-home.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { tempDir } from "./helpers/temp.ts";

const MARKETPLACE = path.resolve(import.meta.dirname, "../..");
const WORKFLOWS = path.join(import.meta.dirname, "..", "workflows");
const WORKFLOW = "olko-review";
const PINNED_IMAGE = "node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202";
const STEP_IDS = ["m1-scope", "m2-skills", "m3-mcp", "m4-memory", "m5-optimizer"];

interface CaptureModule {
  mirrorInputs: (projectDir: string) => string[];
}

interface AnalysisModule {
  startAnalysis: (input: { projectDir: string; workflow: string; tool: "opencode" | "codex"; consent: string }) => Promise<unknown>;
  stopAnalysis: (runId: string) => Promise<void>;
}

interface HistoryModule {
  history: (projectDir: string) => { runs: RunRow[]; stages: StageRow[] };
  environmentFingerprint: (projectDir: string) => Promise<string> | string;
}

interface RunRow {
  id: string;
  status: string;
  fingerprint?: string | null;
  baselineTokens?: number | null;
  error?: string | null;
  finishedAt?: string | null;
}

interface StageRow {
  runId: string;
  stage: string;
  status: string;
  capturedTokens?: number | null;
  systemChars?: number | null;
  toolCount?: number | null;
  requestBytes?: number | null;
  deltaVsBaseline?: number | null;
  note?: string | null;
  requests?: number | null;
  workflowStatus?: string | null;
  checksPassed?: boolean | null;
  evidence?: {
    workflowStatus?: string;
    requests?: number;
    checksPassed?: boolean;
    changes?: string[];
    checks?: { ok: boolean; detail: string }[];
    gitActions?: { action: string; accepted: boolean; repo: string }[];
    pullRequests?: { number: number; title: string; url: string }[];
    denied?: number;
  } | null;
}

interface WorkflowSpec {
  nodes: { kind?: string; agent?: string; agents?: { agent?: string }[] }[];
}

const loadCapture = async (): Promise<CaptureModule> => {
  const loaded = (await import("../src/capture.ts")) as CaptureModule;
  assert.equal(typeof loaded.mirrorInputs, "function", "capture.ts exports mirrorInputs");
  return loaded;
};

const loadAnalysis = async (): Promise<AnalysisModule> => {
  const loaded = (await import("../src/cache-analysis.ts")) as AnalysisModule;
  for (const name of ["startAnalysis", "stopAnalysis"] as const) {
    assert.equal(typeof loaded[name], "function", `cache-analysis.ts exports ${name}`);
  }
  return loaded;
};

const loadHistory = async (): Promise<HistoryModule> => {
  const loaded = (await import("../src/analysis-history.ts")) as HistoryModule;
  for (const name of ["history", "environmentFingerprint"] as const) {
    assert.equal(typeof loaded[name], "function", `analysis-history.ts exports ${name}`);
  }
  return loaded;
};

const runIdOf = (result: unknown): string => {
  const value = typeof result === "string" ? result : (result as { runId?: unknown } | undefined)?.runId;
  assert.equal(typeof value, "string", "startAnalysis returns the run id");
  return value as string;
};

const executable = (file: string): boolean => {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

const openCodeBinary = (): string | undefined => {
  const configured = process.env.OPENCODE_BIN;
  if (configured && executable(configured)) return configured;
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, "opencode");
    if (executable(candidate)) return candidate;
  }
  const installed = path.join(os.homedir(), ".opencode", "bin", "opencode");
  return executable(installed) ? installed : undefined;
};

const dockerAnswers = (): boolean => {
  try {
    execFileSync("docker", ["info"], { stdio: "ignore", timeout: 20_000 });
    return true;
  } catch {
    return false;
  }
};

const imageAvailable = (): boolean => {
  try {
    execFileSync("docker", ["image", "inspect", PINNED_IMAGE], { stdio: "ignore", timeout: 20_000 });
    return true;
  } catch {
    return false;
  }
};

const pullImage = (): boolean => {
  try {
    execFileSync("docker", ["pull", PINNED_IMAGE], { stdio: "ignore", timeout: 600_000 });
    return true;
  } catch {
    return false;
  }
};

const firstStaticAgent = async (): Promise<string> => {
  const { expandWorkflowDir } = (await import("../src/workflow-yaml.ts")) as {
    expandWorkflowDir: (dir: string) => Map<string, WorkflowSpec>;
  };
  const spec = expandWorkflowDir(WORKFLOWS).get(WORKFLOW);
  assert.ok(spec, `workflow ${WORKFLOW} exists in ${WORKFLOWS}`);
  for (const node of spec.nodes) {
    if (node.kind !== "llm") continue;
    if (typeof node.agent === "string") return node.agent;
    const named = node.agents?.find((entry) => typeof entry.agent === "string")?.agent;
    if (typeof named === "string") return named;
  }
  assert.fail(`workflow ${WORKFLOW} configures no static agent`);
};

const waitFor = async <T>(read: () => T, done: (value: T) => boolean, label: string, timeoutMs = 900_000): Promise<T> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (done(value)) return value;
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${label}: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
};

test("measures a real baseline and a real step in Docker against the stub", { timeout: 1_200_000 }, async (t) => {
  const binary = openCodeBinary();
  if (!binary) {
    t.skip("the installed opencode CLI is absent: set OPENCODE_BIN or install ~/.opencode/bin/opencode");
    return;
  }
  if (!dockerAnswers()) {
    t.skip("Docker is unavailable: the docker CLI is missing or the daemon does not answer");
    return;
  }
  if (!imageAvailable() && !pullImage()) {
    t.skip(`the pinned image ${PINNED_IMAGE} is neither present nor pullable`);
    return;
  }
  for (const required of [".opencode/agents", ".agents/skills", "AGENTS.md", "opencode.json"]) {
    if (!fs.existsSync(path.join(MARKETPLACE, required))) {
      t.skip(`the gitignored mirror source ${required} is not installed in ${MARKETPLACE}`);
      return;
    }
  }

  const capture = await loadCapture();
  const analysis = await loadAnalysis();
  const historyModule = await loadHistory();
  const agent = await firstStaticAgent();

  const project = tempDir("analysis-docker-project-");
  for (const source of capture.mirrorInputs(MARKETPLACE)) {
    const relative = path.relative(MARKETPLACE, path.resolve(MARKETPLACE, source));
    const target = path.join(project, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(path.resolve(MARKETPLACE, source), target, { recursive: true });
  }
  fs.mkdirSync(path.join(project, ".git"), { recursive: true });
  fs.mkdirSync(path.join(project, ".factory"), { recursive: true });
  fs.writeFileSync(
    path.join(project, ".factory", "opencode-approvals.json"),
    `${JSON.stringify(STEP_IDS.map((step) => ({ workflow: WORKFLOW, step, approvedAt: "2026-12-23T00:00:00.000Z" })), null, 2)}\n`,
  );

  const consent = await historyModule.environmentFingerprint(project);
  const runId = runIdOf(await analysis.startAnalysis({ projectDir: project, workflow: WORKFLOW, tool: "opencode", consent }));
  let completed = false;
  try {
    const { runs, stages } = await waitFor(
      () => historyModule.history(project),
      (value) => value.runs.find((row) => row.id === runId)?.status !== "running",
      `analysis run ${runId} to finish`,
    );
    completed = true;
    const run = runs.find((row) => row.id === runId);
    assert.ok(run, "the run row is persisted");
    assert.equal(run.status, "completed", `the run completed: ${run.error ?? ""}`);
    assert.ok(run.fingerprint, "the run stores the resolved fingerprint");
    assert.ok(run.finishedAt, "a completed run carries finishedAt");

    const baseline = stages.find((row) => row.runId === runId && row.stage === "baseline");
    assert.ok(baseline, "the baseline stage is recorded");
    assert.equal(baseline.status, "completed", `the baseline container ran: ${baseline.note ?? ""}`);
    assert.ok((baseline.capturedTokens ?? 0) > 0, "the baseline captured a request with tokens");
    assert.ok((baseline.toolCount ?? 0) > 0, "the captured request carries the tool schemas");
    assert.equal(baseline.capturedTokens, Math.ceil((baseline.systemChars ?? 0) / 4), "capturedTokens is ceil(systemChars / 4)");
    assert.equal(run.baselineTokens, baseline.capturedTokens);
    assert.equal(baseline.workflowStatus, "done", "the baseline stage ran the real workflow to done");
    assert.equal(baseline.checksPassed, true, "the baseline sandbox passed its fixture checks");
    assert.ok((baseline.requests ?? 0) > 0, "the baseline stage recorded the real agent requests");
    assert.equal(baseline.evidence?.workflowStatus, "done");
    assert.equal(baseline.evidence?.checksPassed, true);
    assert.ok((baseline.evidence?.requests ?? 0) > 0);
    assert.ok(Array.isArray(baseline.evidence?.changes), "the stage evidence lists the files the workflow changed");
    assert.ok(Array.isArray(baseline.evidence?.gitActions), "the stage evidence lists the simulated git actions");
    assert.ok(Array.isArray(baseline.evidence?.pullRequests), "the stage evidence lists the simulated pull requests");
    assert.ok((baseline.evidence?.checks ?? []).every((check) => check.ok), JSON.stringify(baseline.evidence));
    assert.equal(baseline.evidence?.denied !== undefined, true, "the stage evidence counts denied external hosts");

    for (const stepId of STEP_IDS) {
      const step = stages.find((row) => row.runId === runId && row.stage === stepId);
      assert.ok(step, `the approved ${stepId} stage is recorded`);
      assert.equal(step.status, "completed", `the ${stepId} container ran: ${step.note ?? ""}`);
      assert.ok((step.capturedTokens ?? 0) > 0, `the ${stepId} stage captured a request`);
      assert.ok((step.capturedTokens ?? 0) < (baseline.capturedTokens ?? 0), `${stepId} shrinks the captured prefix below the baseline`);
      assert.ok((step.requestBytes ?? 0) < (baseline.requestBytes ?? 0), `${stepId} shrinks the captured request body below the baseline`);
      assert.ok((step.deltaVsBaseline ?? 0) < 0, `${stepId} reports a negative delta against the baseline`);
      assert.equal(step.deltaVsBaseline, (step.capturedTokens ?? 0) - (baseline.capturedTokens ?? 0));
      assert.equal(step.workflowStatus, "done", `${stepId} ran the real workflow to done`);
      assert.equal(step.checksPassed, true, `${stepId} passed its fixture checks`);
      assert.ok((step.requests ?? 0) > 0, `${stepId} recorded the real agent requests`);
      assert.equal(step.evidence?.checksPassed, true);
      assert.ok((step.evidence?.checks ?? []).every((check) => check.ok), JSON.stringify(step.evidence));
      assert.ok(step.evidence?.changes !== undefined);
    }
  } finally {
    if (!completed) {
      await analysis.stopAnalysis(runId).catch(() => undefined);
    }
  }
});
