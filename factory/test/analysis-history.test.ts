import "./helpers/isolated-home.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { withEnv } from "./helpers/env.ts";
import { tempDir } from "./helpers/temp.ts";

const WORKFLOW = "olko-review";
const PROJECT_ID = "marketplace";
const SHA256 = /^[0-9a-f]{64}$/;

interface RunRow {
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
  finishedAt?: string | null;
  requests?: number | null;
  workflowStatus?: string | null;
  checksPassed?: boolean | null;
  evidence?: Record<string, unknown> | null;
}

interface LastRun {
  run: RunRow;
  stale: boolean;
  changedFiles: string[];
}

interface HistoryModule {
  history: (projectDir: string) => { runs: RunRow[]; stages: StageRow[] };
  recordRun: (projectDir: string, row: Partial<RunRow>) => void;
  appendStage: (projectDir: string, row: Partial<StageRow>) => void;
  updateStage: (projectDir: string, runId: string, stage: string, patch: Partial<StageRow>) => void;
  finishRun: (projectDir: string, runId: string, patch: { status: string; finishedAt?: string; baselineTokens?: number; fingerprint?: string; error?: string }) => void;
  environmentFingerprint: (projectDir: string, probe?: () => string | Promise<string>) => Promise<string> | string;
  lastRun: (input: { projectDir: string; projectId: string; workflow: string }) => Promise<LastRun | undefined> | LastRun | undefined;
}

const loadHistory = async (): Promise<HistoryModule> => {
  const loaded = (await import("../src/analysis-history.ts")) as HistoryModule;
  for (const name of ["history", "recordRun", "appendStage", "updateStage", "finishRun", "environmentFingerprint", "lastRun"] as const) {
    assert.equal(typeof loaded[name], "function", `analysis-history.ts exports ${name}`);
  }
  return loaded;
};

const writeProject = (root: string): string => {
  const project = path.join(root, "project");
  fs.mkdirSync(path.join(project, ".opencode", "agents"), { recursive: true });
  fs.mkdirSync(path.join(project, ".opencode", "memory"), { recursive: true });
  fs.mkdirSync(path.join(project, ".agents", "skills", "olko-lint"), { recursive: true });
  fs.writeFileSync(path.join(project, "AGENTS.md"), "# Project rules\n\nKeep the prefix small.\n");
  fs.writeFileSync(path.join(project, "opencode.json"), `${JSON.stringify({ plugins: ["opencode-agent-memory@0.3.1"] }, null, 2)}\n`);
  fs.writeFileSync(path.join(project, ".opencode", "agents", "olko-review-orchestrator.md"), "---\ndescription: The workflow agent.\n---\n\n# Agent\n");
  fs.writeFileSync(path.join(project, ".opencode", "memory", "olko-review-orchestrator.md"), "---\nlabel: olko-review-orchestrator\n---\n\nDurable note.\n");
  fs.writeFileSync(path.join(project, ".agents", "skills", "olko-lint", "SKILL.md"), "---\nname: olko-lint\ndescription: Lints things.\n---\n\nLint body.\n");
  return project;
};

const runRow = (id: string, overrides: Partial<RunRow> = {}): Partial<RunRow> => ({
  id,
  projectId: PROJECT_ID,
  workflow: WORKFLOW,
  tool: "opencode",
  agent: "olko-review-orchestrator",
  status: "running",
  startedAt: "2026-12-23T10:00:00.000Z",
  ...overrides,
});

test("stores runs and stages in sqlite and reports staleness", async () => {
  const historyModule = await loadHistory();
  const root = tempDir("analysis-history-");
  const project = writeProject(root);
  const database = path.join(project, ".factory", "analysis.db");

  const empty = historyModule.history(project);
  assert.deepEqual(empty.runs, [], "an absent database reads as no runs");
  assert.deepEqual(empty.stages, [], "an absent database reads as no stages");
  assert.equal(fs.existsSync(database), true, `the read creates ${database}`);

  historyModule.recordRun(project, runRow("older", { startedAt: "2026-12-22T09:00:00.000Z" }));
  historyModule.recordRun(project, runRow("newer", { startedAt: "2026-12-23T09:00:00.000Z" }));
  historyModule.recordRun(project, runRow("null-status", { status: null as unknown as string, startedAt: "2026-12-23T10:00:00.000Z" }));
  historyModule.recordRun(project, runRow("odd-status", { status: "paused", startedAt: "2026-12-23T11:00:00.000Z", finishedAt: "2026-12-23T11:30:00.000Z" }));

  historyModule.appendStage(project, { runId: "newer", stage: "baseline", status: "running" });
  historyModule.appendStage(project, { runId: "newer", stage: "m2-skills", status: "running" });
  historyModule.updateStage(project, "newer", "baseline", {
    status: "completed",
    capturedTokens: 900,
    systemChars: 3600,
    toolCount: 10,
    requestBytes: 5000,
    deltaVsBaseline: 0,
    finishedAt: "2026-12-23T11:00:00.000Z",
    requests: 4,
    workflowStatus: "done",
    checksPassed: true,
    evidence: {
      workflowStatus: "done",
      requests: 4,
      checksPassed: true,
      changes: ["hello.txt"],
      gitActions: [{ action: "push", accepted: true, repo: "project.git" }],
      pullRequests: [{ number: 1, title: "Add Hello World", url: "https://github.com/sandbox/project/pull/1" }],
    },
  });
  historyModule.updateStage(project, "newer", "m2-skills", {
    status: "completed",
    capturedTokens: 800,
    systemChars: 3200,
    toolCount: 8,
    requestBytes: 4200,
    deltaVsBaseline: -100,
    note: "shrunk skills",
    requests: 4,
    workflowStatus: "done",
    checksPassed: true,
    evidence: { workflowStatus: "done", requests: 4, checksPassed: true },
  });
  historyModule.finishRun(project, "newer", {
    status: "completed",
    finishedAt: "2026-12-23T11:05:00.000Z",
    baselineTokens: 900,
    fingerprint: "a".repeat(64),
  });

  const reopened = await loadHistory();
  const { runs, stages } = reopened.history(project);
  assert.deepEqual(
    runs.map((row) => row.id),
    ["odd-status", "null-status", "newer", "older"],
    "runs come back newest first",
  );
  const newer = runs.find((row) => row.id === "newer");
  assert.ok(newer, "the completed run is stored");
  assert.equal(newer.status, "completed");
  assert.equal(newer.finishedAt, "2026-12-23T11:05:00.000Z");
  assert.equal(newer.baselineTokens, 900);
  assert.equal(newer.fingerprint, "a".repeat(64));
  assert.equal(newer.agent, "olko-review-orchestrator");
  assert.equal(newer.tool, "opencode");

  const baseline = stages.find((row) => row.runId === "newer" && row.stage === "baseline");
  assert.ok(baseline, "the baseline stage row is stored");
  assert.equal(baseline.status, "completed");
  assert.equal(baseline.capturedTokens, 900);
  assert.equal(baseline.systemChars, 3600);
  assert.equal(baseline.toolCount, 10);
  assert.equal(baseline.deltaVsBaseline, 0);
  assert.equal(baseline.requestBytes, 5000);
  assert.equal(baseline.finishedAt, "2026-12-23T11:00:00.000Z");
  assert.equal(baseline.requests, 4);
  assert.equal(baseline.workflowStatus, "done");
  assert.equal(baseline.checksPassed, true);
  assert.deepEqual(baseline.evidence, {
    workflowStatus: "done",
    requests: 4,
    checksPassed: true,
    changes: ["hello.txt"],
    gitActions: [{ action: "push", accepted: true, repo: "project.git" }],
    pullRequests: [{ number: 1, title: "Add Hello World", url: "https://github.com/sandbox/project/pull/1" }],
  });
  const skills = stages.find((row) => row.runId === "newer" && row.stage === "m2-skills");
  assert.equal(skills?.status, "completed");
  assert.equal(skills?.deltaVsBaseline, -100);
  assert.equal(skills?.requestBytes, 4200);
  assert.equal(skills?.requests, 4);
  assert.equal(skills?.workflowStatus, "done");
  assert.equal(skills?.checksPassed, true);
  assert.deepEqual(skills?.evidence, { workflowStatus: "done", requests: 4, checksPassed: true });

  const nullStatus = runs.find((row) => row.id === "null-status");
  assert.equal(nullStatus?.status, "unknown", "a null status reads back as unknown");
  assert.equal(nullStatus?.workflow, WORKFLOW);
  assert.equal(nullStatus?.startedAt, "2026-12-23T10:00:00.000Z");
  const oddStatus = runs.find((row) => row.id === "odd-status");
  assert.equal(oddStatus?.status, "unknown", "an unknown status reads back as unknown");
  assert.equal(oddStatus?.finishedAt, "2026-12-23T11:30:00.000Z");
});

test("hashes the mirrored inputs, the OpenCode version and the Docker image into one fingerprint", async () => {
  const historyModule = await loadHistory();
  const project = writeProject(tempDir("analysis-fingerprint-"));
  const home = tempDir("analysis-fingerprint-home-");
  const bin = path.join(home, "bin");
  fs.mkdirSync(bin, { recursive: true });
  const fake = path.join(bin, "opencode");
  fs.writeFileSync(fake, "#!/bin/sh\necho 'opencode 9.9.9'\n", { mode: 0o755 });

  const absent = await withEnv({ HOME: home, PATH: "", OPENCODE_BIN: undefined }, () => historyModule.environmentFingerprint(project, () => "image: absent"));
  assert.match(String(absent), SHA256, "an empty PATH yields a fingerprint, not a throw");
  const versioned = await withEnv({ HOME: home, PATH: bin, OPENCODE_BIN: undefined }, () => historyModule.environmentFingerprint(project, () => "image: absent"));
  assert.match(String(versioned), SHA256);
  assert.notEqual(absent, versioned, "the OpenCode version string is part of the fingerprint");

  const first = await historyModule.environmentFingerprint(project, () => "sha256:aaa");
  const second = await historyModule.environmentFingerprint(project, () => "sha256:bbb");
  assert.match(String(first), SHA256);
  assert.notEqual(first, second, "a repointed image id changes the fingerprint");

  const notPulled = await historyModule.environmentFingerprint(project, () => "image: absent");
  const noDocker = await historyModule.environmentFingerprint(project, () => "docker: absent");
  assert.notEqual(notPulled, noDocker, "the not-pulled image and the unavailable Docker daemon differ");
  assert.notEqual(notPulled, first, "the not-pulled image differs from a resolved image id");
});

test("lastRun compares the stored fingerprint and names up to ten changed files", async () => {
  const historyModule = await loadHistory();
  const project = writeProject(tempDir("analysis-last-run-"));
  const current = await historyModule.environmentFingerprint(project);
  historyModule.recordRun(project, runRow("latest", { status: "completed", finishedAt: "2026-12-23T11:00:00.000Z", fingerprint: String(current) }));

  const fresh = await historyModule.lastRun({ projectDir: project, projectId: PROJECT_ID, workflow: WORKFLOW });
  assert.ok(fresh, "lastRun returns the newest run of the workflow");
  assert.equal(fresh.run.id, "latest");
  assert.equal(fresh.stale, false, "an untouched project is up to date");
  assert.deepEqual(fresh.changedFiles, []);

  fs.writeFileSync(path.join(project, "AGENTS.md"), `${fs.readFileSync(path.join(project, "AGENTS.md"), "utf8")}Changed.\n`);
  const moved = await historyModule.lastRun({ projectDir: project, projectId: PROJECT_ID, workflow: WORKFLOW });
  assert.equal(moved?.stale, true, "a changed project is stale");
  assert.ok(moved?.changedFiles.includes("AGENTS.md"), `changedFiles names the changed path: ${JSON.stringify(moved?.changedFiles)}`);
  assert.ok(
    moved?.changedFiles.every((file) => !path.isAbsolute(file)),
    "changedFiles lists project-relative paths",
  );

  const agents = path.join(project, ".opencode", "agents");
  for (let index = 0; index < 12; index += 1) {
    fs.writeFileSync(path.join(agents, `extra-${index}.md`), `---\ndescription: Extra ${index}.\n---\n\n# Extra ${index}\n`);
  }
  const capped = await historyModule.lastRun({ projectDir: project, projectId: PROJECT_ID, workflow: WORKFLOW });
  assert.equal(capped?.stale, true);
  assert.equal(capped?.changedFiles.length, 10, "changedFiles stops at ten paths");
  assert.ok(capped?.changedFiles.every((file) => !path.isAbsolute(file)));

  const otherWorkflow = await historyModule.lastRun({ projectDir: project, projectId: PROJECT_ID, workflow: "hello" });
  assert.equal(otherWorkflow, undefined, "a workflow without a run has no last run");
});

test("throws with the database path when it cannot be opened", async () => {
  const historyModule = await loadHistory();
  const project = writeProject(tempDir("analysis-unopenable-"));
  const database = path.join(project, ".factory", "analysis.db");
  fs.mkdirSync(database, { recursive: true });

  assert.throws(
    () => historyModule.history(project),
    (error: unknown) => String((error as Error).message).includes(database),
    `the failure names ${database}`,
  );
});
