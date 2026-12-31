import { formatCount } from "../format.ts";
import type { AnalysisStage } from "../types.ts";
import { stageRequestsText, stageWorkflowText, verdictText } from "./analysis.ts";
import type { StepRow, VerdictCounts } from "./analysis.ts";

export interface OpenCodeStepsPanelProps {
  stepRows: StepRow[];
  verdicts: VerdictCounts;
  details: Map<string, AnalysisStage>;
  evidence: [string, AnalysisStage][];
  onOpenSteps: () => void;
}

export const OpenCodeStepsPanel = ({ stepRows, verdicts, details, evidence, onOpenSteps }: OpenCodeStepsPanelProps) => (
  <div className="optimize-steps">
    <div className="optimize-steps-head">
      {stepRows.length > 0 && (
        <p className="steps-summary">
          {verdicts.steps} steps · improved {verdicts.improved} · unchanged {verdicts.unchanged} · worse {verdicts.worse}{" "}
        </p>
      )}
      <button type="button" onClick={onOpenSteps}>
        Steps…
      </button>
    </div>
    {evidence.length > 0 && (
      <ul className="sandbox-evidence" aria-label="Sandbox evidence">
        {evidence.map(([stage, detail]) => (
          <li key={stage}>
            <code>{stage}</code> <span>{stageWorkflowText(detail)}</span> · <span>{formatCount(detail.sandbox?.requests ?? 0)} requests</span>
            {detail.sandbox?.evidence?.changes && detail.sandbox.evidence.changes.length > 0 && <span> · changes {detail.sandbox.evidence.changes.join(", ")}</span>}
            {detail.sandbox?.evidence?.pullRequests && detail.sandbox.evidence.pullRequests.length > 0 && (
              <span>
                {" "}
                · PR #{detail.sandbox.evidence.pullRequests[0]!.number} {detail.sandbox.evidence.pullRequests[0]!.title}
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
                <td>{stageRequestsText(details.get(row.id))}</td>
                <td>{stageWorkflowText(details.get(row.id))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
  </div>
);
