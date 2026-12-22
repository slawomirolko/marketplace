import { appendMeasurements, readAttachment } from "./sessions.ts";
import type { SessionAdapter, SessionTool } from "./sessions.ts";
import { codexSessionReader } from "./session-codex.ts";
import { opencodeSessionReader } from "./session-opencode.ts";

/** How often the ingest loop reads the attachment when the environment does not set `FACTORY_SESSION_POLL_MS`. */
export const SESSION_POLL_MS = 3000;

export interface SessionIngestOptions {
  dataDir: string;
  adapters: Partial<Record<SessionTool, SessionAdapter>>;
  /** The poll interval; defaults to `FACTORY_SESSION_POLL_MS` or {@link SESSION_POLL_MS}. */
  everyMs?: number;
  log?: (message: string) => void;
}

/** The readers of this machine: the Codex home and the OpenCode CLI, each behind its injected layer. */
export function defaultSessionAdapters(): Record<SessionTool, SessionAdapter> {
  return { codex: codexSessionReader(), opencode: opencodeSessionReader() };
}

function pollMs(): number {
  const configured = Number(process.env.FACTORY_SESSION_POLL_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : SESSION_POLL_MS;
}

/** Measures the attached session once and appends the requests the store does not hold yet. */
export async function ingestAttachedSession(dataDir: string, adapters: Partial<Record<SessionTool, SessionAdapter>>): Promise<number> {
  const attachment = readAttachment(dataDir);
  if (!attachment) return 0;
  const adapter = adapters[attachment.tool];
  if (!adapter) return 0;
  const measurements = await adapter.measure(attachment.sessionId);
  return appendMeasurements(dataDir, measurements);
}

/**
 * Follows the persisted attachment: one read per tick, default 3 s, `FACTORY_SESSION_POLL_MS` overrides. The timer
 * is unref'd like the interval watches, so it never keeps a process alive on its own. Returns the stop function.
 */
export function startSessionIngest({ dataDir, adapters, everyMs = pollMs(), log }: SessionIngestOptions): () => void {
  let running = false;
  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await ingestAttachedSession(dataDir, adapters);
    } catch (error) {
      log?.(`session ingest failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
