import { formatCount } from "../format.ts";
import { verdictText } from "./analysis.ts";
import type { StepRow, VerdictCounts } from "./analysis.ts";

export interface OpenCodeStepsPanelProps {
  stepRows: StepRow[];
  verdicts: VerdictCounts;
  onOpenSteps: () => void;
}

export const OpenCodeStepsPanel = ({ stepRows, verdicts, onOpenSteps }: OpenCodeStepsPanelProps) => (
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
    {stepRows.length > 0 && (
      <div className="table-wrap">
        <table className="optimize-steps-table">
          <thead>
            <tr>
              <th>Step</th>
              <th>Total</th>
              <th>Delta</th>
              <th>Verdict</th>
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
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
  </div>
);
