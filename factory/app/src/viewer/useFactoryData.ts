import { useCallback, useEffect, useState } from "react";
import { API, LIVE_REFRESH_MS, getJson, messageOf, postAction } from "../api.ts";
import { LIVE_STATUSES } from "../live.ts";
import type { AgentInfo, FactoryConfig, StaleWorkflow, Workflow } from "../types.ts";
import type { NoteLoad } from "./useLoadNotes.ts";

interface UpdateResult {
  before?: string;
  after?: string;
  changedFiles?: string[];
  stale?: StaleWorkflow[];
}

/** A started workflow sync: the run id, its status, and whether a running sync was reused instead. */
interface SyncStart {
  runId: string;
  status: string;
  reused: boolean;
}

/** A run the page starts: the sync fields plus the workflow and goal the page sent. */
interface RunStart extends SyncStart {
  workflow: string;
  goal: string;
}

/** The static check of one workflow: its problems, and its size when it parses. */
interface WorkflowCheck {
  name: string;
  ok: boolean;
  errors: string[];
  nodes: number;
  edges: number;
}

/** A note about one workflow, so a note of another one is never shown for the selected workflow. */
export interface WorkflowNote {
  workflow: string;
  text: string;
}

/** What the Sync workflows button shows: the start request in flight, the run working, or the run waiting for the user. */
export type SyncState = "idle" | "starting" | "running" | "waiting";

export interface FactoryData {
  workflows: Workflow[] | null;
  config: FactoryConfig | null;
  agents: Record<string, AgentInfo>;
  /** Why the workflows or the config could not be loaded; the viewer cannot draw anything then. */
  error: string | null;
  stale: Record<string, StaleWorkflow>;
  marketplace: string;
  updating: boolean;
  updateNote: string | null;
  update: () => Promise<void>;
  syncState: SyncState;
  syncNote: string | null;
  sync: () => Promise<void>;
  checking: boolean;
  checkNote: WorkflowNote | null;
  /** Static check of one workflow; the note says valid with node/edge counts, or the errors. */
  checkWorkflow: (name: string) => Promise<void>;
  starting: boolean;
  startNote: WorkflowNote | null;
  /** The run the page started most recently, for the "Open run" button. */
  startedRun: { runId: string; workflow: string } | null;
  startWorkflow: (request: { workflow: string; goal: string; projectId?: string; input?: Record<string, unknown> }) => Promise<void>;
}

function staleByWorkflow(entries: StaleWorkflow[]): Record<string, StaleWorkflow> {
  return Object.fromEntries(entries.map((entry) => [entry.workflow, entry]));
}

function updateSummary(result: UpdateResult): string {
  const moved = result.before === result.after ? "already up to date" : `${result.before?.slice(0, 7)} → ${result.after?.slice(0, 7)}, ${result.changedFiles?.length ?? 0} files changed`;
  return `Marketplace ${moved}; agents and skills reloaded; ${result.stale?.length ?? 0} workflows have a changed source.`;
}

function syncSummary(result: SyncStart): string {
  if (!result.reused) return `Started workflow sync ${result.runId}.`;
  return result.status === "waiting_for_user"
    ? `Workflow sync ${result.runId} is already waiting for your answer.`
    : `Workflow sync ${result.runId} is already running.`;
}

/** The header line of a sync run: what it does now, in the words of the answer the person has to give. */
function syncStatusNote(runId: string, status: string): string {
  return status === "waiting_for_user" ? `Workflow sync ${runId} waits for your answer.` : `Workflow sync ${runId} is working.`;
}

/** The workflows, config, agents and changed sources of the factory, and the update from the marketplace that reloads them. */
export function useFactoryData(noteLoad: NoteLoad, refreshMs: number = LIVE_REFRESH_MS): FactoryData {
  const [workflows, setWorkflows] = useState<Workflow[] | null>(null);
  const [config, setConfig] = useState<FactoryConfig | null>(null);
  const [agents, setAgents] = useState<Record<string, AgentInfo>>({});
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState<Record<string, StaleWorkflow>>({});
  const [marketplace, setMarketplace] = useState("");
  const [updating, setUpdating] = useState(false);
  const [updateNote, setUpdateNote] = useState<string | null>(null);
  const [syncStarting, setSyncStarting] = useState(false);
  const [syncNote, setSyncNote] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkNote, setCheckNote] = useState<WorkflowNote | null>(null);
  const [starting, setStarting] = useState(false);
  const [startNote, setStartNote] = useState<WorkflowNote | null>(null);
  const [startedRun, setStartedRun] = useState<{ runId: string; workflow: string } | null>(null);
  const [watchedRun, setWatchedRun] = useState<string | null>(null);
  const [watchedStatus, setWatchedStatus] = useState<string | null>(null);

  const loadStale = useCallback(() => {
    getJson<{ marketplace: string; stale: StaleWorkflow[] }>("/stale")
      .then((result) => {
        setMarketplace(result.marketplace);
        setStale(staleByWorkflow(result.stale));
        noteLoad("stale", null);
      })
      .catch((loadError: unknown) => {
        setStale({});
        noteLoad("stale", `Could not check changed sources: ${messageOf(loadError)}`);
      });
  }, [noteLoad]);
  useEffect(loadStale, [loadStale]);

  // A badge read before the sync ended must not outlive the run: read the changed sources again on focus and on a slow tick.
  useEffect(() => {
    const timer = setInterval(loadStale, 60_000);
    const onFocus = () => loadStale();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [loadStale]);

  // A sync started before this page opened still shows on its button: the server reports the run this viewer works on.
  useEffect(() => {
    getJson<{ sync: { runId: string; status: string } | null }>("/sync")
      .then((result) => {
        if (!result.sync || !LIVE_STATUSES.includes(result.sync.status)) {
          return;
        }
        setWatchedRun(result.sync.runId);
        setWatchedStatus(result.sync.status);
        setSyncNote(syncStatusNote(result.sync.runId, result.sync.status));
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    Promise.all([getJson<Workflow[]>("/workflows"), getJson<FactoryConfig>("/config")])
      .then(([workflowList, factoryConfig]) => {
        setWorkflows(workflowList);
        setConfig(factoryConfig);
      })
      .catch((loadError: unknown) => setError(messageOf(loadError)));
    getJson<Record<string, AgentInfo>>("/agents")
      .then((agentList) => {
        setAgents(agentList);
        noteLoad("agents", null);
      })
      .catch((loadError: unknown) => {
        setAgents({});
        noteLoad("agents", `Could not load agents: ${messageOf(loadError)}`);
      });
  }, [noteLoad]);

  const update = useCallback(async () => {
    setUpdating(true);
    setUpdateNote(null);
    try {
      const result = await postAction<UpdateResult>(`${API}/update`, "update");
      const [workflowList, agentList] = await Promise.all([getJson<Workflow[]>("/workflows"), getJson<Record<string, AgentInfo>>("/agents")]);
      setWorkflows(workflowList);
      setAgents(agentList);
      setStale(staleByWorkflow(result.stale ?? []));
      setUpdateNote(updateSummary(result));
    } catch (updateError) {
      setUpdateNote(messageOf(updateError));
    } finally {
      setUpdating(false);
    }
  }, []);

  /** Starts the workflow sync of the changed sources, or reuses the one already running. */
  const sync = useCallback(async () => {
    setSyncStarting(true);
    setSyncNote(null);
    try {
      const result = await postAction<SyncStart>(`${API}/sync`, "sync");
      setSyncNote(syncSummary(result));
      if (LIVE_STATUSES.includes(result.status)) {
        setWatchedRun(result.runId);
        setWatchedStatus(result.status);
      } else {
        setWatchedRun(null);
        setWatchedStatus(null);
        loadStale();
      }
    } catch (syncError) {
      setSyncNote(messageOf(syncError));
    } finally {
      setSyncStarting(false);
    }
  }, [loadStale]);

  /** The static check of one workflow: no model, no run, only the schema, names, descriptions and state references. */
  const checkWorkflow = useCallback(async (name: string) => {
    setChecking(true);
    setCheckNote(null);
    try {
      const result = await getJson<WorkflowCheck>(`/workflows/${encodeURIComponent(name)}/check`);
      setCheckNote({
        workflow: name,
        text: result.ok
          ? `Valid: ${name} · ${result.nodes} nodes, ${result.edges} edges`
          : `Invalid: ${name} · ${result.errors.length} problem(s): ${result.errors.join("; ")}`,
      });
    } catch (checkError) {
      setCheckNote({ workflow: name, text: messageOf(checkError) });
    } finally {
      setChecking(false);
    }
  }, []);

  /** Starts the selected workflow as a run, with the goal, project and inputs of the form. */
  const startWorkflow = useCallback(async (request: { workflow: string; goal: string; projectId?: string; input?: Record<string, unknown> }) => {
    setStarting(true);
    setStartNote(null);
    setStartedRun(null);
    try {
      const body = { workflow: request.workflow, goal: request.goal, ...(request.projectId ? { projectId: request.projectId } : {}), ...(request.input ? { input: request.input } : {}) };
      const result = await postAction<RunStart>(`${API}/workflows/run`, "run-workflow", body);
      setStartNote({ workflow: result.workflow, text: `Started run ${result.runId} on ${result.workflow}.` });
      setStartedRun({ runId: result.runId, workflow: result.workflow });
    } catch (startError) {
      setStartNote({ workflow: request.workflow, text: messageOf(startError) });
    } finally {
      setStarting(false);
    }
  }, []);

  // The badge must drop when the sync updates the lock, so its sources are read again once the watched run ends.
  // The run is read once right after the start, so a run that already ended does not leave the button spinning.
  useEffect(() => {
    if (!watchedRun) {
      return;
    }
    const read = () => {
      getJson<{ run: { status: string } }>(`/runs/${watchedRun}`)
        .then((detail) => {
          if (LIVE_STATUSES.includes(detail.run.status)) {
            setWatchedStatus(detail.run.status);
            setSyncNote(syncStatusNote(watchedRun, detail.run.status));
            return;
          }
          setSyncNote(`Workflow sync ${watchedRun} finished: ${detail.run.status}.`);
          setWatchedRun(null);
          setWatchedStatus(null);
          loadStale();
        })
        .catch(() => {
          setWatchedRun(null);
          setWatchedStatus(null);
          loadStale();
        });
    };
    read();
    const timer = setInterval(read, refreshMs);
    return () => clearInterval(timer);
  }, [watchedRun, refreshMs, loadStale]);

  const syncState: SyncState = syncStarting ? "starting" : watchedRun === null ? "idle" : watchedStatus === "waiting_for_user" ? "waiting" : "running";

  return { workflows, config, agents, error, stale, marketplace, updating, updateNote, update, syncState, syncNote, sync, checking, checkNote, checkWorkflow, starting, startNote, startedRun, startWorkflow };
}
