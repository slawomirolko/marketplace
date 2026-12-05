import { useCallback, useEffect, useRef, useState } from "react";
import { API, LIVE_REFRESH_MS, getJson, messageOf, postAction, requestJson } from "./api.ts";
import { choiceHints } from "./choice-hints.ts";
import { ItemChoice } from "./ItemChoice.tsx";
import { Markdown } from "./markdown.tsx";
import { splitQuestion } from "./question-text.ts";
import { Rounds } from "./Rounds.tsx";
import { syncRounds } from "./rounds.ts";
import { activeNode, stepTitle } from "./run-progress.ts";
import type { PendingDecision, RunData, RunDetail, Workflow } from "./types.ts";

function countLines(text: string): number {
  return text.split("\n").filter((line) => line.trim() !== "").length;
}

/** The spec node that asked the pending question: the run keeps it on the last needs_input event. */
function questionNode(run: RunData): string | null {
  const id = run.pendingQuestion?.id;
  const event = [...(run.events ?? [])]
    .reverse()
    .find((candidate) => candidate.type === "needs_input" && (!id || candidate.questionId === id));
  const node = event?.node ?? run.pendingQuestion?.node;
  return node ? (node.split("/").pop() ?? node) : null;
}

/** A free-text question: the answer field starts with the suggested value, which the person accepts or edits. */
function FreeTextAnswer({ item, busy, onAnswer }: { item: PendingDecision; busy: boolean; onAnswer: (answer: string) => void }) {
  const [text, setText] = useState(item.default ?? "");
  return (
    <div className="pending-free-text">
      <textarea aria-label="Your answer" data-testid={`pending-text-${item.runId}`} value={text} rows={6} onChange={(event) => setText(event.target.value)} />
      <div className="pending-actions">
        <button type="button" data-testid={`pending-answer-${item.runId}`} disabled={busy || text.trim() === ""} onClick={() => onAnswer(text.trim())}>
          Answer
        </button>
        <button type="button" className="link" disabled={busy || text === (item.default ?? "")} onClick={() => setText(item.default ?? "")}>
          Restore the suggestion
        </button>
      </div>
    </div>
  );
}

interface FollowedAnswer {
  runId: string;
  goal: string;
  workflow: string;
  choice: string;
}

/** A run that was just answered: what it works on now, so the panel does not go blank until the next question. */
function FollowedRun({ followed, run, spec, onOpen, onHide }: { followed: FollowedAnswer; run: RunData | null; spec: Workflow | null; onOpen: () => void; onHide: () => void }) {
  const step = run ? activeNode(run) : null;
  const title = stepTitle(spec, step?.node ?? null) ?? step?.node ?? null;
  const waiting = run?.status === "waiting_for_user";
  const ended = run ? ["done", "failed", "stopped"].includes(run.status) : false;
  return (
    <div className="pending-follow" data-testid={`pending-follow-${followed.runId}`}>
      <div className="pending-head">
        <strong>{followed.goal}</strong>{" "}
        <button type="button" className="link" onClick={onOpen}>
          {followed.runId}
        </button>
      </div>
      <p className="pending-follow-answer">
        You answered <strong>{followed.choice}</strong>.
      </p>
      {!run ? (
        <p className="muted">Reading the run…</p>
      ) : ended ? (
        <p className={`pending-follow-status status-${run.status}`}>The run finished: {run.status}.</p>
      ) : waiting ? (
        <p className="pending-follow-status">The run asks you again; its next question is on the way.</p>
      ) : (
        <p className="pending-follow-status">
          <span className="spinner" aria-hidden="true" /> Working on <strong>{step?.node ?? "the run"}</strong>
          {title ? ` — ${title}` : "."}
        </p>
      )}
      <div className="pending-follow-actions">
        <button type="button" className="link" onClick={onOpen}>
          Open the run
        </button>
        <button type="button" className="link" onClick={onHide}>
          Hide
        </button>
      </div>
    </div>
  );
}

/** Questions of runs the viewer process owns (for example runs started by a watch), with one button per allowed answer. */
export function PendingDecisions({ onOpenRun }: { onOpenRun: (runId: string) => void }) {
  const [pending, setPending] = useState<PendingDecision[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [runs, setRuns] = useState<Record<string, RunData>>({});
  const [workflows, setWorkflows] = useState<Workflow[] | null>(null);
  const workflowsAsked = useRef(false);
  const [followed, setFollowed] = useState<FollowedAnswer | null>(null);
  const [followRun, setFollowRun] = useState<RunData | null>(null);

  const load = useCallback(() => {
    requestJson<PendingDecision[]>(`${API}/pending`, "/pending")
      .then((decisions) => {
        setPending(decisions);
        setLoadError(null);
      })
      .catch((failure: unknown) => setLoadError(`Could not load the pending decisions: ${messageOf(failure)}`));
  }, []);

  useEffect(() => {
    load();
    const id = setInterval(load, LIVE_REFRESH_MS);
    return () => clearInterval(id);
  }, [load]);

  /** The report of a long question and the choice wording need the run (its rounds) and the workflow (its edges). */
  useEffect(() => {
    for (const item of pending) {
      if (runs[item.runId] || splitQuestion(item.text).details === null) continue;
      getJson<RunDetail>(`/runs/${encodeURIComponent(item.runId)}`)
        .then((detail) => setRuns((current) => (current[item.runId] ? current : { ...current, [item.runId]: detail.run })))
        .catch(() => undefined);
    }
  }, [pending, runs]);

  useEffect(() => {
    const wanted = followed !== null || pending.some((item) => splitQuestion(item.text).details !== null);
    if (!wanted || workflowsAsked.current) return;
    workflowsAsked.current = true;
    getJson<Workflow[]>("/workflows")
      .then((specs) => setWorkflows(specs))
      .catch(() => {
        workflowsAsked.current = false;
      });
  }, [pending, followed]);

  useEffect(() => {
    if (!followed) return;
    let cancelled = false;
    const tick = () =>
      getJson<RunDetail>(`/runs/${encodeURIComponent(followed.runId)}`)
        .then((detail) => {
          if (!cancelled) setFollowRun(detail.run);
        })
        .catch(() => undefined);
    tick();
    const id = setInterval(tick, LIVE_REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [followed]);

  useEffect(() => {
    if (followed && pending.some((item) => item.runId === followed.runId)) {
      setFollowed(null);
    }
  }, [pending, followed]);

  const answer = useCallback(
    async (item: PendingDecision, choice: string) => {
      setBusy(item.runId);
      setError(null);
      try {
        const query = new URLSearchParams({ question: item.questionId, answer: choice });
        const body = await postAction<unknown>(`${API}/runs/${encodeURIComponent(item.runId)}/answer?${query.toString()}`, "answer");
        if (!Array.isArray(body)) {
          throw new Error("answer failed: the server did not return the pending list");
        }
        setPending(body as PendingDecision[]);
        setRuns((current) => {
          const { [item.runId]: _answered, ...rest } = current;
          return rest;
        });
        setFollowRun(null);
        setFollowed({ runId: item.runId, goal: item.goal, workflow: item.workflow, choice });
      } catch (answerError) {
        setError(messageOf(answerError));
      } finally {
        setBusy(null);
      }
    },
    [],
  );

  const followedIsAsked = followed !== null && pending.some((item) => item.runId === followed.runId);
  if (pending.length === 0 && !followed && !error && !loadError) {
    return null;
  }
  return (
    <section className="pending" aria-label="Waiting for your decision">
      <h2>{pending.length > 0 ? `Waiting for your decision (${pending.length})` : "Your answer was sent"}</h2>
      {loadError && <p className="pending-error">{loadError}</p>}
      {error && <p className="pending-error">{error}</p>}
      {followed && !followedIsAsked && (
        <FollowedRun
          followed={followed}
          run={followRun}
          spec={workflows?.find((workflow) => workflow.name === followed.workflow) ?? null}
          onOpen={() => onOpenRun(followed.runId)}
          onHide={() => setFollowed(null)}
        />
      )}
      <ul>
        {pending.map((item) => {
          const { ask, context, details } = splitQuestion(item.text);
          const run = runs[item.runId] ?? null;
          const rounds = run ? syncRounds(run.ledger) : [];
          const spec = workflows?.find((workflow) => workflow.name === item.workflow) ?? null;
          const hints = item.allowed.length > 0 ? choiceHints(ask, item.allowed, spec, run ? questionNode(run) : null) : {};
          const hinted = item.allowed.filter((choice) => hints[choice]);
          return (
            <li key={`${item.runId}:${item.questionId}`} className="pending-item">
              <div className="pending-head">
                <strong>{item.goal}</strong>{" "}
                <button type="button" className="link" data-testid={`pending-run-${item.runId}`} onClick={() => onOpenRun(item.runId)}>
                  {item.runId}
                </button>
              </div>
              {details !== null && context !== null && <Markdown className="question-context" text={context} />}
              {rounds.length > 1 && <Rounds rounds={rounds} />}
              <Markdown className={details === null ? "question-text" : "question-ask"} text={ask} />
              {item.multiple && item.items ? (
                <ItemChoice key={`${item.runId}:${item.questionId}`} items={item.items} busy={busy === item.runId} onAnswer={(choice) => void answer(item, choice)} />
              ) : item.allowed.length > 0 ? (
                hinted.length > 0 ? (
                  <ul className="answer-choices">
                    {item.allowed.map((choice) => (
                      <li key={choice} className="answer-choice">
                        <button type="button" data-testid={`pending-answer-${item.runId}-${choice}`} disabled={busy === item.runId} onClick={() => void answer(item, choice)}>
                          {choice}
                        </button>
                        {hints[choice] && <span className="choice-hint">{hints[choice]}</span>}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="pending-actions">
                    {item.allowed.map((choice) => (
                      <button key={choice} type="button" data-testid={`pending-answer-${item.runId}-${choice}`} disabled={busy === item.runId} onClick={() => void answer(item, choice)}>
                        {choice}
                      </button>
                    ))}
                  </div>
                )
              ) : (
                <FreeTextAnswer key={`${item.runId}:${item.questionId}`} item={item} busy={busy === item.runId} onAnswer={(choice) => void answer(item, choice)} />
              )}
              {details !== null && rounds.length < 2 && (
                <details className="question-details">
                  <summary>Report from the run ({countLines(details)} lines)</summary>
                  <Markdown className="question-text" text={details} />
                </details>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
