/**
 * The viewer routes of the per-workflow OpenCode measurement: the audit payload carries the step ledger
 * (AC13), the agent steps list and its approval write (AC15), and the analysis start/stop/run/consent/history
 * routes (AC20).
 *
 * Assumed contracts:
 *   GET  /api/opencode-audit?projectId=&workflow=  -> { ...audit, steps: [{ id, step, status, verdict?, deltaTokens?, totalTokens?, ... }] }
 *   GET  /api/agent-steps?projectId=&workflow=&tool= -> { steps: [{ id, tool, title, changes, workflow, agents, test, status }] }
 *   POST /api/agent-steps/approve { projectId, workflow, step } -> the refreshed list, behind x-factory-action: agent-steps
 *   POST /api/analysis/start { projectId, workflow, tool, consentFingerprint } -> { runId }, behind x-factory-action: analysis-start
 *   POST /api/analysis/stop  { runId } -> the stopped run, behind x-factory-action: analysis-stop
 *   GET  /api/analysis/run?id= -> { runId, status, stages: [{ stage, status, ... }] }
 *   GET  /api/analysis/consent?projectId= -> { fingerprint, recorded, commands: { image, mcpServer, plugin } }
 *   GET  /api/analysis/history?projectId=&workflow= -> { runs: [...], lastRun: { stale, changedFiles, ... } }
 *   createDataApi takes an optional `analysisRunner` (the second argument of cache-analysis startAnalysis):
 *   { available(), fingerprint(projectDir, image?), ensureImage(), runStage({ projectId, runId, stage }),
 *     stopRun({ projectId, runId, stages }), recover({ projectId, live }) }.
 */
import "./helpers/isolated-home.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { ALLOWED_HOST, ALLOWED_HOSTS, ALLOWED_ORIGIN, callerFor } from "./helpers/data-api.ts";
import { until } from "./helpers/poll.ts";
import { tempDir } from "./helpers/temp.ts";

const home = tempDir("factory-opencode-audit-route-home-");
process.env.FACTORY_HOME_DIR = home;
process.env.FACTORY_PROJECTS_FILE = path.join(tempDir("factory-opencode-audit-route-projects-"), "projects.json");

const opencodeBin = path.join(tempDir("factory-opencode-audit-route-bin-"), "opencode");
fs.writeFileSync(opencodeBin, "#!/bin/sh\necho 'opencode test'\n", { mode: 0o755 });
process.env.OPENCODE_BIN = opencodeBin;

const { apiMiddleware, createDataApi } = await import("../src/viewer-data.ts");
const { projectsAction } = await import("../src/projects.ts");

const factoryDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const configFile = path.join(factoryDir, "config", "factory.yaml");
const PROJECT_ID = "audit-project";
const PROJECT_DIR = path.resolve(tempDir("factory-opencode-audit-route-project-"));
const SELECTED_WORKFLOW = "olko-review";
const FEATURE_WORKFLOW = "olko-software-factory-feature";
const DONE_RUN = "r-aaaaaaaa";
const RUNNING_RUN = "r-bbbbbbbb";
const DONE_COMPARISON = { beforeTokens: 1000, afterTokens: 800, savedTokens: 200, savedPercent: 20, improved: true };
const RUNNING_COMPARISON = { beforeTokens: 1000, afterTokens: 999, savedTokens: 1, savedPercent: 0, improved: true };
const UPSTREAM = "Send agents/opencode/olko-review.md to olko-marketplace-upstream; skills/software-factory/olko-review stays project-local.";
const PINNED_IMAGE = "node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202";

fs.mkdirSync(path.join(PROJECT_DIR, ".opencode", "agents"), { recursive: true });
fs.mkdirSync(path.join(PROJECT_DIR, ".agents", "skills", "olko-review"), { recursive: true });
fs.writeFileSync(path.join(PROJECT_DIR, "AGENTS.md"), `# Project rules\n\n${"a".repeat(120)}\n`);
fs.writeFileSync(path.join(PROJECT_DIR, "opencode.json"), `${JSON.stringify({ mcp: { docs: { type: "remote", url: "https://example.com/mcp" } } }, null, 2)}\n`);
fs.writeFileSync(
  path.join(PROJECT_DIR, ".opencode", "agents", "olko-review.md"),
  ["---", "description: Reviews plans.", "permission:", "  skill:", '    "*": deny', "---", "", "review body", ""].join("\n"),
);
fs.writeFileSync(path.join(PROJECT_DIR, ".agents", "skills", "olko-review", "SKILL.md"), ["---", "name: olko-review", "description: Reviews a plan.", "---", "", "skill body", ""].join("\n"));
projectsAction({ action: "add", path: PROJECT_DIR, id: PROJECT_ID });

function writeRun(runId: string, status: string, at: string, comparison: typeof DONE_COMPARISON): void {
  const runsDir = path.join(dataDir, "runs");
  fs.mkdirSync(runsDir, { recursive: true });
  const run = {
    runId,
    goal: `Optimize ${PROJECT_ID} for OpenCode`,
    workflow: "olko-opencode-cache-optimizer",
    input: { projectId: PROJECT_ID, project: PROJECT_DIR, workflow: SELECTED_WORKFLOW },
    status,
    events: [{ type: "run_started", at }],
    state: {
      compare: comparison,
      "measure-before": { blocks: [], findings: [], total: comparison.beforeTokens, unmeasured: [] },
      "measure-after": { blocks: [], findings: [], total: comparison.afterTokens, unmeasured: [] },
      report: { report: { summary: "smaller", edits: ["AGENTS.md"], revert: "git checkout -- AGENTS.md", upstream: UPSTREAM } },
    },
  };
  fs.writeFileSync(path.join(runsDir, `${runId}.json`), JSON.stringify(run));
}

const dataDir = tempDir("factory-opencode-audit-route-data-");
writeRun(DONE_RUN, "done", "2026-01-01T00:00:00.000Z", DONE_COMPARISON);
writeRun(RUNNING_RUN, "running", "2026-02-01T00:00:00.000Z", RUNNING_COMPARISON);

const data = createDataApi({ factoryDir, dataDir, configFile, demo: false, listModels: async () => null });
const call = callerFor(apiMiddleware(data, ALLOWED_HOSTS));
const viewerHeaders = { host: ALLOWED_HOST };
const agentStepsHeaders = { "x-factory-action": "agent-steps", origin: ALLOWED_ORIGIN };
const analysisStartHeaders = { "x-factory-action": "analysis-start", origin: ALLOWED_ORIGIN };
const analysisStopHeaders = { "x-factory-action": "analysis-stop", origin: ALLOWED_ORIGIN };
const STEP_IDS = ["m1-scope", "m2-skills", "m3-mcp", "m4-memory", "m5-optimizer"];

interface LedgerAudit {
  blocks: unknown[];
  findings: unknown[];
  total: number;
  fixedTokens: number;
  memoryTokens: number;
  onDemandTokens: number;
  unmeasured: string[];
}

interface RouteLedgerModule {
  recordAuditStep: (input: { ledger: string; workflow: string; step: string; audit: LedgerAudit; note?: string }) => unknown;
  readAuditLedger: (input: { ledger: string; workflow: string }) => unknown;
}

const LEDGER_MODULE = new URL("../src/opencode-ledger.ts", import.meta.url).href;

async function loadLedger(): Promise<RouteLedgerModule> {
  let loaded: Record<string, unknown> = {};
  try {
    loaded = (await import(LEDGER_MODULE)) as Record<string, unknown>;
  } catch (error) {
    assert.fail(`factory/src/opencode-ledger.ts must load: ${error instanceof Error ? error.message : String(error)}`);
  }
  assert.equal(typeof loaded.recordAuditStep, "function", "factory/src/opencode-ledger.ts exports recordAuditStep");
  assert.equal(typeof loaded.readAuditLedger, "function", "factory/src/opencode-ledger.ts exports readAuditLedger");
  return { recordAuditStep: loaded.recordAuditStep as RouteLedgerModule["recordAuditStep"], readAuditLedger: loaded.readAuditLedger as RouteLedgerModule["readAuditLedger"] };
}

function auditOf(total: number): LedgerAudit {
  return {
    blocks: [{ id: "agents-md", file: path.join(PROJECT_DIR, "AGENTS.md"), chars: 4, tokens: 1, owner: "project-local" }],
    findings: [],
    total,
    fixedTokens: total - 100,
    memoryTokens: 100,
    onDemandTokens: 0,
    unmeasured: [],
  };
}

function stepsOf(body: unknown): Array<Record<string, unknown>> {
  const steps = Array.isArray(body) ? body : (body as { steps?: unknown } | null)?.steps;
  assert.ok(Array.isArray(steps), "the response lists the steps");
  return steps as Array<Record<string, unknown>>;
}

function stepNamed(rows: Array<Record<string, unknown>>, id: string): Record<string, unknown> {
  const row = rows.find((candidate) => candidate.id === id);
  assert.ok(row, `the list carries step ${id} (got ${rows.map((candidate) => String(candidate.id)).join(", ")})`);
  return row;
}

function registeredProject(id: string, prefix: string): string {
  const dir = path.resolve(tempDir(prefix));
  fs.mkdirSync(dir, { recursive: true });
  projectsAction({ action: "add", path: dir, id });
  return dir;
}

function approvalSteps(file: string): string[] {
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  const list = Array.isArray(parsed) ? parsed : (parsed as { approvals?: unknown } | null)?.approvals;
  assert.ok(Array.isArray(list), `the approvals file ${file} holds a list`);
  return (list as unknown[]).map((item) => (typeof item === "string" ? item : String((item as { step?: unknown } | null)?.step ?? "")));
}

interface StageMeasurement {
  systemChars: number;
  toolCount: number;
  requestBytes: number;
}

/** The runner `createDataApi` takes through its optional `analysisRunner` injection (AC18/AC20). */
interface FakeAnalysisRunner {
  available: () => Promise<boolean>;
  fingerprint: (projectDir: string, image?: string) => Promise<string>;
  ensureImage: () => Promise<string>;
  runStage: (input: { projectId: string; runId: string; stage: string }) => Promise<StageMeasurement>;
  stopRun: (input: { projectId: string; runId: string; stages: readonly string[] }) => Promise<void>;
  recover: (input: { projectId: string; live: readonly string[] }) => Promise<readonly string[]>;
}

function fakeAnalysisRunner({ available = true, hold = false, leftovers = [] as readonly string[] } = {}) {
  const calls: Record<string, unknown[]> = {};
  const record = (name: string, args: unknown[]) => {
    (calls[name] ??= []).push(args);
  };
  let image = "absent";
  let release: () => void = () => {};
  const pendingStage = new Promise<void>((resolve) => {
    release = resolve;
  });
  const runner: FakeAnalysisRunner = {
    async available() {
      record("available", []);
      return available;
    },
    async fingerprint(_projectDir, override) {
      record("fingerprint", [override]);
      return `fp:${override ?? image}`;
    },
    async ensureImage() {
      record("ensureImage", []);
      if (!available) throw new Error("docker is not available");
      image = "sha256:resolved";
      return image;
    },
    async runStage(input) {
      record("runStage", [input]);
      if (hold) await pendingStage;
      return { systemChars: 4000, toolCount: 10, requestBytes: 9000 };
    },
    async stopRun(input) {
      record("stopRun", [input]);
      release();
    },
    async recover(input) {
      record("recover", [input]);
      return leftovers;
    },
  };
  return { runner, calls, release: () => release() };
}

function analysisCall(runner: FakeAnalysisRunner) {
  const options = { factoryDir, dataDir: tempDir("factory-opencode-audit-route-analysis-data-"), configFile, demo: false, listModels: async () => null, analysisRunner: runner };
  return callerFor(apiMiddleware(createDataApi(options as unknown as Parameters<typeof createDataApi>[0]), ALLOWED_HOSTS));
}

const ANALYSIS_WORKFLOW = "olko-review";

function analysisProject(id: string): string {
  const dir = path.resolve(tempDir(`factory-analysis-${id}-`));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "opencode.json"), `${JSON.stringify({ plugin: ["opencode-agent-memory@0.2.0"], mcp: { docs: { type: "local", command: ["node", "server.js"] } } }, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, "AGENTS.md"), "# Project rules\n");
  projectsAction({ action: "add", path: dir, id });
  return dir;
}

interface ConsentBody {
  fingerprint: string;
  recorded: boolean;
  commands: { image: string | null; mcpServer: string | null; plugin: string | null };
}

async function consentOf(call: ReturnType<typeof callerFor>, projectId: string): Promise<ConsentBody> {
  const response = await call("GET", `/api/analysis/consent?projectId=${projectId}`, { headers: viewerHeaders });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const body = response.body as { fingerprint?: unknown; recorded?: unknown; commands?: { image?: unknown; mcpServer?: unknown; plugin?: unknown } };
  assert.equal(typeof body.fingerprint, "string", "the consent route reports the current fingerprint");
  return {
    fingerprint: String(body.fingerprint),
    recorded: body.recorded === true,
    commands: {
      image: typeof body.commands?.image === "string" ? body.commands.image : null,
      mcpServer: typeof body.commands?.mcpServer === "string" ? body.commands.mcpServer : null,
      plugin: typeof body.commands?.plugin === "string" ? body.commands.plugin : null,
    },
  };
}

function startedId(body: unknown): string {
  const value = (body as { runId?: unknown; id?: unknown } | null)?.runId ?? (body as { id?: unknown } | null)?.id;
  assert.equal(typeof value, "string", "the start route returns the run id");
  assert.ok((value as string).length > 0, "the returned run id is not empty");
  return value as string;
}

function stageNames(body: unknown): string[] {
  const stages = Array.isArray(body) ? body : (body as { stages?: unknown } | null)?.stages;
  assert.ok(Array.isArray(stages), "the run route returns its live stage list");
  return (stages as Array<Record<string, unknown>>).map((stage) => String(stage.stage ?? stage.name ?? ""));
}

function historyRows(body: unknown): Array<Record<string, unknown>> {
  const runs = (body as { runs?: unknown; history?: unknown } | null)?.runs ?? (body as { history?: unknown } | null)?.history;
  assert.ok(Array.isArray(runs), "the history route returns the stored runs");
  return runs as Array<Record<string, unknown>>;
}

function lastRunOf(body: unknown): Record<string, unknown> {
  const lastRun = (body as { lastRun?: unknown } | null)?.lastRun;
  assert.ok(lastRun && typeof lastRun === "object", "the history route returns lastRun");
  return lastRun as Record<string, unknown>;
}

const RUNS_SCHEMA =
  "CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, projectId TEXT, workflow TEXT, tool TEXT, agent TEXT, status TEXT, startedAt TEXT, finishedAt TEXT, baselineTokens INTEGER, fingerprint TEXT, error TEXT)";
const STAGES_SCHEMA =
  "CREATE TABLE IF NOT EXISTS stages (runId TEXT, stage TEXT, status TEXT, capturedTokens INTEGER, systemChars INTEGER, toolCount INTEGER, requestBytes INTEGER, deltaVsBaseline INTEGER, note TEXT, finishedAt TEXT, requests INTEGER, workflowStatus TEXT, checksPassed INTEGER, evidence TEXT)";

function historyDb(projectDir: string): DatabaseSync {
  const file = path.join(projectDir, ".factory", "analysis.db");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`${RUNS_SCHEMA}; ${STAGES_SCHEMA};`);
  return db;
}

const checksPassedCell = (value: boolean | null | undefined): number | null => {
  if (value === undefined || value === null) return null;
  return value ? 1 : 0;
};

function seedRun(
  projectDir: string,
  run: {
    id: string;
    projectId: string;
    workflow: string;
    status: string;
    fingerprint: string | null;
    stages?: Array<{
      stage: string;
      status: string;
      note?: string;
      deltaVsBaseline?: number | null;
      requests?: number | null;
      workflowStatus?: string | null;
      checksPassed?: boolean | null;
      evidence?: Record<string, unknown> | null;
    }>;
  },
): void {
  const db = historyDb(projectDir);
  db.prepare("INSERT OR REPLACE INTO runs (id, projectId, workflow, tool, agent, status, startedAt, finishedAt, baselineTokens, fingerprint, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
    run.id,
    run.projectId,
    run.workflow,
    "opencode",
    "olko-review-orchestrator",
    run.status,
    "2026-12-23T10:00:00.000Z",
    run.status === "completed" ? "2026-12-23T10:05:00.000Z" : null,
    run.status === "completed" ? 4000 : null,
    run.fingerprint,
    null,
  );
  for (const stage of run.stages ?? []) {
    db.prepare(
      "INSERT INTO stages (runId, stage, status, capturedTokens, systemChars, toolCount, deltaVsBaseline, note, requests, workflowStatus, checksPassed, evidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      run.id,
      stage.stage,
      stage.status,
      null,
      null,
      null,
      stage.deltaVsBaseline ?? null,
      stage.note ?? null,
      stage.requests ?? null,
      stage.workflowStatus ?? null,
      checksPassedCell(stage.checksPassed),
      stage.evidence === undefined || stage.evidence === null ? null : JSON.stringify(stage.evidence),
    );
  }
  db.close();
}

function runRow(projectDir: string, id: string): { status?: unknown; finishedAt?: unknown } | undefined {
  const db = historyDb(projectDir);
  const row = db.prepare("SELECT status, finishedAt FROM runs WHERE id = ?").get(id) as { status?: unknown; finishedAt?: unknown } | undefined;
  db.close();
  return row;
}

function stageNote(projectDir: string, runId: string, stage: string): unknown {
  const db = historyDb(projectDir);
  const row = db.prepare("SELECT note FROM stages WHERE runId = ? AND stage = ?").get(runId, stage) as { note?: unknown } | undefined;
  db.close();
  return row?.note;
}

test("the audit route names an unregistered project in a 400", async () => {
  const response = await call("GET", "/api/opencode-audit?projectId=no-such-project&workflow=olko-review", { headers: viewerHeaders });

  assert.equal(response.status, 400, JSON.stringify(response.body));
  assert.match(String((response.body as { error: string }).error), /no-such-project/);
});

test("a workflow outside the installed set is a 400", async () => {
  const response = await call("GET", `/api/opencode-audit?projectId=${PROJECT_ID}&workflow=no-such-workflow`, { headers: viewerHeaders });

  assert.equal(response.status, 400, JSON.stringify(response.body));
  assert.match(String((response.body as { error: string }).error), /no-such-workflow/);
});

test("the route carries the comparison of the last finished optimizer run and ignores an unfinished one", async () => {
  const response = await call("GET", `/api/opencode-audit?projectId=${PROJECT_ID}&workflow=${SELECTED_WORKFLOW}`, { headers: viewerHeaders });

  assert.equal(response.status, 200, JSON.stringify(response.body));
  const body = response.body as {
    blocks: unknown[];
    findings: unknown[];
    total: number;
    unmeasured: string[];
    comparison: typeof DONE_COMPARISON;
    runId: string;
    upstream: string;
  };
  assert.ok(Array.isArray(body.blocks) && body.blocks.length > 0, "the live audit lists its blocks");
  assert.ok(Array.isArray(body.findings), "the live audit lists its findings");
  assert.equal(typeof body.total, "number", "the live audit reports its estimated total");
  assert.ok(Array.isArray(body.unmeasured), "the live audit names what it cannot measure");
  assert.deepEqual(body.comparison, DONE_COMPARISON);
  assert.equal(body.runId, DONE_RUN, "the newer unfinished run is ignored");
  assert.equal(body.upstream, UPSTREAM);
});

test("a foreign host is a 403", async () => {
  const response = await call("GET", `/api/opencode-audit?projectId=${PROJECT_ID}&workflow=${SELECTED_WORKFLOW}`, { headers: { host: "example.com" } });

  assert.equal(response.status, 403, JSON.stringify(response.body));
});

test("the audit route returns every catalogued step as suggested when the project has no ledger", async () => {
  const projectId = "audit-empty-ledger-project";
  const projectDir = path.resolve(tempDir("factory-opencode-audit-route-empty-ledger-"));
  fs.mkdirSync(path.join(projectDir, ".opencode", "agents"), { recursive: true });
  fs.writeFileSync(path.join(projectDir, "AGENTS.md"), "# Project rules\n");
  fs.writeFileSync(path.join(projectDir, ".opencode", "agents", "olko-review.md"), ["---", "description: Reviews plans.", "---", "", "review body", ""].join("\n"));
  projectsAction({ action: "add", path: projectDir, id: projectId });

  const response = await call("GET", `/api/opencode-audit?projectId=${projectId}&workflow=${SELECTED_WORKFLOW}`, { headers: viewerHeaders });

  assert.equal(response.status, 200, JSON.stringify(response.body));
  const steps = stepsOf((response.body as { steps?: unknown }).steps);
  assert.deepEqual(
    steps.map((entry) => entry.step),
    STEP_IDS,
    "a project without a ledger still lists the whole workflow catalogue in fixed order",
  );
  assert.deepEqual(
    steps.map((entry) => entry.id),
    STEP_IDS,
    "each catalogue row carries the same value as its step",
  );
  for (const entry of steps) {
    assert.equal(entry.status, "suggested", `step ${String(entry.step)} is suggested without a ledger row or an approval`);
  }
});

test("the audit route returns the catalogued steps of the audited workflow with their recorded ledger values", async () => {
  const { recordAuditStep } = await loadLedger();
  const ledger = path.join(PROJECT_DIR, ".factory", "opencode-steps.json");
  await recordAuditStep({ ledger, workflow: SELECTED_WORKFLOW, step: "m1-scope", audit: auditOf(12000), note: "scope" });
  await recordAuditStep({ ledger, workflow: SELECTED_WORKFLOW, step: "m5-optimizer", audit: auditOf(11000), note: "optimizer" });
  await recordAuditStep({ ledger, workflow: FEATURE_WORKFLOW, step: "m1-scope", audit: auditOf(9000) });

  const response = await call("GET", `/api/opencode-audit?projectId=${PROJECT_ID}&workflow=${SELECTED_WORKFLOW}`, { headers: viewerHeaders });

  assert.equal(response.status, 200, JSON.stringify(response.body));
  const steps = stepsOf((response.body as { steps?: unknown }).steps);
  assert.deepEqual(
    steps.map((entry) => entry.step),
    STEP_IDS,
    "the route lists every catalogued step of the audited workflow, not another workflow's",
  );
  assert.equal(
    steps.some((entry) => entry.totalTokens === 9000),
    false,
    "the other workflow's ledger row does not leak into the list",
  );
  const scope = steps[0]!;
  assert.equal(scope.verdict, "first", "the first step keeps its verdict");
  assert.equal(scope.totalTokens, 12000, "the route carries the recorded total");
  assert.equal(scope.status, "suggested", "a ledger row without an approval stays suggested");
  const optimizer = steps[4]!;
  assert.equal(optimizer.verdict, "improved", "the second step carries its verdict");
  assert.equal(optimizer.deltaTokens, -1000, "the second step carries its delta");
  assert.equal(optimizer.totalTokens, 11000, "the second step carries its recorded total");
  assert.equal(optimizer.status, "suggested", "a measured step without an approval stays suggested");
});

test("the agent-steps route names an unregistered project and an unknown workflow in a 400", async () => {
  const unregistered = await call("GET", "/api/agent-steps?projectId=no-such-project&workflow=olko-review&tool=opencode");
  assert.equal(unregistered.status, 400, JSON.stringify(unregistered.body));
  assert.match(String((unregistered.body as { error: string }).error), /no-such-project/);

  const projectId = "agent-steps-unknown-workflow-project";
  registeredProject(projectId, "factory-agent-steps-unknown-workflow-");
  const unknown = await call("GET", `/api/agent-steps?projectId=${projectId}&workflow=no-such-workflow&tool=opencode`);
  assert.equal(unknown.status, 400, JSON.stringify(unknown.body));
  assert.match(String((unknown.body as { error: string }).error), /no-such-workflow/);
});

test("the agent-steps route lists every catalogued step with a suggested status and its covering test", async () => {
  const projectId = "agent-steps-suggested-project";
  registeredProject(projectId, "factory-agent-steps-suggested-");

  const response = await call("GET", `/api/agent-steps?projectId=${projectId}&workflow=olko-review&tool=opencode`);

  assert.equal(response.status, 200, JSON.stringify(response.body));
  const steps = stepsOf(response.body);
  assert.ok(steps.length >= STEP_IDS.length, `the route lists every measured step (got ${steps.length})`);
  for (const id of STEP_IDS) stepNamed(steps, id);
  for (const step of steps) {
    assert.equal(step.workflow, "olko-review", `step ${String(step.id)} belongs to the requested workflow`);
    assert.equal(step.status, "suggested", `step ${String(step.id)} starts suggested without an approval or a ledger row`);
    assert.equal(typeof step.title, "string", `step ${String(step.id)} carries its title`);
    assert.equal(typeof step.changes, "string", `step ${String(step.id)} carries what it changes`);
    assert.equal(typeof step.test, "string", `step ${String(step.id)} carries its covering test`);
    assert.ok(Array.isArray(step.agents), `step ${String(step.id)} carries its agent names`);
  }
});

test("the agent-steps route lists every measured step of olko-software-factory-feature", async () => {
  const projectId = "agent-steps-feature-project";
  registeredProject(projectId, "factory-agent-steps-feature-");

  const response = await call("GET", `/api/agent-steps?projectId=${projectId}&workflow=${FEATURE_WORKFLOW}&tool=opencode`);

  assert.equal(response.status, 200, JSON.stringify(response.body));
  const steps = stepsOf(response.body);
  assert.deepEqual(
    steps.map((step) => step.id),
    STEP_IDS,
    "the feature workflow carries every measured step in fixed order",
  );
  for (const step of steps) {
    assert.equal(step.workflow, FEATURE_WORKFLOW, `step ${String(step.id)} belongs to the feature workflow`);
    assert.equal(step.status, "suggested", `step ${String(step.id)} starts suggested without an approval or a ledger row`);
  }
});

test("an approval without a ledger row reads approved, and a ledger row with an approval reads applied with its gain", async () => {
  const projectId = "agent-steps-approved-project";
  const projectDir = registeredProject(projectId, "factory-agent-steps-approved-");
  const ledger = path.join(projectDir, ".factory", "opencode-steps.json");
  const approvals = path.join(projectDir, ".factory", "opencode-approvals.json");
  const { recordAuditStep } = await loadLedger();
  await recordAuditStep({ ledger, workflow: "olko-review", step: "m3-mcp", audit: auditOf(9000) });

  const before = await call("GET", `/api/agent-steps?projectId=${projectId}&workflow=olko-review&tool=opencode`);
  assert.equal(before.status, 200, JSON.stringify(before.body));
  assert.equal(stepNamed(stepsOf(before.body), "m3-mcp").status, "suggested", "a ledger row without an approval stays suggested");

  const applied = await call("POST", "/api/agent-steps/approve", { headers: agentStepsHeaders, body: { projectId, workflow: "olko-review", step: "m3-mcp" } });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  const appliedRow = stepNamed(stepsOf(applied.body), "m3-mcp");
  assert.equal(appliedRow.status, "applied", "the ledger row and the approval together read applied");
  assert.equal(appliedRow.verdict, "first", "the applied row carries its ledger verdict");
  assert.equal(appliedRow.deltaTokens, 0, "the applied row carries its ledger delta");
  assert.equal(typeof appliedRow.test, "string", "the applied row carries its covering test");
  assert.ok(fs.existsSync(approvals), "the approval is written to <project>/.factory/opencode-approvals.json");
  assert.deepEqual(approvalSteps(approvals), ["m3-mcp"], "the approval file holds the approved step");

  const approved = await call("POST", "/api/agent-steps/approve", { headers: agentStepsHeaders, body: { projectId, workflow: "olko-review", step: "m2-skills" } });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  const approvedRows = stepsOf(approved.body);
  assert.equal(stepNamed(approvedRows, "m2-skills").status, "approved", "an approval without a ledger row reads approved");
  assert.deepEqual(approvalSteps(approvals).sort(), ["m2-skills", "m3-mcp"], "each Apply selected request appends one approval, not one batch");
});

test("a step of another tool reads not-applicable even when its approval and ledger row exist", async () => {
  const projectId = "agent-steps-tool-project";
  const projectDir = registeredProject(projectId, "factory-agent-steps-tool-");
  const ledger = path.join(projectDir, ".factory", "opencode-steps.json");
  const { recordAuditStep } = await loadLedger();
  await recordAuditStep({ ledger, workflow: "olko-review", step: "m2-skills", audit: auditOf(8000) });
  const approved = await call("POST", "/api/agent-steps/approve", { headers: agentStepsHeaders, body: { projectId, workflow: "olko-review", step: "m2-skills" } });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));

  const asOpenCode = await call("GET", `/api/agent-steps?projectId=${projectId}&workflow=olko-review&tool=opencode`);
  assert.equal(asOpenCode.status, 200, JSON.stringify(asOpenCode.body));
  assert.equal(stepNamed(stepsOf(asOpenCode.body), "m2-skills").status, "applied", "the step is applied for its own tool");

  const asCodex = await call("GET", `/api/agent-steps?projectId=${projectId}&workflow=olko-review&tool=codex`);
  assert.equal(asCodex.status, 200, JSON.stringify(asCodex.body));
  const codexRows = stepsOf(asCodex.body);
  const notApplicable = codexRows.filter((step) => step.tool === "opencode");
  assert.ok(notApplicable.length > 0, "the OpenCode steps are listed for the Codex tool");
  for (const step of notApplicable) {
    assert.equal(step.status, "not-applicable", `OpenCode step ${String(step.id)} reads not-applicable for tool=codex`);
  }
  assert.equal(stepNamed(codexRows, "m2-skills").status, "not-applicable", "the approved and measured OpenCode row is not-applicable for Codex");
});

test("the approve route needs the agent-steps action header and an allowed Origin", async () => {
  const projectId = "agent-steps-guard-project";
  const projectDir = registeredProject(projectId, "factory-agent-steps-guard-");
  const body = { projectId, workflow: "olko-review", step: "m2-skills" };

  for (const headers of [
    {},
    { origin: ALLOWED_ORIGIN },
    { "x-factory-action": "agent-steps", origin: "http://example.com" },
    { "x-factory-action": "analysis-start", origin: ALLOWED_ORIGIN },
  ] as Array<Record<string, string>>) {
    const response = await call("POST", "/api/agent-steps/approve", { headers, body });
    assert.equal(response.status, 403, `${JSON.stringify(headers)} is a 403, got ${response.status}`);
  }
  assert.equal(fs.existsSync(path.join(projectDir, ".factory", "opencode-approvals.json")), false, "a refused approval writes no file");
});

function within<T>(promise: Promise<T>, what: string, ms = 3000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms waiting for ${what}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

test("the consent route reports the fingerprint, the recorded flag and the project commands", async () => {
  const projectId = "analysis-consent-project";
  analysisProject(projectId);
  const fake = fakeAnalysisRunner();
  const apiCall = analysisCall(fake.runner);

  const consent = await consentOf(apiCall, projectId);

  assert.equal(consent.fingerprint, "fp:absent", "the current fingerprint comes from the runner before the image is pulled");
  assert.equal(consent.recorded, false, "nothing is recorded for a fresh fingerprint");
  assert.equal(consent.commands.image, PINNED_IMAGE, "the consent dialog names the pinned image every stage runs");
  assert.match(String(consent.commands.mcpServer), /server\.js/, "the consent dialog names the MCP server command");
  assert.equal(consent.commands.plugin, "opencode-agent-memory@0.2.0", "the consent dialog names the plugin package");
});

test("an analysis start needs the analysis-start action header and an allowed Origin", async () => {
  const projectId = "analysis-guard-project";
  analysisProject(projectId);
  const fake = fakeAnalysisRunner();
  const apiCall = analysisCall(fake.runner);
  const body = { projectId, workflow: ANALYSIS_WORKFLOW, tool: "opencode", consentFingerprint: "fp:absent" };

  for (const headers of [
    {},
    { origin: ALLOWED_ORIGIN },
    { "x-factory-action": "analysis-start", origin: "http://example.com" },
    { "x-factory-action": "agent-steps", origin: ALLOWED_ORIGIN },
  ] as Array<Record<string, string>>) {
    const response = await apiCall("POST", "/api/analysis/start", { headers, body });
    assert.equal(response.status, 403, `${JSON.stringify(headers)} is a 403, got ${response.status}`);
  }
  assert.equal(fake.calls.ensureImage?.length ?? 0, 0, "a refused start never reaches the runner");
});

test("a start with a missing or mismatched consent fingerprint is a 409 naming the current fingerprint", async () => {
  const projectId = "analysis-consent-mismatch-project";
  analysisProject(projectId);
  const fake = fakeAnalysisRunner();
  const apiCall = analysisCall(fake.runner);
  const current = await consentOf(apiCall, projectId);
  const base = { projectId, workflow: ANALYSIS_WORKFLOW, tool: "opencode" };

  const mismatched = await apiCall("POST", "/api/analysis/start", { headers: analysisStartHeaders, body: { ...base, consentFingerprint: "fp:stale" } });
  assert.equal(mismatched.status, 409, JSON.stringify(mismatched.body));
  assert.match(String((mismatched.body as { error: string }).error), new RegExp(current.fingerprint.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "the refusal names the current fingerprint");

  const missing = await apiCall("POST", "/api/analysis/start", { headers: analysisStartHeaders, body: base });
  assert.equal(missing.status, 409, JSON.stringify(missing.body));
  assert.match(String((missing.body as { error: string }).error), new RegExp(current.fingerprint.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "a missing fingerprint also names the current one");
  assert.equal(fake.calls.ensureImage?.length ?? 0, 0, "a refused start pulls no image");
});

test("a start with the matching fingerprint pulls the image, records consent and returns the live stages", async () => {
  const projectId = "analysis-start-project";
  const projectDir = analysisProject(projectId);
  const fake = fakeAnalysisRunner({ hold: true });
  const apiCall = analysisCall(fake.runner);
  const before = await consentOf(apiCall, projectId);
  const body = { projectId, workflow: ANALYSIS_WORKFLOW, tool: "opencode", consentFingerprint: before.fingerprint };

  const started = await within(apiCall("POST", "/api/analysis/start", { headers: analysisStartHeaders, body }), "the start route to return the run id");
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const runId = startedId(started.body);
  assert.equal(fake.calls.ensureImage?.length, 1, "the pinned image is pulled when it is missing");

  const after = await consentOf(apiCall, projectId);
  assert.equal(after.fingerprint, "fp:sha256:resolved", "the fingerprint is recomputed after the pull");
  assert.equal(after.recorded, true, "the resolved fingerprint is recorded as consented");
  assert.ok(fs.existsSync(path.join(projectDir, ".factory", "analysis-consent.json")), "the consent file lives under <project>/.factory");

  const live = await apiCall("GET", `/api/analysis/run?id=${encodeURIComponent(runId)}`, { headers: viewerHeaders });
  assert.equal(live.status, 200, JSON.stringify(live.body));
  assert.ok(stageNames(live.body).includes("baseline"), "the live run lists its baseline stage");

  const stopped = await within(apiCall("POST", "/api/analysis/stop", { headers: analysisStopHeaders, body: { runId } }), "the stop route to answer");
  assert.equal(stopped.status, 200, JSON.stringify(stopped.body));

  const row = await until(() => {
    const current = runRow(projectDir, runId);
    return current?.status === "stopped" ? current : undefined;
  }, `run ${runId} to read stopped in the history`);
  assert.ok(row.finishedAt !== null && row.finishedAt !== undefined, "a stopped run carries finishedAt");
});

test("a start without Docker is a 503 naming Docker", async () => {
  const projectId = "analysis-no-docker-project";
  analysisProject(projectId);
  const fake = fakeAnalysisRunner({ available: false });
  const apiCall = analysisCall(fake.runner);
  const current = await consentOf(apiCall, projectId);

  const response = await within(
    apiCall("POST", "/api/analysis/start", { headers: analysisStartHeaders, body: { projectId, workflow: ANALYSIS_WORKFLOW, tool: "opencode", consentFingerprint: current.fingerprint } }),
    "the start route to refuse without Docker",
  );

  assert.equal(response.status, 503, JSON.stringify(response.body));
  assert.match(String((response.body as { error: string }).error), /docker/i, "the refusal names Docker");
});

test("a second start while the workflow is live is a 409 naming the run id", async () => {
  const projectId = "analysis-already-running-project";
  analysisProject(projectId);
  const fake = fakeAnalysisRunner({ hold: true });
  const apiCall = analysisCall(fake.runner);
  const current = await consentOf(apiCall, projectId);
  const body = { projectId, workflow: ANALYSIS_WORKFLOW, tool: "opencode", consentFingerprint: current.fingerprint };

  const first = await within(apiCall("POST", "/api/analysis/start", { headers: analysisStartHeaders, body }), "the first start to return the run id");
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const runId = startedId(first.body);
  const recorded = await consentOf(apiCall, projectId);

  const second = await within(apiCall("POST", "/api/analysis/start", { headers: analysisStartHeaders, body: { ...body, consentFingerprint: recorded.fingerprint } }), "the second start to refuse");

  assert.equal(second.status, 409, JSON.stringify(second.body));
  assert.match(String((second.body as { error: string }).error), new RegExp(runId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "the refusal names the live run id");
});

test("stopping an unknown run is a 404", async () => {
  const projectId = "analysis-unknown-stop-project";
  analysisProject(projectId);
  const fake = fakeAnalysisRunner();
  const apiCall = analysisCall(fake.runner);

  const response = await apiCall("POST", "/api/analysis/stop", { headers: analysisStopHeaders, body: { runId: "analysis-no-such-run" } });

  assert.equal(response.status, 404, JSON.stringify(response.body));
});

test("the first use runs the runner's recovery, removes the leftovers and marks the running row stopped", async () => {
  const projectId = "analysis-recovery-project";
  const projectDir = analysisProject(projectId);
  const runId = "analysis-leftover-run";
  const leftover = `factory-analysis-${projectId}-leftover-baseline`;
  seedRun(projectDir, { id: runId, projectId, workflow: ANALYSIS_WORKFLOW, status: "running", fingerprint: "fp:leftover", stages: [{ stage: "baseline", status: "running" }] });
  const fake = fakeAnalysisRunner({ leftovers: [leftover] });
  const apiCall = analysisCall(fake.runner);

  const row = await until(async () => {
    const response = await apiCall("GET", `/api/analysis/history?projectId=${projectId}&workflow=${ANALYSIS_WORKFLOW}`, { headers: viewerHeaders });
    const recorded = historyRows(response.body).find((candidate) => candidate.id === runId);
    return recorded?.status === "stopped" ? recorded : undefined;
  }, `the leftover running row ${runId} to read stopped`);
  assert.ok(row.finishedAt !== null && row.finishedAt !== undefined, "the recovered run carries finishedAt");
  assert.match(String(stageNote(projectDir, runId, "baseline") ?? ""), /viewer restarted/i, "the recovered stage records the viewer restart note");

  const recovery = (fake.calls.recover ?? []).map((args) => (args as unknown[])[0] as { projectId?: unknown; live?: unknown } | undefined).find((args) => args?.projectId === projectId);
  assert.ok(recovery, "the runner's recovery runs for this project");
  assert.ok(Array.isArray(recovery.live), "the recovery receives the live run ids");
});

test("the history route returns the stored runs and lastRun with stale, changedFiles and the best delta", async () => {
  const projectId = "analysis-history-project";
  const projectDir = analysisProject(projectId);
  const runId = "analysis-history-run";
  seedRun(projectDir, {
    id: runId,
    projectId,
    workflow: ANALYSIS_WORKFLOW,
    status: "completed",
    fingerprint: "fp:old",
    stages: [
      {
        stage: "baseline",
        status: "completed",
        requests: 12,
        workflowStatus: "done",
        checksPassed: true,
        evidence: {
          workflowStatus: "done",
          requests: 12,
          checksPassed: true,
          changes: ["hello.txt"],
          pullRequests: [{ number: 1, title: "Add Hello World", url: "https://github.com/sandbox/project/pull/1" }],
        },
      },
      { stage: "m2-skills", status: "completed", deltaVsBaseline: -900 },
      { stage: "m3-mcp", status: "completed", deltaVsBaseline: -1500 },
      { stage: "m4-memory", status: "skipped", deltaVsBaseline: -4000 },
    ],
  });
  const fake = fakeAnalysisRunner();
  const apiCall = analysisCall(fake.runner);

  const response = await apiCall("GET", `/api/analysis/history?projectId=${projectId}&workflow=${ANALYSIS_WORKFLOW}`, { headers: viewerHeaders });

  assert.equal(response.status, 200, JSON.stringify(response.body));
  const stored = historyRows(response.body).find((candidate) => candidate.id === runId);
  assert.equal(stored?.status, "completed", "the stored run is listed");
  assert.equal(stored?.bestDeltaTokens, -1500, "the run carries the best measured delta of its completed non-baseline stages");
  const storedStages = stored?.stages as Array<Record<string, unknown>>;
  const storedBaseline = storedStages.find((stage) => stage.stage === "baseline");
  const storedSandbox = storedBaseline?.sandbox as Record<string, unknown> | undefined;
  assert.equal(storedSandbox?.workflowStatus, "done", "the stored stage carries its workflow status");
  assert.equal(storedSandbox?.requests, 12, "the stored stage carries its measured requests");
  assert.equal(storedSandbox?.checksPassed, true, "the stored stage carries whether its checks passed");
  assert.deepEqual(storedSandbox?.evidence, {
    workflowStatus: "done",
    requests: 12,
    checksPassed: true,
    changes: ["hello.txt"],
    pullRequests: [{ number: 1, title: "Add Hello World", url: "https://github.com/sandbox/project/pull/1" }],
  });
  const lastRun = lastRunOf(response.body);
  assert.equal(lastRun.stale, true, "a run from an older fingerprint reads stale");
  assert.ok(Array.isArray(lastRun.changedFiles), "lastRun lists the changed files");
  assert.equal(lastRun.bestDeltaTokens, -1500, "lastRun carries the same best measured delta");
});
