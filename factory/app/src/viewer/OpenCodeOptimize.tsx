import { useEffect, useState } from "react";
import { API, getJson, messageOf, postAction } from "../api.ts";
import type { OpenCodeAudit, Workflow } from "../types.ts";

export const OPTIMIZER_WORKFLOW = "olko-opencode-cache-optimizer";

export const optimizerAvailable = (workflows: Workflow[], projects: string[]): boolean =>
  projects.length > 0 && workflows.some((candidate) => candidate.name === OPTIMIZER_WORKFLOW);

const POLL_WINDOW_MS = 30 * 60 * 1000;

const COUNT_FORMAT = new Intl.NumberFormat("en-US");

const formatCount = (value: number): string => COUNT_FORMAT.format(value);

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
  const [audit, setAudit] = useState<OpenCodeAudit | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [awaitingRunId, setAwaitingRunId] = useState<string | null>(null);
  const [polls, setPolls] = useState(0);
  const maxPolls = Math.ceil(POLL_WINDOW_MS / liveRefreshMs);
  const project = projects.includes(chosenProject) ? chosenProject : projects[0] ?? "";

  useEffect(() => {
    if (!project) {
      return;
    }
    let live = true;
    setFetchError(null);
    getJson<OpenCodeAudit>(`/opencode-audit?projectId=${encodeURIComponent(project)}&workflow=${encodeURIComponent(workflow)}`)
      .then((result) => {
        if (!live) {
          return;
        }
        setAudit(result);
        setAwaitingRunId((current) => (current !== null && result.runId === current ? null : current));
      })
      .catch((loadError: unknown) => {
        if (!live) {
          return;
        }
        setAudit(null);
        setFetchError(messageOf(loadError));
      });
    return () => {
      live = false;
    };
  }, [project, workflow, refreshKey]);

  useEffect(() => {
    if (!awaitingRunId || polls >= maxPolls) {
      return;
    }
    const timer = setTimeout(() => {
      setPolls((count) => count + 1);
      setRefreshKey((key) => key + 1);
    }, liveRefreshMs);
    return () => clearTimeout(timer);
  }, [awaitingRunId, polls, liveRefreshMs]);

  const stalled = awaitingRunId !== null && polls >= maxPolls;

  const start = async (): Promise<void> => {
    setStarting(true);
    setStartError(null);
    try {
      const started = await postAction<RunStart>(`${API}/workflows/run`, "run-workflow", {
        workflow: OPTIMIZER_WORKFLOW,
        goal: `Optimize the OpenCode prefix of ${project} for ${workflow}`,
        projectId: project,
        input: { workflow },
      });
      setAwaitingRunId(started.runId);
      setPolls(0);
      setRefreshKey((key) => key + 1);
    } catch (runError) {
      setStartError(messageOf(runError));
    } finally {
      setStarting(false);
    }
  };

  if (!project) {
    return <p className="muted">Register a project to measure the OpenCode prefix it loads on every request.</p>;
  }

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
          <button type="button" onClick={() => setRefreshKey((key) => key + 1)}>
            Retry
          </button>
        </div>
      )}
      {audit && (
        <>
          <p className="optimize-total">
            <strong>{formatCount(audit.total)} tokens</strong> <span className="muted">estimated</span>
          </p>
          <div className="table-wrap">
            <table className="optimize-blocks">
              <thead>
                <tr>
                  <th>Block</th>
                  <th>File</th>
                  <th>Chars</th>
                  <th>Tokens</th>
                  <th>Owner</th>
                </tr>
              </thead>
              <tbody>
                {audit.blocks.map((block) => (
                  <tr key={block.id}>
                    <td>
                      <code>{block.id}</code>
                    </td>
                    <td>
                      <code>{block.file}</code>
                    </td>
                    <td>{formatCount(block.chars)}</td>
                    <td>{formatCount(block.tokens)}</td>
                    <td className="muted">{block.owner}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {audit.findings.length > 0 && (
            <ul className="optimize-findings">
              {audit.findings.map((finding, index) => (
                <li key={`${finding.rule}:${finding.file}:${index}`}>
                  <span className="finding-head">
                    <code>{finding.rule}</code> <span className="finding-severity">{finding.severity}</span> <code>{finding.file}</code>
                  </span>
                  <p>{finding.detail}</p>
                  <span className="muted">-{formatCount(finding.estTokens)} tokens</span>
                </li>
              ))}
            </ul>
          )}
          <p className="muted">unmeasured: {audit.unmeasured.join(", ") || "none"}</p>
          <div className="optimize-actions">
            <button type="button" disabled={starting} onClick={() => void start()}>
              {starting ? "Starting…" : "Run optimization"}
            </button>
          </div>
          {startError && (
            <div className="optimize-note">
              <p className="error" role="alert">
                {startError}
              </p>
              <button type="button" onClick={() => void start()}>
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
          {audit.comparison && (
            <div className="optimize-comparison">
              <p>
                {formatCount(audit.comparison.beforeTokens)} → {formatCount(audit.comparison.afterTokens)} tokens · saved {formatCount(audit.comparison.savedTokens)} ({audit.comparison.savedPercent}%)
              </p>
              {!audit.comparison.improved && <p className="muted">The optimization found no saving.</p>}
            </div>
          )}
          {audit.upstream && <p className="optimize-upstream">upstream: {audit.upstream}</p>}
          {audit.runId && <p className="muted">Measured by run {audit.runId}.</p>}
        </>
      )}
    </section>
  );
};
