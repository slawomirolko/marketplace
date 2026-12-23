import { useCallback, useEffect, useRef, useState } from "react";
import { API, getJson, messageOf, postAction } from "../api.ts";
import { formatCount, formatDateTime } from "../format.ts";
import type { AgentStepsResponse, AnalysisConsent, AnalysisHistory, AnalysisRun, OpenCodeAudit, Workflow } from "../types.ts";
import {
  ANALYSIS_TOOL,
  analysisConsentRecorded,
  currentStage,
  measuredStageDetails,
  measuredStages,
  normalizeSteps,
  runIdOf,
  runIsRunning,
  runsNewestFirst,
  stageWorkflowText,
  stateCounts,
  verdictCounts,
  verdictText,
  withMeasuredStages,
} from "./analysis.ts";
import type { StepRow } from "./analysis.ts";
import { Modal } from "./Modal.tsx";
import { StepsDialog } from "./StepsDialog.tsx";

export const OPTIMIZER_WORKFLOW = "olko-opencode-cache-optimizer";

export const optimizerAvailable = (workflows: Workflow[], projects: string[]): boolean =>
  projects.length > 0 && workflows.some((candidate) => candidate.name === OPTIMIZER_WORKFLOW);

const POLL_WINDOW_MS = 30 * 60 * 1000;

const BASELINE_STAGE = "baseline";

interface RunStart {
  runId: string;
}

export interface OpenCodeOptimizeProps {
  workflow: string;
  projects: string[];
  liveRefreshMs: number;
}

export const OpenCodeOptimize = ({ workflow, projects, liveRefreshMs }: OpenCodeOptimizeProps) => {
  const [chosenProject, setChosenProject] = useState("");
  const [audit, setAudit] = useState<OpenCodeAudit | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [awaitingRunId, setAwaitingRunId] = useState<string | null>(null);
  const [polls, setPolls] = useState(0);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [consent, setConsent] = useState<AnalysisConsent | null>(null);
  const [consentPrompt, setConsentPrompt] = useState<AnalysisConsent | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisRun | null>(null);
  const [history, setHistory] = useState<AnalysisHistory | null>(null);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [startingAnalysis, setStartingAnalysis] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const runToken = useRef(0);
  const selection = useRef(0);
  const lastStatus = useRef<string | null>(null);

  const maxPolls = Math.ceil(POLL_WINDOW_MS / liveRefreshMs);
  const project = projects.includes(chosenProject) ? chosenProject : projects[0] ?? "";

  useEffect(() => {
    setAudit(null);
    setFetchError(null);
    setStartError(null);
    setAwaitingRunId(null);
    setPolls(0);
    setConsent(null);
    setConsentPrompt(null);
    setStepsOpen(false);
    setAnalysis(null);
    setHistory(null);
    setHistoryLoaded(false);
    setAnalysisError(null);
    runToken.current += 1;
    selection.current += 1;
    lastStatus.current = null;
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

  const fetchRun = useCallback(async (id: string): Promise<void> => {
    const at = selection.current;
    const token = runToken.current + 1;
    runToken.current = token;
    try {
      const result = await getJson<AnalysisRun>(`/analysis/run?id=${encodeURIComponent(id)}`);
      if (runToken.current === token && selection.current === at) {
        setAnalysis(result);
      }
    } catch (loadError) {
      if (runToken.current === token && selection.current === at) {
        setAnalysisError(messageOf(loadError));
      }
    }
  }, []);

  useEffect(() => {
    const id = runIdOf(analysis);
    if (!runIsRunning(analysis) || !id) {
      return;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (): void => {
      timer = setTimeout(() => {
        void fetchRun(id).finally(() => {
          if (live) {
            schedule();
          }
        });
      }, liveRefreshMs);
    };
    schedule();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [analysis, fetchRun, liveRefreshMs]);

  useEffect(() => {
    const status = analysis?.status ?? null;
    const finished = lastStatus.current === "running" && status !== null && status !== "running";
    lastStatus.current = status;
    if (!finished) {
      return;
    }
    let live = true;
    getJson<AnalysisHistory>(`/analysis/history?projectId=${encodeURIComponent(project)}&workflow=${encodeURIComponent(workflow)}`)
      .then((result) => {
        if (live) {
          setHistory(result);
        }
      })
      .catch((loadError: unknown) => {
        if (live) {
          setAnalysisError(messageOf(loadError));
        }
      });
    return () => {
      live = false;
    };
  }, [analysis, project, workflow]);

  useEffect(() => {
    if (!project) {
      return;
    }
    let live = true;
    setHistoryLoaded(false);
    setAnalysisError(null);
    setAnalysis(null);
    const base = `projectId=${encodeURIComponent(project)}`;
    Promise.allSettled([
      getJson<AnalysisConsent>(`/analysis/consent?${base}`),
      getJson<AnalysisHistory>(`/analysis/history?${base}&workflow=${encodeURIComponent(workflow)}`),
    ]).then(([consentResult, historyResult]) => {
      if (!live) {
        return;
      }
      if (consentResult.status === "fulfilled") {
        setConsent(consentResult.value);
      } else {
        setConsent(null);
      }
      if (historyResult.status === "fulfilled") {
        setHistory(historyResult.value);
        const last = historyResult.value.lastRun;
        const id = runIdOf(last);
        if (last && runIsRunning(last) && id) {
          void fetchRun(id);
        } else {
          setAnalysis(null);
        }
      } else {
        setHistory(null);
        setAnalysisError(messageOf(historyResult.reason));
      }
      setHistoryLoaded(true);
    });
    return () => {
      live = false;
    };
  }, [project, workflow, fetchRun]);

  const stalled = awaitingRunId !== null && polls >= maxPolls;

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

  const loadConsent = useCallback(
    (): Promise<AnalysisConsent> => getJson<AnalysisConsent>(`/analysis/consent?projectId=${encodeURIComponent(project)}`),
    [project],
  );

  const postStart = async (fingerprint: string): Promise<void> => {
    const at = selection.current;
    const started = await postAction<AnalysisRun>(`${API}/analysis/start`, "analysis-start", {
      projectId: project,
      workflow,
      tool: ANALYSIS_TOOL,
      consentFingerprint: fingerprint,
    });
    if (selection.current !== at) {
      return;
    }
    const runId = runIdOf(started);
    runToken.current += 1;
    setAnalysis({
      ...started,
      runId: runId ?? started.runId,
      status: started.status || "running",
      stages: started.stages?.length ? started.stages : [{ stage: BASELINE_STAGE, status: "running" }],
    });
    setConsentPrompt(null);
    if (runId) {
      void fetchRun(runId);
    }
  };

  const beginAnalysis = async (): Promise<void> => {
    const at = selection.current;
    setStartingAnalysis(true);
    setAnalysisError(null);
    try {
      const current = consent ?? (await loadConsent());
      if (selection.current !== at) {
        return;
      }
      setConsent(current);
      if (!analysisConsentRecorded(current)) {
        setConsentPrompt(current);
        return;
      }
      await postStart(current.fingerprint);
    } catch (runError) {
      if (selection.current === at) {
        setAnalysisError(messageOf(runError));
      }
    } finally {
      setStartingAnalysis(false);
    }
  };

  const confirmAnalysis = async (prompt: AnalysisConsent): Promise<void> => {
    const at = selection.current;
    setStartingAnalysis(true);
    setAnalysisError(null);
    try {
      await postStart(prompt.fingerprint);
    } catch (runError) {
      if (selection.current === at) {
        setAnalysisError(messageOf(runError));
      }
    } finally {
      setStartingAnalysis(false);
    }
  };

  const stopAnalysis = async (): Promise<void> => {
    const id = runIdOf(analysis);
    if (!id) {
      return;
    }
    const at = selection.current;
    setStopping(true);
    setAnalysisError(null);
    runToken.current += 1;
    try {
      const stopped = await postAction<AnalysisRun>(`${API}/analysis/stop`, "analysis-stop", { runId: id });
      if (selection.current !== at) {
        return;
      }
      setAnalysis({
        ...(analysis ?? { status: "stopped", stages: [] }),
        ...stopped,
        runId: id,
        status: stopped.status || "stopped",
        stages: stopped.stages ?? analysis?.stages ?? [],
      });
    } catch (stopError) {
      if (selection.current === at) {
        setAnalysisError(messageOf(stopError));
      }
    } finally {
      setStopping(false);
    }
  };

  const approveStep = async (step: StepRow): Promise<StepRow[]> => {
    const response = await postAction<AgentStepsResponse>(`${API}/agent-steps/approve`, "agent-steps", { projectId: project, workflow, step: step.id });
    setRefreshKey((key) => key + 1);
    return normalizeSteps(response.steps);
  };

  if (!project) {
    return <p className="muted">Register a project to measure the OpenCode prefix it loads on every request.</p>;
  }

  const baseStepRows = normalizeSteps(audit?.steps);
  const measured = measuredStages(history);
  const stageDetails = measuredStageDetails(history);
  const measuredEvidence = [...stageDetails.entries()].filter(([, detail]) => detail.status === "completed" && (detail.workflowStatus !== undefined || detail.requests !== undefined || detail.checksPassed !== undefined));
  const stepRows = withMeasuredStages(baseStepRows, measured);
  const verdicts = verdictCounts(stepRows);
  const running = runIsRunning(analysis);
  const stage = currentStage(analysis);
  const lastRun = history?.lastRun ?? null;
  const historyRuns = runsNewestFirst(history?.runs ?? []);

  return (
    <section className="optimize">
      <h2>OpenCode prefix for {workflow}</h2>
      <label>
        Project{" "}
        <select data-testid="optimize-project" value={project} onChange={(event) => setChosenProject(event.target.value)}>
          {projects.map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </select>
      </label>
      {fetchError && (
        <div className="optimize-note">
          <p className="error" role="alert">
            {fetchError}
          </p>
          <button type="button" onClick={() => setRefreshKey((key) => key + 1)}>
            Retry
          </button>
        </div>
      )}
      {audit && (
        <>
          <p className="optimize-total">
            <strong>{formatCount(audit.total)} tokens</strong> estimated · fixed {formatCount(audit.fixedTokens)} · memory {formatCount(audit.memoryTokens)} · on-demand{" "}
            {formatCount(audit.onDemandTokens)}
          </p>
          <div className="optimize-actions">
            <button type="button" disabled={starting} onClick={() => void start()}>
              {starting ? "Starting…" : "Run optimization"}
            </button>
          </div>
          {startError && (
            <div className="optimize-note">
              <p className="error" role="alert">
                {startError}
              </p>
              <button type="button" onClick={() => void start()}>
                Retry
              </button>
            </div>
          )}
          {awaitingRunId && !stalled && (
            <p className="muted" role="status">
              Optimizing in run {awaitingRunId}; the numbers refresh when it finishes.
            </p>
          )}
          {stalled && (
            <p className="muted" role="status">
              Run {awaitingRunId} did not finish; reopen this tab to measure again.
            </p>
          )}
        </>
      )}
      <section className="analysis">
        <h2>Analysis</h2>
        <div className="analysis-actions">
          <button type="button" disabled={startingAnalysis || running} onClick={() => void beginAnalysis()}>
            Start analysis
          </button>
          {running && (
            <button type="button" disabled={stopping} onClick={() => void stopAnalysis()}>
              Stop
            </button>
          )}
        </div>
        {analysisError && (
          <p className="error" role="alert">
            {analysisError}
          </p>
        )}
        {running ? (
          <p className="analysis-stage">
            <span className="spinner" aria-label={`${stage?.stage ?? "analysis"} running`} />
            Running {stage?.stage ?? "analysis"}
          </p>
        ) : lastRun ? (
          <p>
            Last analysis: {lastRun.startedAt ? formatDateTime(lastRun.startedAt) : "unknown"} · {lastRun.status} · baseline {formatCount(lastRun.baselineTokens)} tokens
            {lastRun.stale &&
              (lastRun.changedFiles && lastRun.changedFiles.length > 0 ? (
                <span className="analysis-badge">changed since: {lastRun.changedFiles.length} files</span>
              ) : (
                <span className="analysis-badge">environment changed</span>
              ))}
          </p>
        ) : (
          <p className="muted">No analysis yet.</p>
        )}
        {historyRuns.length > 0 && (
          <>
            <h3>History</h3>
            <ul className="analysis-history">
              {historyRuns.map((run) => (
                <li key={runIdOf(run) ?? `${run.startedAt ?? ""}:${run.status}`}>
                  <span>{run.startedAt ? formatDateTime(run.startedAt) : "unknown"}</span>
                  <span>{run.status}</span>
                  <span>{run.bestDeltaTokens === null || run.bestDeltaTokens === undefined ? "no measured delta" : `${formatCount(run.bestDeltaTokens)} tokens`}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
      <div className="optimize-steps">
        <div className="optimize-steps-head">
          {stepRows.length > 0 && (
            <p className="steps-summary">
              {verdicts.steps} steps · improved {verdicts.improved} · unchanged {verdicts.unchanged} · worse {verdicts.worse}{" "}
            </p>
          )}
          <button type="button" onClick={() => setStepsOpen(true)}>
            Steps…
          </button>
        </div>
        {measuredEvidence.length > 0 && (
          <ul className="sandbox-evidence">
            {measuredEvidence.map(([stage, detail]) => (
              <li key={stage}>
                <code>{stage}</code> <span>{stageWorkflowText(detail)}</span> · <span>{formatCount(detail.requests ?? 0)} requests</span>
                {detail.evidence?.changes && detail.evidence.changes.length > 0 && <span> · changes {detail.evidence.changes.join(", ")}</span>}
                {detail.evidence?.pullRequests && detail.evidence.pullRequests.length > 0 && (
                  <span>
                    {" "}
                    · PR #{detail.evidence.pullRequests[0]!.number} {detail.evidence.pullRequests[0]!.title}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        {stepRows.length > 0 && (
          <div className="table-wrap">
            <table className="optimize-steps-table">
              <thead>
                <tr>
                  <th>Step</th>
                  <th>Total</th>
                  <th>Delta</th>
                  <th>Verdict</th>
                  <th>Requests</th>
                  <th>Workflow</th>
                </tr>
              </thead>
              <tbody>
                {stepRows.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <code>{row.id}</code>
                      {row.title && row.title !== row.id && <span className="step-title">{row.title}</span>}
                    </td>
                    <td>{formatCount(row.total)}</td>
                    <td>
                      {row.delta === null ? "—" : formatCount(row.delta)}
                      {row.measured && <span className="muted"> measured</span>}
                    </td>
                    <td>{verdictText(row.verdict)}</td>
                    <td>{stageDetails.get(row.id)?.requests === null || stageDetails.get(row.id)?.requests === undefined ? "—" : formatCount(stageDetails.get(row.id)?.requests)}</td>
                    <td>{stageWorkflowText(stageDetails.get(row.id))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {audit && (
        <>
          <div className="table-wrap">
            <table className="optimize-blocks">
              <thead>
                <tr>
                  <th>Block</th>
                  <th>Chars</th>
                  <th>Tokens</th>
                  <th>Owner</th>
                </tr>
              </thead>
              <tbody>
                {audit.blocks.map((block) => (
                  <tr key={block.id}>
                    <td>
                      <code>{block.id}</code>
                      <code className="block-file">{block.file}</code>
                    </td>
                    <td>{formatCount(block.chars)}</td>
                    <td>{formatCount(block.tokens)}</td>
                    <td className="muted">{block.owner}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {audit.findings.length > 0 && (
            <ul className="optimize-findings">
              {audit.findings.map((finding, index) => (
                <li key={`${finding.rule}:${finding.file}:${index}`}>
                  <span className="finding-head">
                    <code>{finding.rule}</code> <span className="finding-severity">{finding.severity}</span> <code>{finding.file}</code>
                  </span>
                  <p>{finding.detail}</p>
                  <span className="muted">-{formatCount(finding.estTokens)} tokens</span>
                </li>
              ))}
            </ul>
          )}
          <p className="muted">unmeasured: {audit.unmeasured.join(", ") || "none"}</p>
          {audit.comparison && (
            <div className="optimize-comparison">
              <p>
                {formatCount(audit.comparison.beforeTokens)} → {formatCount(audit.comparison.afterTokens)} tokens · saved {formatCount(audit.comparison.savedTokens)} (
                {audit.comparison.savedPercent}%)
              </p>
              {!audit.comparison.improved && (
                <p className="muted">The token total did not change because placement, permission and MCP fixes keep the same tokens.</p>
              )}
            </div>
          )}
          {audit.upstream && <p className="optimize-upstream">upstream: {audit.upstream}</p>}
          {audit.runId && <p className="muted">Measured by run {audit.runId}.</p>}
        </>
      )}
      {stepsOpen && audit && historyLoaded && (
        <StepsDialog title={`${workflow} measurement steps`} steps={baseStepRows} measured={measured} details={stageDetails} onClose={() => setStepsOpen(false)} onApprove={approveStep} />
      )}
      {consentPrompt && (
        <Modal title="Analyse the OpenCode requests" onClose={() => setConsentPrompt(null)}>
          <p>The analysis sends one captured request through the project setup inside Docker image {consentPrompt.commands.image ?? "the pinned image"}.</p>
          <ul className="consent-commands">
            <li>
              MCP server command: <code>{consentPrompt.commands.mcpServer ?? "none"}</code>
            </li>
            <li>
              Plugin package: <code>{consentPrompt.commands.plugin ?? "none"}</code>
            </li>
          </ul>
          <p>
            Consent fingerprint: <code>{consentPrompt.fingerprint}</code>
          </p>
          <footer className="steps-footer">
            <button type="button" disabled={startingAnalysis} onClick={() => void confirmAnalysis(consentPrompt)}>
              Start analysis
            </button>
          </footer>
        </Modal>
      )}
    </section>
  );
};
