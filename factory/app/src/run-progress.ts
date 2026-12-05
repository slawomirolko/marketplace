import type { RunData, Workflow } from "./types.ts";

/** The step the run works on now: the last node it started and did not finish yet. */
export function activeNode(run: RunData): { node: string; since: string } | null {
  const events = run.events ?? [];
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type !== "node_started" || !event.node) continue;
    const finished = events.slice(index + 1).some((later) => later.type === "node_completed" && later.node === event.node && later.visit === event.visit);
    if (!finished) return { node: event.node.split("/").pop() ?? event.node, since: event.at };
  }
  const working = run.pendingWorkItems?.[0]?.nodePath;
  return working ? { node: working.split("/").pop() ?? working, since: "" } : null;
}

/** The step's own words, cut at the first sentence: one line for a status card. */
export function stepTitle(spec: Workflow | null | undefined, node: string | null): string | null {
  if (!node) return null;
  const found = spec?.nodes?.find((candidate) => candidate.id === node);
  const text = found?.description?.trim();
  if (!text) return null;
  const sentence = text.split(/(?<=\.)\s/)[0] ?? text;
  return sentence.length > 160 ? `${sentence.slice(0, 159).trimEnd()}…` : sentence;
}
