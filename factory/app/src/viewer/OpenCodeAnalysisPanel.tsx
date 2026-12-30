import { formatCount, formatDateTime } from "../format.ts";
import type { AnalysisRun, AnalysisStage } from "../types.ts";
import { runIdOf } from "./analysis.ts";

export interface OpenCodeAnalysisPanelProps {
  analysisError: string | null;
  running: boolean;
  stage: AnalysisStage | null;
  lastRun: AnalysisRun | null;
  historyRuns: AnalysisRun[];
  startingAnalysis: boolean;
  stopping: boolean;
  onStart: () => void;
  onStop: () => void;
}

export const OpenCodeAnalysisPanel = ({
  analysisError,
  running,
  stage,
  lastRun,
  historyRuns,
  startingAnalysis,
  stopping,
  onStart,
  onStop,
}: OpenCodeAnalysisPanelProps) => (
  <section className="analysis">
    <h2>Analysis</h2>
    <div className="analysis-actions">
      <button type="button" disabled={startingAnalysis || running} onClick={onStart}>
        Start analysis
      </button>
      {running && (
        <button type="button" disabled={stopping} onClick={onStop}>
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
);
