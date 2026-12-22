export interface FactoryProgressProps {
  runId: string;
  status: string | null;
  /** The Factory step running now, from the stream (or the polling fallback). */
  step: string | null;
  /** The stream fallback note once the view polls instead; null while the stream carries the run. */
  fallback: string | null;
}

/** The Factory side of the attached session: its run's current step, apart from the session activity region. */
export function FactoryProgress({ runId, status, step, fallback }: FactoryProgressProps) {
  return (
    <section className="factory-progress" role="region" aria-label="Factory progress">
      <h2>Factory progress</h2>
      {fallback && <p className="warn">{fallback}</p>}
      <p>{step ? `Step: ${step}` : "No Factory step is running."}</p>
      <p className="muted">
        Run {runId} · {status ?? "unknown"}
      </p>
    </section>
  );
}
