import { useMemo } from "react";
import { messageOf } from "../api.ts";
import { agentsOnly } from "../agents-only.ts";
import { layoutGraph, scriptsHeight } from "../layout.ts";
import type { FlowEdge, FlowNode } from "../layout.ts";
import { buildRunIndex } from "../run-facts.ts";
import { agentScripts, buildLevel } from "../tree.ts";
import type { AgentInfo, Bounds, FactoryConfig, Level, RunDetail, RunIndex, Workflow } from "../types.ts";

export interface BuiltLevel {
  level?: Level;
  error?: string;
}

export const useLevel = (workflows: Workflow[] | null, rootName: string | null, detail: RunDetail | null): BuiltLevel | null => {
  return useMemo((): BuiltLevel | null => {
    if (!workflows || !rootName) {
      return null;
    }
    try {
      return { level: buildLevel(workflows, rootName, rootName, [rootName], detail?.report ?? null) };
    } catch (error) {
      return { error: messageOf(error) };
    }
  }, [workflows, rootName, detail]);
};

export interface GraphInput {
  level: Level | null;
  onlyAgents: boolean;
  expanded: Set<string>;
  agents: Record<string, AgentInfo>;
  config: FactoryConfig | null;
  detail: RunDetail | null;
}

export interface Graph {
  graph: { nodes: FlowNode[]; edges: FlowEdge[]; bounds: Bounds | null };
  runIndex: RunIndex;
}

export interface DrawOptions {
  onlyAgents: boolean;
  expanded: Set<string>;
  agents: Record<string, AgentInfo>;
}

export const drawGraph = (level: Level, { onlyAgents, expanded, agents }: DrawOptions): Graph["graph"] => {
  const drawn = onlyAgents ? agentsOnly(level) : level;
  return layoutGraph(drawn, expanded, (item) => scriptsHeight(agentScripts(item, agents).length, onlyAgents));
};

export const useGraph = ({ level, onlyAgents, expanded, agents, config, detail }: GraphInput): Graph => {
  const graph = useMemo(() => (level ? drawGraph(level, { onlyAgents, expanded, agents }) : { nodes: [], edges: [], bounds: null }), [level, expanded, agents, onlyAgents]);
  const runIndex: RunIndex = useMemo(() => (level ? buildRunIndex(level, config, detail?.report ?? null, detail?.run ?? null) : new Map()), [level, config, detail]);
  return { graph, runIndex };
};
