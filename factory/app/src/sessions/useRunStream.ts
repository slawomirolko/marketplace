import { useEffect, useMemo, useState } from "react";
import { API, LIVE_REFRESH_MS, getJson } from "../api.ts";
import type { RunDetail, RunEvent } from "../types.ts";

/** Shown when the stream could not be opened: the view keeps the run fresh by polling instead. */
export const STREAM_FALLBACK_NOTE = "stream unavailable, polling";

export interface RunStreamState {
  /** The run as last read, from the first load, a stream event or a polling refresh. */
  detail: RunDetail | null;
  /** The run's events with the streamed ones: the first load's events followed by what the stream sent. */
  events: RunEvent[];
  /** The fallback note once the stream is unusable; null while the stream carries the run. */
  fallback: string | null;
}

function runDetailOf(runId: string): Promise<RunDetail> {
  return getJson<RunDetail>(`/runs/${encodeURIComponent(runId)}`);
}

/** Run statuses after which the server closes the stream because the run is over: a close then is the end, not a fault. */
const ENDED_STATUS = new Set(["done", "stopped", "cancelled", "failed"]);

/** Whether the run is over already: polling it would keep a finished run awake forever, so it is never followed again. */
function ended(runDetail: RunDetail | null): boolean {
  return runDetail !== null && ENDED_STATUS.has(runDetail.run.status);
}

function eventKey(event: RunEvent): string {
  return [event.at, event.type, event.node ?? "", event.agentId ?? "", String(event.visit ?? "")].join("|");
}

/** The first load's events followed by the streamed ones, without a repeated event. */
function mergeEvents(loaded: RunEvent[], streamed: RunEvent[]): RunEvent[] {
  const seen = new Set<string>();
  const merged: RunEvent[] = [];
  for (const event of [...loaded, ...streamed]) {
    const key = eventKey(event);
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(event);
    }
  }
  return merged;
}

/** One `data: {json}` line of a server-sent event stream; anything else (comments, other fields) is skipped. */
function eventOf(line: string): RunEvent | null {
  if (!line.startsWith("data:")) {
    return null;
  }
  try {
    const value = JSON.parse(line.slice("data:".length).trim()) as unknown;
    if (value && typeof value === "object" && "type" in value && typeof value.type === "string" && "at" in value && typeof value.at === "string") {
      return value as RunEvent;
    }
  } catch {
    // A malformed line is skipped rather than breaking the rest of the stream.
  }
  return null;
}

/**
 * Follows one run: the first `GET /api/runs/:id` gives the detail, `GET /api/runs/:id/stream` adds each event as
 * soon as the server sends it. When the stream answers non-2xx or fails, a run that is still live is polled every
 * `refreshMs` (LIVE_REFRESH_MS by default) and `fallback` says so. The server closes the stream on a terminal status,
 * so a close is read again and only a run that is still live falls back to polling. The page never reconnects a stream
 * the server closed (it sends no `Last-Event-ID`): polling is the only recovery, so a finished run is never followed
 * again.
 */
export function useRunStream(runId: string | null, refreshMs = LIVE_REFRESH_MS): RunStreamState {
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [streamed, setStreamed] = useState<RunEvent[]>([]);
  const [fallback, setFallback] = useState<string | null>(null);

  useEffect(() => {
    setDetail(null);
    setStreamed([]);
    setFallback(null);
    if (!runId) {
      return undefined;
    }
    let current = true;
    const controller = new AbortController();

    runDetailOf(runId)
      .then((runDetail) => {
        if (current) {
          setDetail(runDetail);
        }
      })
      .catch(() => {
        // The stream may still carry the run; a failed first read alone is not a fallback.
      });

    /** The run as last read, or null when it cannot be read; the view keeps what it had either way. */
    const readRun = async (): Promise<RunDetail | null> => {
      try {
        const runDetail = await runDetailOf(runId);
        if (current) {
          setDetail(runDetail);
        }
        return runDetail;
      } catch {
        return null;
      }
    };

    /** The stream cannot be trusted: keep a live run fresh by polling, and say so. A run the read already showed as over is left alone. */
    const fallBack = async () => {
      const runDetail = await readRun();
      if (current && !ended(runDetail)) {
        setFallback(STREAM_FALLBACK_NOTE);
      }
    };

    /**
     * The server closed the stream. It does that when the run reached a terminal status, so read the run: it ended,
     * and polling it would keep a finished run awake forever; only a run that is still live falls back.
     */
    const closed = async () => {
      const runDetail = await readRun();
      if (current && !ended(runDetail)) {
        setFallback(STREAM_FALLBACK_NOTE);
      }
    };

    const read = async () => {
      try {
        const response = await fetch(`${API}/runs/${encodeURIComponent(runId)}/stream`, { signal: controller.signal });
        if (!response.ok || !response.body) {
          throw new Error(`stream: ${response.status}`);
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (!current) {
            return;
          }
          if (done) {
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split("\n\n");
          buffer = blocks.pop() ?? "";
          const events: RunEvent[] = [];
          for (const block of blocks) {
            for (const line of block.split("\n")) {
              const event = eventOf(line.replace(/\r$/, ""));
              if (event) {
                events.push(event);
              }
            }
          }
          if (events.length) {
            setStreamed((previous) => mergeEvents(previous, events));
          }
        }
        // The server ends the stream when the run ends; a close while the run is still live cannot be trusted.
        if (current) {
          await closed();
        }
      } catch {
        if (current && !controller.signal.aborted) {
          await fallBack();
        }
      }
    };
    void read();

    return () => {
      current = false;
      controller.abort();
    };
  }, [runId]);

  const polling = fallback !== null;
  useEffect(() => {
    if (!runId || !polling) {
      return undefined;
    }
    let current = true;
    let timer: ReturnType<typeof setInterval> | null = null;
    const stop = () => {
      current = false;
      if (timer !== null) {
        clearInterval(timer);
      }
    };
    timer = setInterval(() => {
      runDetailOf(runId)
        .then((runDetail) => {
          if (!current) {
            return;
          }
          setDetail(runDetail);
          if (ended(runDetail)) {
            // A finished run is never followed again: the polling, and the note announcing it, stop with it.
            stop();
            setFallback(null);
          }
        })
        .catch(() => {
          // The fallback note already says the view is not live; the next tick retries.
        });
    }, refreshMs);
    return () => {
      stop();
    };
  }, [runId, polling, refreshMs]);

  const events = useMemo(() => mergeEvents(detail?.run.events ?? [], streamed), [detail, streamed]);
  return { detail, events, fallback };
}
