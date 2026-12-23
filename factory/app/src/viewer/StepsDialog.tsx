import { useState } from "react";
import { messageOf } from "../api.ts";
import { formatCount } from "../format.ts";
import type { AnalysisStage } from "../types.ts";
import type { StepRow } from "./analysis.ts";
import { stageWorkflowText, stateCounts, verdictCounts, verdictOfDelta, verdictText } from "./analysis.ts";
import { Modal } from "./Modal.tsx";

export interface StepsDialogProps {
  title: string;
  steps: StepRow[];
  measured: Map<string, number | null>;
  details?: Map<string, AnalysisStage>;
  onClose: () => void;
  onApprove: (step: StepRow) => Promise<StepRow[]>;
}

export const StepsDialog = ({ title, steps, measured, details, onClose, onApprove }: StepsDialogProps) => {
  const [rows, setRows] = useState<StepRow[]>(steps);
  const [selected, setSelected] = useState<string[]>([]);
  const [approved, setApproved] = useState<string[]>([]);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const display = rows.map((row) => (approved.includes(row.id) ? { ...row, state: "approved" } : row));
  const verdictOf = (row: StepRow): string | null => {
    const delta = measured.get(row.id);
    return delta === undefined || delta === null ? row.verdict : verdictOfDelta(delta);
  };
  const verdicts = verdictCounts(display.map((row) => ({ ...row, verdict: verdictOf(row) })));
  const states = stateCounts(display);

  const toggle = (id: string): void => {
    setSelected((current) => (current.includes(id) ? current.filter((candidate) => candidate !== id) : [...current, id]));
  };

  const apply = async (): Promise<void> => {
    if (selected.length === 0) {
      return;
    }
    setApplying(true);
    setError(null);
    try {
      let next = rows;
      const done: string[] = [];
      for (const id of selected) {
        const row = next.find((candidate) => candidate.id === id) ?? display.find((candidate) => candidate.id === id);
        if (!row) {
          continue;
        }
        next = await onApprove(row);
        done.push(id);
      }
      setRows(next);
      setApproved((current) => [...new Set([...current, ...done])]);
      setSelected([]);
    } catch (approveError) {
      setError(messageOf(approveError));
    } finally {
      setApplying(false);
    }
  };

  return (
    <Modal title={title} onClose={onClose}>
      <p className="steps-summary">
        {verdicts.steps} steps · improved {verdicts.improved} · unchanged {verdicts.unchanged} · worse {verdicts.worse}{" "}
      </p>
      <p className="muted">
        {states.applied} applied · {states.approved} approved · {states.suggested} suggested · {states.notApplicable} not applicable
      </p>
      <div className="table-wrap">
        <table className="steps-table">
          <thead>
            <tr>
              <th>Select</th>
              <th>Step</th>
              <th>Total</th>
              <th>Delta</th>
              <th>Verdict</th>
              <th>Requests</th>
              <th>Workflow</th>
              <th>State</th>
              <th>Test</th>
            </tr>
          </thead>
          <tbody>
            {display.map((row) => (
              <tr key={row.id}>
                <td>
                  <input
                    type="checkbox"
                    aria-label={`select ${row.id}`}
                    disabled={row.state !== "suggested" || applying}
                    checked={selected.includes(row.id)}
                    onChange={() => toggle(row.id)}
                  />
                </td>
                <td>
                  <code>{row.id}</code>
                  {row.title && row.title !== row.id && <span className="step-title">{row.title}</span>}
                </td>
                <td>{formatCount(row.total)}</td>
                <td>
                  {row.delta === null ? (
                    <div>—</div>
                  ) : (
                    <div>
                      {formatCount(row.delta)} <span className="muted">est (workflow total)</span>
                    </div>
                  )}
                  {measured.has(row.id) && (
                    <div>
                      {formatCount(measured.get(row.id) ?? null)} <span className="muted">measured (captured request)</span>
                    </div>
                  )}
                </td>
                <td>
                  {verdictText(verdictOf(row))}
                  {measured.get(row.id) !== null && measured.get(row.id) !== undefined && <span className="muted"> measured</span>}
                </td>
                <td>{details?.get(row.id)?.requests === null || details?.get(row.id)?.requests === undefined ? "—" : formatCount(details.get(row.id)?.requests)}</td>
                <td>{stageWorkflowText(details?.get(row.id))}</td>
                <td>
                  {row.state}
                  {row.state === "suggested" && <span className="spinner" aria-label="suggested, waiting" />}
                </td>
                <td className="muted">{row.test ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <footer className="steps-footer">
        <button type="button" disabled={applying || selected.length === 0} onClick={() => void apply()}>
          Apply selected
        </button>
      </footer>
    </Modal>
  );
};
