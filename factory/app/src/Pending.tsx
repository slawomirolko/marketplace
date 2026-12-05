import { useCallback, useEffect, useState } from "react";
import { API, LIVE_REFRESH_MS, messageOf, postAction, requestJson } from "./api.ts";
import { ItemChoice } from "./ItemChoice.tsx";
import { Markdown } from "./markdown.tsx";
import { splitQuestion } from "./question-text.ts";
import type { PendingDecision } from "./types.ts";

function countLines(text: string): number {
  return text.split("\n").filter((line) => line.trim() !== "").length;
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

/** Questions of runs the viewer process owns (for example runs started by a watch), with one button per allowed answer. */
export function PendingDecisions({ onOpenRun }: { onOpenRun: (runId: string) => void }) {
  const [pending, setPending] = useState<PendingDecision[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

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
      } catch (answerError) {
        setError(messageOf(answerError));
      } finally {
        setBusy(null);
      }
    },
    [],
  );

  if (pending.length === 0 && !error && !loadError) {
    return null;
  }
  return (
    <section className="pending" aria-label="Waiting for your decision">
      <h2>Waiting for your decision ({pending.length})</h2>
      {loadError && <p className="pending-error">{loadError}</p>}
      {error && <p className="pending-error">{error}</p>}
      <ul>
        {pending.map((item) => {
          const { ask, context, details } = splitQuestion(item.text);
          return (
            <li key={`${item.runId}:${item.questionId}`} className="pending-item">
              <div className="pending-head">
                <strong>{item.goal}</strong>{" "}
                <button type="button" className="link" data-testid={`pending-run-${item.runId}`} onClick={() => onOpenRun(item.runId)}>
                  {item.runId}
                </button>
              </div>
              {details !== null && context !== null && <Markdown className="question-context" text={context} />}
              <Markdown className={details === null ? "question-text" : "question-ask"} text={ask} />
              {item.multiple && item.items ? (
                <ItemChoice key={`${item.runId}:${item.questionId}`} items={item.items} busy={busy === item.runId} onAnswer={(choice) => void answer(item, choice)} />
              ) : item.allowed.length > 0 ? (
                <div className="pending-actions">
                  {item.allowed.map((choice) => (
                    <button key={choice} type="button" data-testid={`pending-answer-${item.runId}-${choice}`} disabled={busy === item.runId} onClick={() => void answer(item, choice)}>
                      {choice}
                    </button>
                  ))}
                </div>
              ) : (
                <FreeTextAnswer key={`${item.runId}:${item.questionId}`} item={item} busy={busy === item.runId} onAnswer={(choice) => void answer(item, choice)} />
              )}
              {details !== null && (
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
