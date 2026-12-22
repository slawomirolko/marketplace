import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isSessionId } from "./sessions.ts";
import type { SessionAdapter, SessionCandidate, SessionMeasurement } from "./sessions.ts";

/** The rollout's session row, its measurements, and why it has none. */
export interface CodexRead {
  candidate: SessionCandidate;
  measurements: SessionMeasurement[];
  reason: string | null;
}

interface CodexLine {
  timestamp: string | null;
  type: string;
  payload: Record<string, unknown>;
}

interface CodexRecord {
  requestId: string;
  at: string | null;
  usage: Record<string, unknown>;
  model: string | null;
}

const ROLLOUT_SOURCE = "codex rollout";
const NO_TOKENS_REASON = "The rollout holds no token usage record.";
const NO_META_REASON = "The rollout holds no session_meta line.";
const DEFAULT_MAX_SESSIONS = 25;
const DEFAULT_CACHE_MS = 30_000;
const HEAD_BYTES = 64 * 1024;
const TAIL_BYTES = 2 * 1024 * 1024;
const ROLLOUT_SCAN_LIMIT = 200;
const MAX_FOLDER_DEPTH = 7;

function parseLine(line: string): CodexLine | null {
  try {
    const value = JSON.parse(line) as unknown;
    if (!value || typeof value !== "object") return null;
    const record = value as Record<string, unknown>;
    const payload = record.payload && typeof record.payload === "object" ? (record.payload as Record<string, unknown>) : {};
    return {
      timestamp: typeof record.timestamp === "string" ? record.timestamp : null,
      type: typeof record.type === "string" ? record.type : "",
      payload,
    };
  } catch {
    return null;
  }
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function textOf(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function counterOf(usage: Record<string, unknown>, key: string): number | null {
  return numberOrNull(usage[key]);
}

function usageOf(payload: Record<string, unknown>): Record<string, unknown> {
  return payload.usage && typeof payload.usage === "object" ? (payload.usage as Record<string, unknown>) : {};
}

interface IndexFields {
  id: string | null;
  title: string | null;
  updatedAt: string | null;
}

function indexFieldsOf(indexRow: unknown): IndexFields {
  if (!indexRow || typeof indexRow !== "object") return { id: null, title: null, updatedAt: null };
  const row = indexRow as Record<string, unknown>;
  return { id: textOf(row.id), title: textOf(row.thread_name), updatedAt: textOf(row.updated_at) };
}

function measurementOf(record: CodexRecord, session: { sessionId: string; projectPath: string | null }): SessionMeasurement {
  return {
    tool: "codex",
    projectPath: session.projectPath,
    sessionId: session.sessionId,
    requestId: record.requestId,
    model: record.model,
    at: record.at,
    state: null,
    inputTokens: counterOf(record.usage, "input_tokens"),
    outputTokens: counterOf(record.usage, "output_tokens"),
    reasoningTokens: counterOf(record.usage, "reasoning_output_tokens"),
    cacheReadTokens: counterOf(record.usage, "cached_input_tokens"),
    cacheWriteTokens: counterOf(record.usage, "cache_write_input_tokens"),
    costUsd: null,
    contextSources: [],
    provenance: "measured",
    source: ROLLOUT_SOURCE,
  };
}

/**
 * Reads one Codex rollout: `session_meta` names the session and the project, `turn_context` names the model of the
 * records that follow it, and each `token_usage_record` is one request. Unknown and malformed lines are skipped.
 */
export function parseCodexSession(lines: string[], indexRow?: unknown): CodexRead {
  let sessionId = "";
  let projectPath: string | null = null;
  let model: string | null = null;
  let hasMeta = false;
  const records: CodexRecord[] = [];
  const seen = new Set<string>();

  for (const line of lines) {
    const parsed = parseLine(line);
    if (!parsed) continue;
    if (parsed.type === "session_meta") {
      hasMeta = true;
      const id = textOf(parsed.payload.session_id);
      if (id !== null) sessionId = id;
      projectPath = textOf(parsed.payload.cwd);
    } else if (parsed.type === "turn_context") {
      model = textOf(parsed.payload.model) ?? model;
    } else if (parsed.type === "token_usage_record") {
      const requestId = textOf(parsed.payload.response_id);
      if (requestId === null || seen.has(requestId)) continue;
      seen.add(requestId);
      records.push({ requestId, at: parsed.timestamp, usage: usageOf(parsed.payload), model });
    }
  }

  const measurements = records.map((record) => measurementOf(record, { sessionId, projectPath }));
  const index = indexFieldsOf(indexRow);
  const joined = index.id === null || sessionId === "" || index.id === sessionId;
  const reason = measurements.length > 0 ? null : hasMeta ? NO_TOKENS_REASON : NO_META_REASON;
  const candidate: SessionCandidate = {
    tool: "codex",
    sessionId,
    projectPath,
    title: joined ? index.title : null,
    model,
    state: null,
    updatedAt: joined ? index.updatedAt : null,
    reason,
  };
  return { candidate, measurements, reason };
}

function readHead(file: string, bytes: number): string {
  const descriptor = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(bytes);
    const read = fs.readSync(descriptor, buffer, 0, bytes, 0);
    return buffer.subarray(0, read).toString("utf8");
  } finally {
    fs.closeSync(descriptor);
  }
}

function readTail(file: string, bytes: number, size: number): string {
  const descriptor = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(bytes);
    const read = fs.readSync(descriptor, buffer, 0, bytes, Math.max(0, size - bytes));
    return buffer.subarray(0, read).toString("utf8");
  } finally {
    fs.closeSync(descriptor);
  }
}

/** The rollout lines, bounded: the head keeps the session and turn lines, the tail the newest token records. */
function readRolloutLines(file: string): string[] {
  const { size } = fs.statSync(file);
  if (size <= HEAD_BYTES + TAIL_BYTES) return fs.readFileSync(file, "utf8").split(/\r?\n/);
  return [...readHead(file, HEAD_BYTES).split(/\r?\n/), ...readTail(file, TAIL_BYTES, size).split(/\r?\n/)];
}

/** The rollout files under a Codex home, newest first, at most the scan limit. */
function rolloutFiles(codexHome: string): string[] {
  const root = path.join(codexHome, "sessions");
  const found: string[] = [];
  if (!fs.existsSync(root)) return found;
  const walk = (dir: string, depth: number): void => {
    if (depth > MAX_FOLDER_DEPTH || found.length >= ROLLOUT_SCAN_LIMIT) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found.length >= ROLLOUT_SCAN_LIMIT) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (entry.isFile() && /^rollout-.*\.jsonl$/.test(entry.name)) found.push(full);
    }
  };
  walk(root, 0);
  return found.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
}

function metaSessionId(file: string): string | null {
  for (const line of readHead(file, HEAD_BYTES).split(/\r?\n/)) {
    const parsed = parseLine(line);
    if (parsed?.type !== "session_meta") continue;
    const id = textOf(parsed.payload.session_id);
    if (id !== null) return id;
  }
  return null;
}

export interface CodexSessionReaderOptions {
  /** The Codex home whose session_index.jsonl and sessions folder are read; tests inject one. */
  codexHome?: string;
  /** Read the whole rollout of a session; defaults to a bounded read of the Codex home. */
  readRollout?: (sessionId: string) => string[] | null;
  /** The clock of the rollout lookup cache. */
  now?: () => number;
  maxSessions?: number;
  cacheMs?: number;
}

interface CodexIndexRow extends IndexFields {
  id: string;
}

function readIndexRows(codexHome: string, limit: number): CodexIndexRow[] {
  const file = path.join(codexHome, "session_index.jsonl");
  if (!fs.existsSync(file)) return [];
  const rows: CodexIndexRow[] = [];
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    if (!line) continue;
    try {
      const fields = indexFieldsOf(JSON.parse(line) as unknown);
      if (fields.id !== null && isSessionId(fields.id)) rows.push({ ...fields, id: fields.id });
    } catch {
      // An unreadable index line is skipped; the other sessions of the index still list.
    }
  }
  return rows.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, limit);
}

/** The Codex reader: session_index rows joined with each rollout, bounded reads, and one measurement per response id. */
export function codexSessionReader(options: CodexSessionReaderOptions = {}): SessionAdapter {
  const codexHome = options.codexHome ?? process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex");
  const now = options.now ?? Date.now;
  const maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;
  const cacheMs = options.cacheMs ?? DEFAULT_CACHE_MS;
  let scan: { at: number; bySession: Map<string, string> } | null = null;

  function rolloutsBySession(): Map<string, string> {
    const at = now();
    if (scan && at - scan.at < cacheMs) return scan.bySession;
    const bySession = new Map<string, string>();
    for (const file of rolloutFiles(codexHome)) {
      const sessionId = metaSessionId(file);
      if (sessionId !== null && !bySession.has(sessionId)) bySession.set(sessionId, file);
    }
    scan = { at, bySession };
    return bySession;
  }

  function rolloutOf(sessionId: string): string[] | null {
    if (options.readRollout) return options.readRollout(sessionId);
    const file = rolloutsBySession().get(sessionId);
    if (!file) return null;
    try {
      return readRolloutLines(file);
    } catch {
      return null;
    }
  }

  function readSession(sessionId: string, indexRow?: unknown): CodexRead | null {
    const lines = rolloutOf(sessionId);
    if (!lines) return null;
    const result = parseCodexSession(lines, indexRow);
    const candidate = { ...result.candidate, sessionId };
    return { candidate, measurements: result.measurements.map((measurement) => ({ ...measurement, sessionId })), reason: result.reason };
  }

  return {
    tool: "codex",
    async list() {
      const candidates: SessionCandidate[] = [];
      for (const row of readIndexRows(codexHome, maxSessions)) {
        const result = readSession(row.id, row);
        if (result) candidates.push(result.candidate);
      }
      return candidates;
    },
    async measure(sessionId) {
      return readSession(sessionId)?.measurements ?? [];
    },
  };
}
