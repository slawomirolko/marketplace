import { useEffect, useMemo, useState } from "react";
import { API, LIVE_REFRESH_MS, getJson } from "../api.ts";
import type { RunDetail, RunEvent } from "../types.ts";

export const STREAM_FALLBACK_NOTE = "stream unavailable, polling";

export interface RunStreamState {
  detail: RunDetail | null;
  events: RunEvent[];
  fallback: string | null;
}

const runDetailOf = (runId: string): Promise<RunDetail> => getJson<RunDetail>(`/runs/${encodeURIComponent(runId)}`);

const ENDED_STATUS = new Set(["done", "stopped", "cancelled", "failed"]);

const ended = (runDetail: RunDetail | null): boolean => runDetail !== null && ENDED_STATUS.has(runDetail.run.status);

const eventKey = (event: RunEvent): string => [event.at, event.type, event.node ?? "", event.agentId ?? "", String(event.visit ?? "")].join("|");

const mergeEvents = (loaded: RunEvent[], streamed: RunEvent[]): RunEvent[] => {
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
};

const eventOf = (line: string): RunEvent | null => {
  if (!line.startsWith("data:")) {
    return null;
  }
  try {
    const value = JSON.parse(line.slice("data:".length).trim()) as unknown;
    if (value && typeof value === "object" && "type" in value && typeof value.type === "string" && "at" in value && typeof value.at === "string") {
      return value as RunEvent;
    }
  } catch {
    return null;
  }
  return null;
};

export const useRunStream = (runId: string | null, refreshMs = LIVE_REFRESH_MS): RunStreamState => {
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
      .catch(() => undefined);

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

    const fallBack = async () => {
      const runDetail = await readRun();
      if (current && !ended(runDetail)) {
        setFallback(STREAM_FALLBACK_NOTE);
      }
    };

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
            stop();
            setFallback(null);
          }
        })
        .catch(() => undefined);
    }, refreshMs);
    return () => {
      stop();
    };
  }, [runId, polling, refreshMs]);

  const events = useMemo(() => mergeEvents(detail?.run.events ?? [], streamed), [detail, streamed]);
  return { detail, events, fallback };
};
