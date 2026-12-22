import { hostExec, opencodeSessionExport } from "./cli-backend.ts";
import type { OpencodeExportResult } from "./cli-backend.ts";
import type { SessionAdapter, SessionCandidate, SessionMeasurement } from "./sessions.ts";

/** The parsed export, its candidate row, its measurements, and why it has none. */
export interface OpencodeRead {
  candidate: SessionCandidate;
  measurements: SessionMeasurement[];
  reason: string | null;
}

interface OpencodeTime {
  created?: unknown;
  updated?: unknown;
  idle?: unknown;
  busy?: unknown;
}

interface OpencodeTokensView {
  input?: unknown;
  output?: unknown;
  reasoning?: unknown;
  cache?: { read?: unknown; write?: unknown };
}

interface OpencodeMessage {
  id?: unknown;
  role?: unknown;
  time?: OpencodeTime;
  model?: { id?: unknown };
  finish?: unknown;
  cost?: unknown;
  tokens?: OpencodeTokensView;
}

interface OpencodeInfo {
  id?: unknown;
  title?: unknown;
  model?: { id?: unknown };
  location?: { directory?: unknown };
  time?: OpencodeTime;
}

interface OpencodeExportView {
  info?: OpencodeInfo;
  messages?: unknown[];
}

const SESSION_EXPORT_SOURCE = "opencode session export";
const NO_TOKENS_REASON = "The session export holds no assistant message with token counts.";
const NO_EXPORT_REASON = "The session export could not be read.";
const DEFAULT_MAX_SESSIONS = 25;
const DEFAULT_CACHE_MS = 30_000;

function textOf(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function isoOf(milliseconds: unknown): string | null {
  const value = numberOrNull(milliseconds);
  return value === null ? null : new Date(value).toISOString();
}

function isBusyAndNewer(busy: number | null, idle: number | null): boolean {
  return busy !== null && (idle === null || busy > idle);
}

/** Liveness from the export's own timestamps; `outcome` never takes part in it. */
function liveness(time: OpencodeTime): string | null {
  const busy = numberOrNull(time.busy);
  const idle = numberOrNull(time.idle);
  if (isBusyAndNewer(busy, idle)) return "running";
  return idle === null ? null : "idle";
}

function parseMessage(message: OpencodeMessage, session: { sessionId: string; projectPath: string | null }): SessionMeasurement | null {
  if (message.role === "user") return null;
  if (typeof message.id !== "string") return null;
  const tokens = message.tokens;
  if (!tokens || typeof tokens !== "object") return null;
  return {
    tool: "opencode",
    projectPath: session.projectPath,
    sessionId: session.sessionId,
    requestId: message.id,
    model: textOf(message.model?.id),
    at: isoOf(message.time?.created),
    state: textOf(message.finish),
    inputTokens: numberOrNull(tokens.input),
    outputTokens: numberOrNull(tokens.output),
    reasoningTokens: numberOrNull(tokens.reasoning),
    cacheReadTokens: numberOrNull(tokens.cache?.read),
    cacheWriteTokens: numberOrNull(tokens.cache?.write),
    costUsd: numberOrNull(message.cost),
    contextSources: [],
    provenance: "measured",
    source: SESSION_EXPORT_SOURCE,
  };
}

/** Turns one `opencode session export` payload into its listed session and the measurements of its assistant messages. */
export function parseOpencodeExport(raw: unknown): OpencodeRead {
  const view = raw && typeof raw === "object" ? (raw as OpencodeExportView) : {};
  const info = view.info && typeof view.info === "object" ? view.info : {};
  const time = info.time && typeof info.time === "object" ? info.time : {};
  const sessionId = textOf(info.id) ?? "";
  const projectPath = textOf(info.location?.directory);
  const candidate: SessionCandidate = {
    tool: "opencode",
    sessionId,
    projectPath,
    title: textOf(info.title),
    model: textOf(info.model?.id),
    state: liveness(time),
    updatedAt: isoOf(time.updated),
  };
  const measurements = (Array.isArray(view.messages) ? view.messages : [])
    .map((message) => (message && typeof message === "object" ? parseMessage(message as OpencodeMessage, { sessionId, projectPath }) : null))
    .filter((measurement): measurement is SessionMeasurement => measurement !== null);
  const reason = measurements.length > 0 ? null : NO_TOKENS_REASON;
  return { candidate: { ...candidate, reason }, measurements, reason };
}

/** A row when an export fails: the session is still listed, with the reader's reason instead of measurements. */
function failedRead(sessionId: string, error: string): OpencodeRead {
  return {
    candidate: { tool: "opencode", sessionId, projectPath: null, title: null, model: null, state: null, updatedAt: null, reason: error || NO_EXPORT_REASON },
    measurements: [],
    reason: error || NO_EXPORT_REASON,
  };
}

export interface OpencodeSessionReaderOptions {
  /** The session list of a CLI that is not on this machine's PATH; the reader tests inject one. */
  listSessions?: () => Promise<string[] | null>;
  /** The export of one session; defaults to the shared `opencode session export` spawn path. */
  exportSession?: (sessionId: string) => Promise<OpencodeExportResult>;
  /** The clock of the export cache. */
  now?: () => number;
  /** How many listed sessions are exported per tick (newest first). */
  maxSessions?: number;
  /** How long one export answers for repeated ticks. */
  cacheMs?: number;
}

/** Reads the session ids of `opencode session list`; the rows are enriched by one export each. */
async function listOpencodeSessionIds(): Promise<string[] | null> {
  const result = await hostExec("opencode", ["session", "list"]);
  if (result.code !== 0) return null;
  return [...result.stdout.matchAll(/ses_[A-Za-z0-9]+/g)].map((match) => match[0] ?? "").filter(Boolean);
}

/** The OpenCode reader: bounded session list, one cached export per row, and the measurements of one session. */
export function opencodeSessionReader(options: OpencodeSessionReaderOptions = {}): SessionAdapter {
  const listSessions = options.listSessions ?? listOpencodeSessionIds;
  const exportSession = options.exportSession ?? ((sessionId: string) => opencodeSessionExport(sessionId));
  const now = options.now ?? Date.now;
  const maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;
  const cacheMs = options.cacheMs ?? DEFAULT_CACHE_MS;
  const cache = new Map<string, { at: number; read: OpencodeRead }>();

  async function readOne(sessionId: string): Promise<OpencodeRead> {
    const cached = cache.get(sessionId);
    const at = now();
    if (cached && at - cached.at < cacheMs) return cached.read;
    const result = await exportSession(sessionId);
    const read = result.ok ? parseOpencodeExport(result.session) : failedRead(sessionId, result.error);
    cache.set(sessionId, { at, read });
    return read;
  }

  return {
    tool: "opencode",
    async list() {
      const ids = await listSessions();
      if (!ids) throw new Error("opencode session list could not be read");
      const candidates: SessionCandidate[] = [];
      for (const sessionId of [...new Set(ids)].slice(0, maxSessions)) {
        const read = await readOne(sessionId);
        candidates.push(read.candidate);
      }
      return candidates;
    },
    async measure(sessionId) {
      return (await readOne(sessionId)).measurements;
    },
  };
}
