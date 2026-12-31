import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mirrorFiles } from "./capture.ts";
import { errorMessage } from "./errors.ts";
import { parseStageEvidence } from "./analysis-history-types.ts";
import type { RunRow, StageRow } from "./analysis-history-types.ts";

const RUNS_SCHEMA =
  "CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, projectId TEXT, workflow TEXT, tool TEXT, agent TEXT, status TEXT, startedAt TEXT, finishedAt TEXT, baselineTokens INTEGER, fingerprint TEXT, error TEXT)";
const STAGES_SCHEMA =
  "CREATE TABLE IF NOT EXISTS stages (runId TEXT, stage TEXT, status TEXT, capturedTokens INTEGER, systemChars INTEGER, toolCount INTEGER, requestBytes INTEGER, deltaVsBaseline INTEGER, note TEXT, finishedAt TEXT, requests INTEGER, workflowStatus TEXT, checksPassed INTEGER, evidence TEXT)";
const FILES_SCHEMA = "CREATE TABLE IF NOT EXISTS runFiles (runId TEXT, path TEXT, hash TEXT)";

const STAGE_COLUMN_MIGRATIONS = [
  { column: "finishedAt", sql: "ALTER TABLE stages ADD COLUMN finishedAt TEXT" },
  { column: "requestBytes", sql: "ALTER TABLE stages ADD COLUMN requestBytes INTEGER" },
  { column: "requests", sql: "ALTER TABLE stages ADD COLUMN requests INTEGER" },
  { column: "workflowStatus", sql: "ALTER TABLE stages ADD COLUMN workflowStatus TEXT" },
  { column: "checksPassed", sql: "ALTER TABLE stages ADD COLUMN checksPassed INTEGER" },
  { column: "evidence", sql: "ALTER TABLE stages ADD COLUMN evidence TEXT" },
] as const;

const RUN_STATUSES = new Set(["running", "completed", "failed", "stopped"]);
const STAGE_STATUSES = new Set(["running", "completed", "failed", "skipped", "unapproved", "stopped"]);
const STAGE_COLUMNS = [
  "status",
  "capturedTokens",
  "systemChars",
  "toolCount",
  "requestBytes",
  "deltaVsBaseline",
  "note",
  "finishedAt",
  "requests",
  "workflowStatus",
  "checksPassed",
  "evidence",
] as const;
const RUN_COLUMNS = ["status", "finishedAt", "baselineTokens", "fingerprint", "error"] as const;

type Row = Record<string, unknown>;

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const nullableText = (value: unknown): string | null => (typeof value === "string" ? value : null);
const nullableNumber = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : typeof value === "bigint" ? Number(value) : null);
const booleanColumnValue = (value: unknown): number | null => {
  if (value === undefined || value === null) return null;
  return value ? 1 : 0;
};
const evidenceColumnValue = (value: unknown): string | null => (value === undefined || value === null ? null : JSON.stringify(value));

const statusOf = (value: unknown, known: ReadonlySet<string>): string => (typeof value === "string" && known.has(value) ? value : "unknown");

export const historyFile = (projectDir: string): string => path.join(path.resolve(projectDir), ".factory", "analysis.db");

const hashFile = (file: string): string => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

export const mirrorHashes = (projectDir: string): { path: string; hash: string }[] => mirrorFiles(projectDir).map(({ path: relative, file }) => ({ path: relative, hash: hashFile(file) }));

const ensureStageColumns = (db: DatabaseSync): void => {
  const existing = new Set(
    db
      .prepare("PRAGMA table_info(stages)")
      .all()
      .map((row) => text((row as Row).name)),
  );
  for (const migration of STAGE_COLUMN_MIGRATIONS) {
    if (!existing.has(migration.column)) db.exec(migration.sql);
  }
};

const withDatabase = <T>(projectDir: string, read: (db: DatabaseSync) => T): T => {
  const file = historyFile(projectDir);
  let db: DatabaseSync | undefined;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    db = new DatabaseSync(file);
    db.exec(`${RUNS_SCHEMA}; ${STAGES_SCHEMA}; ${FILES_SCHEMA};`);
    ensureStageColumns(db);
    return read(db);
  } catch (error) {
    throw new Error(`${file} cannot be used as the analysis history: ${errorMessage(error)}`);
  } finally {
    db?.close();
  }
};

const runRowOf = (row: Row): RunRow => ({
  id: text(row.id),
  projectId: text(row.projectId),
  workflow: text(row.workflow),
  tool: text(row.tool),
  agent: text(row.agent),
  status: statusOf(row.status, RUN_STATUSES),
  startedAt: text(row.startedAt),
  finishedAt: nullableText(row.finishedAt),
  baselineTokens: nullableNumber(row.baselineTokens),
  fingerprint: nullableText(row.fingerprint),
  error: nullableText(row.error),
});

const stageRowOf = (row: Row): StageRow => ({
  runId: text(row.runId),
  stage: text(row.stage),
  status: statusOf(row.status, STAGE_STATUSES),
  capturedTokens: nullableNumber(row.capturedTokens),
  systemChars: nullableNumber(row.systemChars),
  toolCount: nullableNumber(row.toolCount),
  requestBytes: nullableNumber(row.requestBytes),
  deltaVsBaseline: nullableNumber(row.deltaVsBaseline),
  note: nullableText(row.note),
  finishedAt: nullableText(row.finishedAt),
  requests: nullableNumber(row.requests),
  workflowStatus: nullableText(row.workflowStatus),
  checksPassed: nullableNumber(row.checksPassed) === null ? null : nullableNumber(row.checksPassed) === 1,
  evidence: parseStageEvidence(row.evidence),
});

export const history = (projectDir: string): { runs: RunRow[]; stages: StageRow[] } =>
  withDatabase(projectDir, (db) => ({
    runs: db
      .prepare("SELECT * FROM runs ORDER BY startedAt DESC, rowid DESC")
      .all()
      .map((row) => runRowOf(row as Row)),
    stages: db
      .prepare("SELECT * FROM stages ORDER BY rowid ASC")
      .all()
      .map((row) => stageRowOf(row as Row)),
  }));

const snapshotFiles = (db: DatabaseSync, hashes: readonly { path: string; hash: string }[], runId: string): void => {
  db.prepare("DELETE FROM runFiles WHERE runId = ?").run(runId);
  const insert = db.prepare("INSERT INTO runFiles (runId, path, hash) VALUES (?, ?, ?)");
  for (const entry of hashes) insert.run(runId, entry.path, entry.hash);
};

export const recordRun = (projectDir: string, row: Partial<RunRow>): void => {
  const entry = {
    id: text(row.id),
    projectId: text(row.projectId),
    workflow: text(row.workflow),
    tool: text(row.tool),
    agent: text(row.agent),
    status: row.status === undefined ? "running" : nullableText(row.status),
    startedAt: text(row.startedAt) || new Date().toISOString(),
    finishedAt: nullableText(row.finishedAt),
    baselineTokens: row.baselineTokens ?? null,
    fingerprint: nullableText(row.fingerprint),
    error: nullableText(row.error),
  };
  withDatabase(projectDir, (db) => {
    db.prepare("INSERT OR REPLACE INTO runs (id, projectId, workflow, tool, agent, status, startedAt, finishedAt, baselineTokens, fingerprint, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      entry.id,
      entry.projectId,
      entry.workflow,
      entry.tool,
      entry.agent,
      entry.status,
      entry.startedAt,
      entry.finishedAt,
      entry.baselineTokens,
      entry.fingerprint,
      entry.error,
    );
    snapshotFiles(db, mirrorHashes(projectDir), entry.id);
  });
};

export const appendStage = (projectDir: string, row: Partial<StageRow>): void => {
  withDatabase(projectDir, (db) => {
    db.prepare(
      "INSERT INTO stages (runId, stage, status, capturedTokens, systemChars, toolCount, requestBytes, deltaVsBaseline, note, finishedAt, requests, workflowStatus, checksPassed, evidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      text(row.runId),
      text(row.stage),
      nullableText(row.status),
      row.capturedTokens ?? null,
      row.systemChars ?? null,
      row.toolCount ?? null,
      row.requestBytes ?? null,
      row.deltaVsBaseline ?? null,
      nullableText(row.note),
      nullableText(row.finishedAt),
      row.requests ?? null,
      nullableText(row.workflowStatus),
      booleanColumnValue(row.checksPassed),
      evidenceColumnValue(row.evidence),
    );
  });
};

const stageColumnValue = (column: (typeof STAGE_COLUMNS)[number], value: unknown): string | number | null => {
  if (column === "checksPassed") return booleanColumnValue(value);
  if (column === "evidence") return evidenceColumnValue(value);
  return value as string | number | null;
};

export const updateStage = (projectDir: string, runId: string, stage: string, patch: Partial<StageRow>): void => {
  const set: string[] = [];
  const values: (string | number | null)[] = [];
  for (const column of STAGE_COLUMNS) {
    if (patch[column] === undefined) continue;
    set.push(`${column} = ?`);
    values.push(stageColumnValue(column, patch[column]));
  }
  if (set.length === 0) return;
  withDatabase(projectDir, (db) => {
    db.prepare(`UPDATE stages SET ${set.join(", ")} WHERE runId = ? AND stage = ?`).run(...values, runId, stage);
  });
};

export const finishRun = (projectDir: string, runId: string, patch: { status: string; finishedAt?: string; baselineTokens?: number; fingerprint?: string; error?: string }): void => {
  const set: string[] = [];
  const values: (string | number | null)[] = [];
  for (const column of RUN_COLUMNS) {
    if (patch[column] === undefined) continue;
    set.push(`${column} = ?`);
    values.push(patch[column] as string | number);
  }
  withDatabase(projectDir, (db) => {
    db.prepare(`UPDATE runs SET ${set.join(", ")} WHERE id = ?`).run(...values, runId);
  });
};

export const storedRunFiles = (projectDir: string, runId: string): { path: string; hash: string }[] =>
  withDatabase(projectDir, (db) =>
    db
      .prepare("SELECT path, hash FROM runFiles WHERE runId = ?")
      .all(runId)
      .map((row) => ({ path: text((row as Row).path), hash: text((row as Row).hash) })),
  );
