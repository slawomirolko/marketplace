import { formatUsd } from "./format.ts";
import type { Item, RunIndexEntry, RunReport, WorkflowItem } from "./types.ts";

export const EMPTY_ENTRY: RunIndexEntry = { cost: null, tier: null, model: null, failure: null, runs: null, timeMs: null };

export const nodeTitle = (item: Item): string => {
  if (item.kind === "agent") {
    return item.agent.id;
  }
  if (item.kind === "terminal") {
    return item.label;
  }
  return item.node.id;
};

const subgraphKind = (kind: string): string => (kind === "call" || kind === "group" ? kind : "subgraph");

export const nodeSubtitle = (item: Item): string => {
  if (item.kind === "terminal") {
    return item.label;
  }
  if (item.kind === "agent") {
    return `agent · ${item.agent.role}`;
  }
  if (item.kind === "team") {
    return `llm · ${item.inner.items.length} agents`;
  }
  if (item.node.agentsFrom) {
    return `llm · agents from ${item.node.agentsFrom}`;
  }
  if (item.node.agent) {
    return `llm · ${item.node.agent}`;
  }
  if (item.kind === "subgraph") {
    return `${subgraphKind(item.node.kind)} · ${item.node.workflow}${item.node.enabledWhen ? ` · when ${item.node.enabledWhen}` : ""}${item.node.required ? " · required" : ""}`;
  }
  if (item.node.skill) {
    return `llm · skill ${item.node.skill}`;
  }
  if (item.kind === "missing") {
    return `subgraph · ${item.node.workflow} (not found)`;
  }
  if (item.node.kind === "script") {
    return item.node.op ? `engine script · ${item.node.op}` : "engine script";
  }
  return item.node.role ? `${item.node.kind} · ${item.node.role}` : item.node.kind;
};

export const nodeAriaLabel = (item: Item, report: RunReport | null, entry: RunIndexEntry = EMPTY_ENTRY): string => {
  if (item.kind === "terminal") {
    return item.label;
  }
  const cost = report ? (entry.failure ? `failed: ${entry.failure}` : formatUsd(entry.cost)) : null;
  return [nodeTitle(item), nodeSubtitle(item), cost].filter(Boolean).join(", ");
};

export const isRequired = (item: Item): boolean => item.kind !== "terminal" && item.kind !== "agent" && Boolean(item.node.required);

export const kindLabel = (item: WorkflowItem): string => {
  if (item.kind === "team") {
    return `llm, ${item.inner.items.length} agents`;
  }
  if (item.kind === "agent") {
    return "agent";
  }
  if (item.node.kind === "script") {
    return "engine script";
  }
  return item.node.kind;
};
