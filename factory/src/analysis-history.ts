import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mirrorFiles, openCodeVersion } from "./capture.ts";
import { errorMessage } from "./errors.ts";

/** The image every analysis stage runs: the digest of `node:24-bookworm-slim` the runner was approved with. */
export const ANALYSIS_IMAGE = "node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202";

/** One analysis run of one workflow: the baseline request it measured and what became of it. */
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

/** The sandbox evidence one measured stage records beside its request metrics. */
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

/** One measured stage of a run: the baseline or one applied prefix step, with its captured request. */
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

/** The newest run of a workflow, whether the project moved since and which files did. */
export interface LastRun {
  run: RunRow;
  stale: boolean;
  changedFiles: string[];
}

const RUNS_SCHEMA = "CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, projectId TEXT, workflow TEXT, tool TEXT, agent TEXT, status TEXT, startedAt TEXT, finishedAt TEXT, baselineTokens INTEGER, fingerprint TEXT, error TEXT)";
const STAGES_SCHEMA = "CREATE TABLE IF NOT EXISTS stages (runId TEXT, stage TEXT, status TEXT, capturedTokens INTEGER, systemChars INTEGER, toolCount INTEGER, requestBytes INTEGER, deltaVsBaseline INTEGER, note TEXT, requests INTEGER, workflowStatus TEXT, checksPassed INTEGER, evidence TEXT)";
const FILES_SCHEMA = "CREATE TABLE IF NOT EXISTS runFiles (runId TEXT, path TEXT, hash TEXT)";

const RUN_STATUSES = new Set(["running", "completed", "failed", "stopped"]);
const STAGE_STATUSES = new Set(["running", "completed", "failed", "skipped", "unapproved", "stopped"]);

type Row = Record<string, unknown>;

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const nullableText = (value: unknown): string | null => (typeof value === "string" ? value : null);
const nullableNumber = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : typeof value === "bigint" ? Number(value) : null);

function statusOf(value: unknown, known: ReadonlySet<string>): string {
  return typeof value === "string" && known.has(value) ? value : "unknown";
}

/** The SQLite file of one project's analysis history. */
export function historyFile(projectDir: string): string {
  return path.join(path.resolve(projectDir), ".factory", "analysis.db");
}

function ensureStageFinishedAt(db: DatabaseSync): void {
  try {
    db.exec("ALTER TABLE stages ADD COLUMN finishedAt TEXT");
  } catch {
    return;
  }
}

function ensureStageRequestBytes(db: DatabaseSync): void {
  try {
    db.exec("ALTER TABLE stages ADD COLUMN requestBytes INTEGER");
  } catch {
    return;
  }
}

function ensureStageEvidenceColumns(db: DatabaseSync): void {
  for (const sql of [
    "ALTER TABLE stages ADD COLUMN requests INTEGER",
    "ALTER TABLE stages ADD COLUMN workflowStatus TEXT",
    "ALTER TABLE stages ADD COLUMN checksPassed INTEGER",
    "ALTER TABLE stages ADD COLUMN evidence TEXT",
  ]) {
    try {
      db.exec(sql);
    } catch {
      // The column already exists on a database created after this schema.
    }
  }
}

/** Opens the history of one project, creating the empty tables on first use and naming the file when it cannot open it. */
function withDatabase<T>(projectDir: string, read: (db: DatabaseSync) => T): T {
  const file = historyFile(projectDir);
  let db: DatabaseSync | undefined;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    db = new DatabaseSync(file);
    db.exec(`${RUNS_SCHEMA}; ${STAGES_SCHEMA}; ${FILES_SCHEMA};`);
    ensureStageFinishedAt(db);
    ensureStageRequestBytes(db);
    ensureStageEvidenceColumns(db);
    return read(db);
  } catch (error) {
    throw new Error(`${file} cannot be used as the analysis history: ${errorMessage(error)}`);
  } finally {
    db?.close();
  }
}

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

function evidenceOf(value: unknown): StageEvidence | null {
  if (typeof value !== "string" || value.length === 0) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as StageEvidence : null;
  } catch {
    return null;
  }
}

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
  evidence: evidenceOf(row.evidence),
});

/** The stored runs, newest first, and every stage in the order the run recorded it. */
export function history(projectDir: string): { runs: RunRow[]; stages: StageRow[] } {
  return withDatabase(projectDir, (db) => ({
    runs: db.prepare("SELECT * FROM runs ORDER BY startedAt DESC, rowid DESC").all().map((row) => runRowOf(row as Row)),
    stages: db.prepare("SELECT * FROM stages ORDER BY rowid ASC").all().map((row) => stageRowOf(row as Row)),
  }));
}

function hashFile(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

/** The project-relative path and content hash of every mirrored input file, sorted by path. */
function mirrorHashes(projectDir: string): { path: string; hash: string }[] {
  return mirrorFiles(projectDir).map(({ path: relative, file }) => ({ path: relative, hash: hashFile(file) }));
}

function snapshotFiles(db: DatabaseSync, projectDir: string, runId: string): void {
  db.prepare("DELETE FROM runFiles WHERE runId = ?").run(runId);
  const insert = db.prepare("INSERT INTO runFiles (runId, path, hash) VALUES (?, ?, ?)");
  for (const entry of mirrorHashes(projectDir)) insert.run(runId, entry.path, entry.hash);
}

function storedHashes(db: DatabaseSync, runId: string): { path: string; hash: string }[] {
  return db.prepare("SELECT path, hash FROM runFiles WHERE runId = ?").all(runId).map((row) => ({ path: text((row as Row).path), hash: text((row as Row).hash) }));
}

function changedFiles(before: readonly { path: string; hash: string }[], after: readonly { path: string; hash: string }[]): string[] {
  const previous = new Map(before.map((entry) => [entry.path, entry.hash]));
  const current = new Map(after.map((entry) => [entry.path, entry.hash]));
  return [...new Set([...previous.keys(), ...current.keys()])]
    .filter((file) => previous.get(file) !== current.get(file))
    .sort()
    .slice(0, 10);
}

/** Stores or replaces one run and snapshots the mirrored inputs it was measured against, for `lastRun`'s `changedFiles`. */
export function recordRun(projectDir: string, row: Partial<RunRow>): void {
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
    snapshotFiles(db, projectDir, entry.id);
  });
}

/** Adds one stage row; the caller updates it as the stage runs. */
export function appendStage(projectDir: string, row: Partial<StageRow>): void {
  withDatabase(projectDir, (db) => {
    db.prepare("INSERT INTO stages (runId, stage, status, capturedTokens, systemChars, toolCount, requestBytes, deltaVsBaseline, note, finishedAt, requests, workflowStatus, checksPassed, evidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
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
      row.checksPassed === undefined || row.checksPassed === null ? null : row.checksPassed ? 1 : 0,
      row.evidence === undefined || row.evidence === null ? null : JSON.stringify(row.evidence),
    );
  });
}

const STAGE_COLUMNS = ["status", "capturedTokens", "systemChars", "toolCount", "requestBytes", "deltaVsBaseline", "note", "finishedAt", "requests", "workflowStatus", "checksPassed", "evidence"] as const;

function stageColumnValue(column: (typeof STAGE_COLUMNS)[number], value: unknown): string | number | null {
  if (column === "checksPassed") return value === undefined || value === null ? null : value ? 1 : 0;
  if (column === "evidence") return value === undefined || value === null ? null : JSON.stringify(value);
  return value as string | number | null;
}

/** Updates the fields the patch carries on one stage of one run. */
export function updateStage(projectDir: string, runId: string, stage: string, patch: Partial<StageRow>): void {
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
}

const RUN_COLUMNS = ["status", "finishedAt", "baselineTokens", "fingerprint", "error"] as const;

/** Marks the run finished, with the total it measured, the fingerprint it ran against and the failure it met. */
export function finishRun(
  projectDir: string,
  runId: string,
  patch: { status: string; finishedAt?: string; baselineTokens?: number; fingerprint?: string; error?: string },
): void {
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
}

/** Whether the Docker CLI answers, so an absent image and an absent daemon stay apart in the fingerprint. */
function dockerAnswers(): boolean {
  try {
    execFileSync("docker", ["info"], { stdio: "ignore", timeout: 20_000 });
    return true;
  } catch {
    return false;
  }
}

/** The resolved id of the pinned image, `image: absent` when it is not pulled yet, or `docker: absent`. */
export function dockerImageComponent(image = ANALYSIS_IMAGE): string {
  try {
    const id = execFileSync("docker", ["image", "inspect", "--format", "{{.Id}}", image], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30_000 }).trim();
    return id ? `sha256:${id.replace(/^sha256:/, "")}` : "image: absent";
  } catch {
    return dockerAnswers() ? "image: absent" : "docker: absent";
  }
}

/**
 * One sha256 over the sorted mirrored inputs, the OpenCode version and the Docker image component. The probe injects
 * the image component, so a test covers a repointed image, a not-pulled image and an absent Docker daemon.
 */
export async function environmentFingerprint(projectDir: string, probe?: () => string | Promise<string>): Promise<string> {
  const inputs = mirrorHashes(projectDir);
  const version = openCodeVersion();
  const image = probe ? await probe() : dockerImageComponent();
  return crypto.createHash("sha256").update(JSON.stringify({ inputs, version, image })).digest("hex");
}

/** The newest run of one workflow of one project, whether the project moved since and up to ten changed files. */
export async function lastRun(input: { projectDir: string; projectId: string; workflow: string; currentFingerprint?: string }): Promise<LastRun | undefined> {
  const run = history(input.projectDir).runs.find((candidate) => candidate.projectId === input.projectId && candidate.workflow === input.workflow);
  if (!run) return undefined;
  const current = input.currentFingerprint ?? (await environmentFingerprint(input.projectDir));
  const before = withDatabase(input.projectDir, (db) => storedHashes(db, run.id));
  return { run, stale: run.fingerprint !== current, changedFiles: changedFiles(before, mirrorHashes(input.projectDir)) };
}
