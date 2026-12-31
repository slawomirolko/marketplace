import "./helpers/isolated-home.ts";
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tempDir } from "./helpers/temp.ts";

const RUNS_SCHEMA =
  "CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, projectId TEXT, workflow TEXT, tool TEXT, agent TEXT, status TEXT, startedAt TEXT, finishedAt TEXT, baselineTokens INTEGER, fingerprint TEXT, error TEXT)";
const LEGACY_STAGES_SCHEMA =
  "CREATE TABLE IF NOT EXISTS stages (runId TEXT, stage TEXT, status TEXT, capturedTokens INTEGER, systemChars INTEGER, toolCount INTEGER, requestBytes INTEGER, deltaVsBaseline INTEGER, note TEXT)";
const FILES_SCHEMA = "CREATE TABLE IF NOT EXISTS runFiles (runId TEXT, path TEXT, hash TEXT)";

const createLegacyDatabase = (): string => {
  const project = tempDir("analysis-history-legacy-");
  fs.mkdirSync(path.join(project, ".factory"), { recursive: true });
  const db = new DatabaseSync(path.join(project, ".factory", "analysis.db"));
  db.exec(`${RUNS_SCHEMA}; ${LEGACY_STAGES_SCHEMA}; ${FILES_SCHEMA};`);
  db.prepare("INSERT INTO runs (id, projectId, workflow, tool, agent, status, startedAt, finishedAt, baselineTokens, fingerprint, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
    "legacy-run",
    "legacy-project",
    "olko-review",
    "opencode",
    "olko-review-orchestrator",
    "completed",
    "2026-12-23T10:00:00.000Z",
    "2026-12-23T10:05:00.000Z",
    900,
    "fp:legacy",
    null,
  );
  db.prepare("INSERT INTO stages (runId, stage, status, capturedTokens, systemChars, toolCount, requestBytes, deltaVsBaseline, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
    "legacy-run",
    "baseline",
    "completed",
    900,
    3600,
    10,
    5000,
    0,
    "legacy stage",
  );
  db.close();
  return project;
};

test("migrates a legacy stages table and keeps existing rows", async () => {
  const historyModule = await import("../src/analysis-history.ts");
  const project = createLegacyDatabase();

  const migrated = historyModule.history(project);
  assert.equal(migrated.runs.length, 1);
  assert.equal(migrated.stages.length, 1);
  assert.equal(migrated.stages[0]?.status, "completed");
  assert.equal(migrated.stages[0]?.capturedTokens, 900);
  assert.equal(migrated.stages[0]?.note, "legacy stage");
  assert.equal(migrated.stages[0]?.finishedAt, null);
  assert.equal(migrated.stages[0]?.requests, null);
  assert.equal(migrated.stages[0]?.workflowStatus, null);
  assert.equal(migrated.stages[0]?.checksPassed, null);
  assert.equal(migrated.stages[0]?.evidence, null);

  const db = new DatabaseSync(path.join(project, ".factory", "analysis.db"));
  const columns = db
    .prepare("PRAGMA table_info(stages)")
    .all()
    .map((row) => String((row as { name: unknown }).name));
  db.close();
  for (const column of ["finishedAt", "requestBytes", "requests", "workflowStatus", "checksPassed", "evidence"]) {
    assert.ok(columns.includes(column), `migration adds the ${column} column`);
  }
});

test("stores new stage evidence fields through appendStage and updateStage", async () => {
  const historyModule = await import("../src/analysis-history.ts");
  const project = tempDir("analysis-history-evidence-");
  historyModule.recordRun(project, { id: "new-run", projectId: "project", workflow: "olko-review", tool: "opencode", agent: "agent", status: "running", startedAt: "2026-12-23T10:00:00.000Z" });
  historyModule.appendStage(project, {
    runId: "new-run",
    stage: "baseline",
    status: "running",
    requests: 2,
    workflowStatus: "running",
    checksPassed: false,
    evidence: { workflowStatus: "running", requests: 2, checksPassed: false },
  });
  historyModule.updateStage(project, "new-run", "baseline", {
    status: "completed",
    requests: 4,
    workflowStatus: "done",
    checksPassed: false,
    evidence: { workflowStatus: "done", requests: 4, checksPassed: false, changes: ["hello.txt"] },
  });

  const row = historyModule.history(project).stages[0];
  assert.equal(row?.status, "completed");
  assert.equal(row?.requests, 4);
  assert.equal(row?.workflowStatus, "done");
  assert.equal(row?.checksPassed, false);
  assert.deepEqual(row?.evidence, { workflowStatus: "done", requests: 4, checksPassed: false, changes: ["hello.txt"] });
});

test("warns and returns null for invalid stored evidence", async () => {
  const historyModule = await import("../src/analysis-history.ts");
  const project = tempDir("analysis-history-bad-evidence-");
  historyModule.appendStage(project, { runId: "run", stage: "baseline", status: "completed" });

  const db = new DatabaseSync(path.join(project, ".factory", "analysis.db"));
  db.prepare("UPDATE stages SET evidence = ? WHERE runId = ?").run("{not-json", "run");
  db.close();

  const warn = mock.method(console, "warn", () => undefined);
  try {
    assert.equal(historyModule.history(project).stages[0]?.evidence, null);
    assert.equal(warn.mock.callCount(), 1);
    assert.match(String(warn.mock.calls[0]?.arguments[0]), /invalid stage evidence JSON/);

    const shapeDb = new DatabaseSync(path.join(project, ".factory", "analysis.db"));
    shapeDb.prepare("UPDATE stages SET evidence = ? WHERE runId = ?").run(JSON.stringify({ requests: "many" }), "run");
    shapeDb.close();

    assert.equal(historyModule.history(project).stages[0]?.evidence, null);
    assert.equal(warn.mock.callCount(), 2);
    assert.match(String(warn.mock.calls[1]?.arguments[0]), /invalid stage evidence shape/);
  } finally {
    warn.mock.restore();
  }
});
