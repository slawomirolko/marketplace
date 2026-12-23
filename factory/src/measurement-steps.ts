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

const STEP_TEMPLATES: Omit<MeasurementStep, "workflow" | "agents">[] = [
  {
    id: "m1-scope",
    tool: "opencode",
    title: "Workflow-scoped tools",
    changes: "The workflow agents deny the built-in OpenCode session, worktree, model and MCP-resource tools the workflow never calls, so their tool schemas leave the request.",
    test: "factory/test/opencode-audit.test.ts",
  },
  {
    id: "m2-skills",
    tool: "opencode",
    title: "Skill catalogue allow list",
    changes: "Every agent of the workflow grants its skills with a \"*\": deny entry followed by an explicit allow list, and the granted skill descriptions are shortened to their first sentence.",
    test: "factory/test/opencode-audit.test.ts",
  },
  {
    id: "m3-mcp",
    tool: "opencode",
    title: "MCP server scope",
    changes: "The declared MCP server set is removed from the stage mirror, so its tool schemas do not load before the first turn.",
    test: "factory/test/opencode-audit.test.ts",
  },
  {
    id: "m4-memory",
    tool: "opencode",
    title: "Scoped frozen memory",
    changes: "opencode-agent-memory is pinned to 0.3.1, and memory blocks whose owners no workflow step reaches are removed, so only the project, global and workflow memory loads.",
    test: "factory/test/opencode-ledger.test.ts",
  },
  {
    id: "m5-optimizer",
    tool: "opencode",
    title: "MCP tool allow list",
    changes: "Each workflow agent denies MCP tools no workflow prompt references, so unused MCP tool schemas leave the request while the server declaration stays.",
    test: "factory/test/opencode-audit-ops.test.ts",
  },
];

/** The measured optimization steps of any workflow, in the fixed order the ledger records them. */
export const measurementStepsFor = (workflow: string): MeasurementStep[] =>
  STEP_TEMPLATES.map((step) => ({
    ...step,
    workflow,
    agents: step.id === "m2-skills" && workflow === "olko-review" ? REVIEW_AGENTS : [],
  }));

/** The measured optimization steps of the canonical review workflow. */
export const MEASUREMENT_STEPS: MeasurementStep[] = measurementStepsFor("olko-review");
