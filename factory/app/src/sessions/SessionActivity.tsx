import { formatDateTime } from "../format.ts";
import type { SessionMeasurementsView, SessionTool } from "../types.ts";
import { MeasurementTable } from "./MeasurementTable.tsx";

export interface SessionActivityProps {
  tool: SessionTool;
  sessionId: string;
  title: string;
  projectPath: string | null;
  model: string | null;
  state: string | null;
  measurements: SessionMeasurementsView | null;
  measurementsNote: string | null;
  diagnosing: boolean;
  onDiagnose: () => void;
  diagnoseNote: string | null;
}

/**
 * The attached session: what it is and its measurements. The Factory run it starts is shown apart, in the Factory
 * progress region, so what Codex/OpenCode is doing is never mixed with what the Factory is doing.
 */
export function SessionActivity({ tool, sessionId, title, projectPath, model, state, measurements, measurementsNote, diagnosing, onDiagnose, diagnoseNote }: SessionActivityProps) {
  return (
    <section className="session-activity" role="region" aria-label="Session activity">
      <h2>Session activity</h2>
      <p className="session-title">{title}</p>
      <p className="muted">
        {tool} · {sessionId} · {projectPath ?? "project unknown"} · {model ?? "model unknown"} · {state ?? "unknown"}
      </p>
      <p>
        <button type="button" disabled={diagnosing} title="Start the diagnostic workflow for this session: it reads this session's measurements and never calls a model" onClick={onDiagnose}>
          {diagnosing ? "Starting…" : "Run diagnosis"}
        </button>
      </p>
      {diagnoseNote && (
        <p className="muted" role="status">
          {diagnoseNote}
        </p>
      )}
      {measurements ? (
        <>
          <p className="muted">
            {measurements.summary.requests} {measurements.summary.requests === 1 ? "request" : "requests"} measured
            {measurements.summary.lastRequestAt ? `, last at ${formatDateTime(measurements.summary.lastRequestAt)}` : ""}
          </p>
          {measurements.records.length ? <MeasurementTable records={measurements.records} /> : <p className="muted">No measurement is available for this session yet.</p>}
        </>
      ) : (
        <p className="muted">{measurementsNote ?? "Loading measurements…"}</p>
      )}
    </section>
  );
}
