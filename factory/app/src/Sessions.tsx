import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { API, LIVE_REFRESH_MS, getJson, messageOf, postAction } from "./api.ts";
import { LIVE_STATUSES } from "./live.ts";
import { FactoryProgress } from "./sessions/FactoryProgress.tsx";
import { SessionActivity } from "./sessions/SessionActivity.tsx";
import { SessionTable, sessionKey } from "./sessions/SessionTable.tsx";
import { SessionToolSwitch } from "./sessions/SessionToolSwitch.tsx";
import { currentStepOf } from "./sessions/step.ts";
import { useRunStream } from "./sessions/useRunStream.ts";
import type { SessionAttachment, SessionCandidate, SessionDiagnoseRun, SessionMeasurementsView, SessionTool, SessionsView } from "./types.ts";

export interface SessionsProps {
  refreshMs?: number;
}

const sessionsPath = (tool: SessionTool): string => `/sessions?tool=${encodeURIComponent(tool)}`;

const measurementsPath = ({ tool, sessionId }: SessionAttachment): string => {
  const query = new URLSearchParams({ tool, session: sessionId });
  return `/sessions/measurements?${query.toString()}`;
};

export const Sessions = ({ refreshMs = LIVE_REFRESH_MS }: SessionsProps) => {
  const [tool, setTool] = useState<SessionTool>("opencode");
  const [view, setView] = useState<SessionsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attachment, setAttachment] = useState<SessionAttachment | null>(null);
  const [attaching, setAttaching] = useState<string | null>(null);
  const [actionNote, setActionNote] = useState<string | null>(null);
  const [measurements, setMeasurements] = useState<SessionMeasurementsView | null>(null);
  const [measurementsNote, setMeasurementsNote] = useState<string | null>(null);
  const [diagnosing, setDiagnosing] = useState(false);
  const [diagnose, setDiagnose] = useState<SessionDiagnoseRun | null>(null);
  const [diagnoseNote, setDiagnoseNote] = useState<string | null>(null);
  const attachRequest = useRef(0);
  const diagnoseRequest = useRef(0);

  useEffect(() => {
    let current = true;
    attachRequest.current += 1;
    diagnoseRequest.current += 1;
    setView(null);
    setError(null);
    setAttachment(null);
    setDiagnose(null);
    setDiagnoseNote(null);
    setActionNote(null);
    setAttaching(null);
    setDiagnosing(false);
    getJson<SessionsView>(sessionsPath(tool))
      .then((loaded) => {
        if (current) {
          setView(loaded);
          setAttachment(loaded.attachment);
        }
      })
      .catch((loadError: unknown) => {
        if (current) {
          setError(messageOf(loadError));
        }
      });
    return () => {
      current = false;
    };
  }, [tool]);

  useEffect(() => {
    diagnoseRequest.current += 1;
    setDiagnosing(false);
    setDiagnose(null);
    setDiagnoseNote(null);
    setMeasurements(null);
    setMeasurementsNote(null);
    if (!attachment) {
      return undefined;
    }
    let current = true;
    getJson<SessionMeasurementsView>(measurementsPath(attachment))
      .then((loaded) => {
        if (current) {
          setMeasurements(loaded);
        }
      })
      .catch((loadError: unknown) => {
        if (current) {
          setMeasurementsNote(`Could not load the measurements: ${messageOf(loadError)}`);
        }
      });
    return () => {
      current = false;
    };
  }, [attachment]);

  const attach = (candidate: SessionCandidate) => {
    const request = (attachRequest.current += 1);
    diagnoseRequest.current += 1;
    setAttaching(sessionKey(candidate.tool, candidate.sessionId));
    setActionNote(null);
    setDiagnosing(false);
    setDiagnose(null);
    setDiagnoseNote(null);
    void postAction<{ attachment: SessionAttachment }>(`${API}/sessions/attach`, "attach-session", { tool: candidate.tool, sessionId: candidate.sessionId })
      .then((result) => {
        if (request !== attachRequest.current) {
          return;
        }
        setAttachment(result.attachment);
        setView((previous) => (previous ? { ...previous, attachment: result.attachment } : previous));
      })
      .catch((attachError: unknown) => {
        if (request === attachRequest.current) {
          setActionNote(messageOf(attachError));
        }
      })
      .finally(() => {
        if (request === attachRequest.current) {
          setAttaching(null);
        }
      });
  };

  const runDiagnosis = () => {
    if (!attachment) {
      return;
    }
    const request = (diagnoseRequest.current += 1);
    setDiagnosing(true);
    setDiagnoseNote(null);
    setDiagnose(null);
    void postAction<SessionDiagnoseRun>(`${API}/sessions/diagnose`, "run-session-diagnose", { tool: attachment.tool, sessionId: attachment.sessionId })
      .then((started) => {
        if (request !== diagnoseRequest.current) {
          return;
        }
        setDiagnose(started);
        setDiagnoseNote(started.reused ? `The diagnostic run ${started.runId} was already running.` : `Started the diagnostic run ${started.runId}.`);
      })
      .catch((diagnoseError: unknown) => {
        if (request === diagnoseRequest.current) {
          setDiagnoseNote(messageOf(diagnoseError));
        }
      })
      .finally(() => {
        if (request === diagnoseRequest.current) {
          setDiagnosing(false);
        }
      });
  };

  const runId = diagnose?.runId ?? null;
  const { detail, events, fallback } = useRunStream(runId, refreshMs);
  const runStatus = detail?.run.status ?? diagnose?.status ?? null;
  const step = useMemo(() => (runStatus !== null && LIVE_STATUSES.includes(runStatus) ? currentStepOf(events) : null), [runStatus, events]);

  const attached = useMemo(() => {
    if (!attachment) {
      return null;
    }
    const listed = view?.candidates.find((candidate) => candidate.tool === attachment.tool && candidate.sessionId === attachment.sessionId);
    return listed ?? measurements?.summary ?? null;
  }, [view, attachment, measurements]);

  const changeTool = useCallback((next: SessionTool) => {
    setTool(next);
  }, []);

  return (
    <div className="sessions">
      <section className="session-list" aria-label="Detected sessions">
        <h2>Sessions</h2>
        <SessionToolSwitch tool={tool} onTool={changeTool} />
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {!error && !view && <p className="muted pad">Loading sessions…</p>}
        {!error && view && view.candidates.length === 0 && <p className="muted">{view.reason ?? "No session was detected for this tool."}</p>}
        {!error && view && view.candidates.length > 0 && <SessionTable candidates={view.candidates} attaching={attaching} onAttach={attach} />}
        {actionNote && (
          <p className="muted" role="status">
            {actionNote}
          </p>
        )}
      </section>
      {attachment ? (
        <SessionActivity
          tool={attachment.tool}
          sessionId={attachment.sessionId}
          title={attached?.title ?? attachment.sessionId}
          projectPath={attached?.projectPath ?? null}
          model={attached?.model ?? null}
          state={attached?.state ?? null}
          measurements={measurements}
          measurementsNote={measurementsNote}
          diagnosing={diagnosing}
          onDiagnose={runDiagnosis}
          diagnoseNote={diagnoseNote}
        />
      ) : (
        <p className="muted pad">Attach a session to see its activity.</p>
      )}
      {runId && <FactoryProgress runId={runId} status={runStatus} step={step} fallback={fallback} />}
    </div>
  );
};
