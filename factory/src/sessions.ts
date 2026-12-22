import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./paths.ts";

/** The two harnesses whose sessions the viewer can list and measure. */
export type SessionTool = "codex" | "opencode";

/** How a measurement was obtained: read from the harness, estimated, or not known. Version 1 emits only measured. */
export type SessionProvenance = "measured" | "estimated" | "unknown";

/** One token category of a request, when the harness reports the split; never assigned without harness data. */
export interface ContextSource {
  name: string;
  tokens: number | null;
  provenance: SessionProvenance;
}

/** A session a reader detected on this machine, with only what the source states. */
export interface SessionCandidate {
  tool: SessionTool;
  sessionId: string;
  projectPath: string | null;
  title: string | null;
  model: string | null;
  /** The source's own liveness value, or null when it states none. */
  state: string | null;
  updatedAt: string | null;
  /** The same source timestamp under the viewer's name for it; the reader fills updatedAt and the API adds this. */
  lastActivity?: string | null;
  /** Why this listed session has no measurements, when it has none. */
  reason?: string | null;
}

/** A candidate a reader returns before the tool allowlist narrows it: the readers never construct path segments. */
export type SessionCandidateRow = Omit<SessionCandidate, "tool"> & { tool: string };

/** One model request of a session: every counter is null when the harness does not report it. */
export interface SessionMeasurement {
  tool: SessionTool;
  projectPath: string | null;
  sessionId: string;
  requestId: string;
  model: string | null;
  at: string | null;
  state: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  costUsd: number | null;
  contextSources: ContextSource[];
  provenance: SessionProvenance;
  source: string;
}

/** A measurement a reader returns before the tool allowlist narrows it; the store validates both fields. */
export type SessionMeasurementRow = Omit<SessionMeasurement, "tool" | "provenance"> & { tool: string; provenance: string };

/** A session row with the count of its stored requests; the viewer's measurement summary. */
export interface SessionSummary extends SessionCandidate {
  requests: number;
  lastRequestAt: string | null;
}

/** The attached session the ingest loop follows; persisted so a viewer restart keeps it. */
export interface Attachment {
  tool: SessionTool;
  sessionId: string;
  attachedAt: string;
}

/** A reader of one harness: it lists sessions and measures one of them. Tests inject a stub. */
export interface SessionAdapter {
  tool: SessionTool;
  list(): Promise<SessionCandidateRow[]>;
  measure(sessionId: string): Promise<SessionMeasurementRow[]>;
}

/** What one session's measurements add up to; a counter is null when any record omits it. */
export interface SessionAggregate {
  requests: number;
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  costUsd: number | null;
}

const SESSION_TOOLS: readonly SessionTool[] = ["codex", "opencode"];
const SESSION_ID = /^[A-Za-z0-9_-]{8,64}$/;
const SESSIONS_FOLDER = "sessions";
const ATTACHMENT_FILE = "attached.json";

const COUNTERS = ["inputTokens", "outputTokens", "reasoningTokens", "cacheReadTokens", "cacheWriteTokens", "costUsd"] as const;

/** True only for the two harnesses, so a request value never becomes a folder name. */
export function isSessionTool(value: unknown): value is SessionTool {
  return typeof value === "string" && SESSION_TOOLS.includes(value as SessionTool);
}

/** True only for a path-safe session id: eight to sixty-four letters, digits, underscores or hyphens. */
export function isSessionId(value: unknown): value is string {
  return typeof value === "string" && SESSION_ID.test(value);
}

function checkedTool(tool: unknown): SessionTool {
  if (!isSessionTool(tool)) throw new Error(`session tool ${JSON.stringify(tool)} is not one of ${SESSION_TOOLS.join(", ")}`);
  return tool;
}

function checkedSessionId(sessionId: unknown): string {
  if (!isSessionId(sessionId)) throw new Error(`session id ${JSON.stringify(sessionId)} is not eight to sixty-four letters, digits, underscores or hyphens`);
  return sessionId;
}

function sessionsDir(dataDir: string): string {
  return path.join(dataDir, SESSIONS_FOLDER);
}

/** The append-only file of one session: `<dataDir>/sessions/<tool>/<sessionId>.jsonl`. */
export function measurementFile(dataDir: string, tool: SessionTool, sessionId: string): string {
  return path.join(sessionsDir(dataDir), checkedTool(tool), `${checkedSessionId(sessionId)}.jsonl`);
}

function requestIdsOf(file: string): Set<string> {
  const ids = new Set<string>();
  if (!fs.existsSync(file)) return ids;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    if (!line) continue;
    try {
      const record = JSON.parse(line) as { requestId?: unknown };
      if (typeof record.requestId === "string") ids.add(record.requestId);
    } catch {
      // A half-written line is ignored; the next ingest appends its record again.
    }
  }
  return ids;
}

/** Appends the records of new requests only, one JSON line each, and returns how many were new. */
export function appendMeasurements(dataDir: string, measurements: readonly SessionMeasurementRow[]): number {
  const checked = measurements.map((measurement) => ({ measurement, tool: checkedTool(measurement.tool), sessionId: checkedSessionId(measurement.sessionId) }));
  const files = new Map<string, Set<string>>();
  let appended = 0;
  for (const { measurement, tool, sessionId } of checked) {
    const file = measurementFile(dataDir, tool, sessionId);
    let known = files.get(file);
    if (!known) {
      known = requestIdsOf(file);
      files.set(file, known);
    }
    if (typeof measurement.requestId !== "string" || known.has(measurement.requestId)) continue;
    known.add(measurement.requestId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(measurement)}\n`);
    appended += 1;
  }
  return appended;
}

/** The stored records of one session in file order; malformed lines are skipped. */
export function readMeasurements(dataDir: string, tool: SessionTool, sessionId: string): SessionMeasurement[] {
  const file = measurementFile(dataDir, tool, sessionId);
  if (!fs.existsSync(file)) return [];
  const records: SessionMeasurement[] = [];
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    if (!line) continue;
    try {
      records.push(JSON.parse(line) as SessionMeasurement);
    } catch {
      // An unreadable line is left out rather than failing the whole session.
    }
  }
  return records;
}

/** The persisted attachment, or null when nothing is attached or the file does not name an allowed session. */
export function readAttachment(dataDir: string): Attachment | null {
  const file = path.join(sessionsDir(dataDir), ATTACHMENT_FILE);
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8")) as { tool?: unknown; sessionId?: unknown; attachedAt?: unknown };
    if (!isSessionTool(value.tool) || !isSessionId(value.sessionId)) return null;
    return { tool: value.tool, sessionId: value.sessionId, attachedAt: typeof value.attachedAt === "string" ? value.attachedAt : "" };
  } catch {
    return null;
  }
}

/** Records the attachment, so the view and the ingest loop see it again after a restart. */
export function writeAttachment(dataDir: string, attachment: Attachment): void {
  const tool = checkedTool(attachment.tool);
  const sessionId = checkedSessionId(attachment.sessionId);
  writeFileAtomic(path.join(sessionsDir(dataDir), ATTACHMENT_FILE), `${JSON.stringify({ tool, sessionId, attachedAt: attachment.attachedAt })}\n`);
}

/**
 * Adds up one session's measurements without zero-filling: a counter is summed only when every record reports it,
 * otherwise it is null. No record means no request and every counter unknown.
 */
export function aggregateMeasurements(records: SessionMeasurement[]): SessionAggregate {
  const aggregate: SessionAggregate = { requests: records.length, inputTokens: null, outputTokens: null, reasoningTokens: null, cacheReadTokens: null, cacheWriteTokens: null, costUsd: null };
  if (records.length === 0) return aggregate;
  for (const counter of COUNTERS) {
    const values = records.map((record) => record[counter]);
    if (values.every((value): value is number => typeof value === "number" && Number.isFinite(value))) {
      aggregate[counter] = values.reduce((total, value) => total + value, 0);
    }
  }
  return aggregate;
}
