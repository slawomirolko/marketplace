import { useCallback, useEffect, useRef, useState } from "react";
import { API, getJson, messageOf, postAction } from "../api.ts";
import type { AgentStepsResponse, AnalysisConsent, AnalysisHistory, AnalysisRun } from "../types.ts";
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
  verdictCounts,
  withMeasuredStages,
} from "./analysis.ts";
import type { StepRow } from "./analysis.ts";
import { OpenCodeAnalysisPanel } from "./OpenCodeAnalysisPanel.tsx";
import { OpenCodeAuditDetails } from "./OpenCodeAuditDetails.tsx";
import { OpenCodeAuditSummary } from "./OpenCodeAuditSummary.tsx";
import { OpenCodeConsentDialog } from "./OpenCodeConsentDialog.tsx";
import { OpenCodeStepsPanel } from "./OpenCodeStepsPanel.tsx";
import { StepsDialog } from "./StepsDialog.tsx";
import { useOpenCodeAudit } from "./useOpenCodeAudit.ts";

export { OPTIMIZER_WORKFLOW, optimizerAvailable } from "./optimizer.ts";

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

  const project = projects.includes(chosenProject) ? chosenProject : projects[0] ?? "";
  const { audit, fetchError, startError, starting, awaitingRunId, stalled, refresh, start } = useOpenCodeAudit(project, workflow, liveRefreshMs);

  useEffect(() => {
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
    refresh();
    return normalizeSteps(response.steps);
  };

  if (!project) {
    return <p className="muted">Register a project to measure the OpenCode prefix it loads on every request.</p>;
  }

  const baseStepRows = normalizeSteps(audit?.steps);
  const measured = measuredStages(history);
  const stageDetails = measuredStageDetails(history);
  const measuredEvidence = [...stageDetails.entries()].filter(
    ([, detail]) => detail.status === "completed" && (detail.sandbox?.workflowStatus != null || detail.sandbox?.requests != null || detail.sandbox?.checksPassed != null),
  );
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
          <button type="button" onClick={refresh}>
            Retry
          </button>
        </div>
      )}
      {audit && (
        <OpenCodeAuditSummary
          audit={audit}
          starting={starting}
          startError={startError}
          awaitingRunId={awaitingRunId}
          stalled={stalled}
          onStart={() => void start()}
        />
      )}
      <OpenCodeAnalysisPanel
        analysisError={analysisError}
        running={running}
        stage={stage}
        lastRun={lastRun}
        historyRuns={historyRuns}
        startingAnalysis={startingAnalysis}
        stopping={stopping}
        onStart={() => void beginAnalysis()}
        onStop={() => void stopAnalysis()}
      />
      <OpenCodeStepsPanel stepRows={stepRows} verdicts={verdicts} details={stageDetails} evidence={measuredEvidence} onOpenSteps={() => setStepsOpen(true)} />
      {audit && <OpenCodeAuditDetails audit={audit} />}
      {stepsOpen && audit && historyLoaded && (
        <StepsDialog title={`${workflow} measurement steps`} steps={baseStepRows} measured={measured} details={stageDetails} onClose={() => setStepsOpen(false)} onApprove={approveStep} />
      )}
      {consentPrompt && (
        <OpenCodeConsentDialog
          consentPrompt={consentPrompt}
          startingAnalysis={startingAnalysis}
          onClose={() => setConsentPrompt(null)}
          onConfirm={confirmAnalysis}
        />
      )}
    </section>
  );
};
