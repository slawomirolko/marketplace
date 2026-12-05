import type { Workflow } from "./types.ts";

function clauseOf(ask: string, choice: string): string | null {
  const line = ask
    .split("\n")
    .map((part) => part.trim())
    .filter(Boolean)
    .pop();
  if (!line || !/\bor\b/i.test(line)) return null;
  const lower = choice.toLowerCase();
  const parts = line.replace(/\?+\s*$/, "").split(/,\s+or\s+|\s+or\s+/);
  for (const part of parts) {
    const words = part.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/);
    if (words.includes(lower)) {
      return part.trim().replace(/^[a-z]/, (letter) => letter.toUpperCase());
    }
  }
  return null;
}

function shorten(text: string, max = 160): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1).trimEnd()}…` : trimmed;
}

function targetOf(spec: Workflow, nodeId: string, choice: string): string | null {
  const from = (spec.edges ?? []).filter((edge) => edge.from === nodeId);
  const chosen = from.find((edge) => edge.when?.includes(`"${choice}"`));
  const fallback = from.find((edge) => !edge.when);
  return (chosen ?? fallback)?.to ?? null;
}

function describeTarget(spec: Workflow, target: string): string | null {
  const node = spec.nodes?.find((candidate) => candidate.id === target);
  if (!node || !node.description) return null;
  if (node.kind === "script" && node.op === "list.next") return null;
  const text = shorten(node.description);
  return text.length >= 40 ? text : null;
}

/**
 * What each button of a question does, for a person who has to choose: the clause of the ask that names the
 * choice, and the description of the step the choice leads to when that step says more than the clause.
 */
export function choiceHints(ask: string, choices: string[], spec?: Workflow | null, nodeId?: string | null): Record<string, string> {
  const hints: Record<string, string> = {};
  for (const choice of choices) {
    const clause = clauseOf(ask, choice);
    const target = spec && nodeId ? targetOf(spec, nodeId, choice) : null;
    const described = spec && target ? describeTarget(spec, target) : null;
    const hint = clause && clause.length >= 10 ? clause : described;
    if (hint) hints[choice] = hint;
  }
  return hints;
}
