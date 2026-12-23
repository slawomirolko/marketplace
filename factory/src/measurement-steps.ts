export interface MeasurementStep {
  id: string;
  tool: "opencode" | "codex";
  title: string;
  changes: string;
  workflow: string;
  agents: string[];
  test: string;
}

const REVIEW_AGENTS = [
  "olko-project-context",
  "olko-project-rules-check",
  "olko-review-feedback-handler",
  "olko-review-orchestrator",
  "olko-review-requirements-lens",
  "olko-review-verifier",
];

/** The measured optimization steps of one workflow, in the fixed order the ledger records them. */
export const MEASUREMENT_STEPS: MeasurementStep[] = [
  {
    id: "m1-scope",
    tool: "opencode",
    title: "Workflow-scoped audit",
    changes: "The audit measures only the blocks the selected workflow loads: its agents, the skill descriptions their permissions grant, the bodies a step promotes and the declared memory blocks, each with a prompt layer and the agents that load it.",
    workflow: "olko-review",
    agents: [],
    test: "factory/test/opencode-audit.test.ts",
  },
  {
    id: "m2-skills",
    tool: "opencode",
    title: "Skill catalogue allow list",
    changes: "Every agent of the workflow grants its skills with a \"*\": deny entry followed by an explicit allow list, so the whole installed catalogue no longer loads.",
    workflow: "olko-review",
    agents: REVIEW_AGENTS,
    test: "factory/test/opencode-audit.test.ts",
  },
  {
    id: "m3-mcp",
    tool: "opencode",
    title: "Frozen MCP servers",
    changes: "The declared MCP server set is frozen and started once, so its tool schemas do not move between runs.",
    workflow: "olko-review",
    agents: [],
    test: "factory/test/opencode-audit.test.ts",
  },
  {
    id: "m4-memory",
    tool: "opencode",
    title: "Pinned memory plugin",
    changes: "opencode-agent-memory is pinned to 0.3.1, so the memory chunk is frozen per session instead of rendering the date and the last-modified time on every request.",
    workflow: "olko-review",
    agents: [],
    test: "factory/test/opencode-ledger.test.ts",
  },
  {
    id: "m5-optimizer",
    tool: "opencode",
    title: "Optimizer reads totals",
    changes: "The optimizer request reads the fixed, memory and on-demand totals and the findings instead of the full block list, so the prompt stays small as the project grows.",
    workflow: "olko-review",
    agents: [],
    test: "factory/test/opencode-audit-ops.test.ts",
  },
];
