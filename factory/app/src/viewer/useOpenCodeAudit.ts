import { useCallback, useEffect, useRef, useState } from "react";
import { API, getJson, messageOf, postAction } from "../api.ts";
import type { OpenCodeAudit } from "../types.ts";
import { OPTIMIZER_WORKFLOW } from "./optimizer.ts";

const POLL_WINDOW_MS = 30 * 60 * 1000;

interface RunStart {
  runId: string;
}

export interface OpenCodeAuditState {
  audit: OpenCodeAudit | null;
  fetchError: string | null;
  startError: string | null;
  starting: boolean;
  awaitingRunId: string | null;
  stalled: boolean;
  refresh: () => void;
  start: () => Promise<void>;
}

export const useOpenCodeAudit = (project: string, workflow: string, liveRefreshMs: number): OpenCodeAuditState => {
  const [audit, setAudit] = useState<OpenCodeAudit | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [awaitingRunId, setAwaitingRunId] = useState<string | null>(null);
  const [polls, setPolls] = useState(0);
  const selection = useRef(0);

  const maxPolls = Math.ceil(POLL_WINDOW_MS / liveRefreshMs);
  const stalled = awaitingRunId !== null && polls >= maxPolls;

  const refresh = useCallback((): void => setRefreshKey((key) => key + 1), []);

  useEffect(() => {
    setAudit(null);
    setFetchError(null);
    setStartError(null);
    setAwaitingRunId(null);
    setPolls(0);
    selection.current += 1;
  }, [project, workflow]);

  useEffect(() => {
    if (!project) {
      return;
    }
    let live = true;
    setFetchError(null);
    getJson<OpenCodeAudit>(`/opencode-audit?projectId=${encodeURIComponent(project)}&workflow=${encodeURIComponent(workflow)}`)
      .then((result) => {
        if (!live) {
          return;
        }
        setAudit(result);
        setAwaitingRunId((current) => (current !== null && result.runId === current ? null : current));
      })
      .catch((loadError: unknown) => {
        if (!live) {
          return;
        }
        setAudit(null);
        setFetchError(messageOf(loadError));
      });
    return () => {
      live = false;
    };
  }, [project, workflow, refreshKey]);

  useEffect(() => {
    if (!awaitingRunId || polls >= maxPolls) {
      return;
    }
    const timer = setTimeout(() => {
      setPolls((count) => count + 1);
      setRefreshKey((key) => key + 1);
    }, liveRefreshMs);
    return () => clearTimeout(timer);
  }, [awaitingRunId, polls, liveRefreshMs, maxPolls]);

  const start = async (): Promise<void> => {
    const at = selection.current;
    setStarting(true);
    setStartError(null);
    try {
      const started = await postAction<RunStart>(`${API}/workflows/run`, "run-workflow", {
        workflow: OPTIMIZER_WORKFLOW,
        goal: `Optimize the OpenCode prefix of ${project} for ${workflow}`,
        projectId: project,
        input: { workflow },
      });
      if (selection.current !== at) {
        return;
      }
      setAwaitingRunId(started.runId);
      setPolls(0);
      setRefreshKey((key) => key + 1);
    } catch (runError) {
      if (selection.current === at) {
        setStartError(messageOf(runError));
      }
    } finally {
      setStarting(false);
    }
  };

  return { audit, fetchError, startError, starting, awaitingRunId, stalled, refresh, start };
};
