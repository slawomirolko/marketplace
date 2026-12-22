export interface FactoryProgressProps {
  runId: string;
  status: string | null;
  step: string | null;
  fallback: string | null;
}

export const FactoryProgress = ({ runId, status, step, fallback }: FactoryProgressProps) => (
  <section className="factory-progress" role="region" aria-label="Factory progress">
    <h2>Factory progress</h2>
    {fallback && <p className="warn">{fallback}</p>}
    <p>{step ? `Step: ${step}` : "No Factory step is running."}</p>
    <p className="muted">
      Run {runId} · {status ?? "unknown"}
    </p>
  </section>
);
