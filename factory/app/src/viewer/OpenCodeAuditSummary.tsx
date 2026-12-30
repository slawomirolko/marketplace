import { formatCount } from "../format.ts";
import type { OpenCodeAudit } from "../types.ts";

export interface OpenCodeAuditSummaryProps {
  audit: OpenCodeAudit;
  starting: boolean;
  startError: string | null;
  awaitingRunId: string | null;
  stalled: boolean;
  onStart: () => void;
}

export const OpenCodeAuditSummary = ({ audit, starting, startError, awaitingRunId, stalled, onStart }: OpenCodeAuditSummaryProps) => (
  <>
    <p className="optimize-total">
      <strong>{formatCount(audit.total)} tokens</strong> estimated · fixed {formatCount(audit.fixedTokens)} · memory {formatCount(audit.memoryTokens)} · on-demand{" "}
      {formatCount(audit.onDemandTokens)}
    </p>
    <div className="optimize-actions">
      <button type="button" disabled={starting} onClick={onStart}>
        {starting ? "Starting…" : "Run optimization"}
      </button>
    </div>
    {startError && (
      <div className="optimize-note">
        <p className="error" role="alert">
          {startError}
        </p>
        <button type="button" onClick={onStart}>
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
);
