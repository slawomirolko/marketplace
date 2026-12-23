/** The workflow the project status checks run, as the API reports it. */
export const STATUS_WORKFLOW = "olko-project-status";

/** The workflow that merges marketplace updates into a project, as the API reports it. */
export const MERGE_WORKFLOW = "olko-marketplace-merge";

/** The workflow that measures and shrinks the OpenCode prefix of a project, as the API reports it. */
export const OPTIMIZER_WORKFLOW = "olko-opencode-cache-optimizer";

/** The viewer API routes the tests serve with MSW. */
export const API = {
  workflows: "/api/workflows",
  workflowCheck: (name: string) => `/api/workflows/${encodeURIComponent(name)}/check`,
  runWorkflow: "/api/workflows/run",
  agents: "/api/agents",
  config: "/api/config",
  projects: "/api/projects",
  opencodeAudit: "/api/opencode-audit",
  models: "/api/models",
  projectStatus: "/api/projects/:id/status",
  stale: "/api/stale",
  pending: "/api/pending",
  update: "/api/update",
  sync: "/api/sync",
  runs: "/api/runs",
  anyRun: "/api/runs/:runId",
  run: (runId: string) => `/api/runs/${encodeURIComponent(runId)}`,
  runStream: (runId: string) => `/api/runs/${encodeURIComponent(runId)}/stream`,
  answer: (runId: string) => `/api/runs/${runId}/answer`,
  sessions: "/api/sessions",
  sessionMeasurements: "/api/sessions/measurements",
  attachSession: "/api/sessions/attach",
  diagnoseSession: "/api/sessions/diagnose",
  agentSteps: "/api/agent-steps",
  approveAgentSteps: "/api/agent-steps/approve",
  analysisConsent: "/api/analysis/consent",
  analysisStart: "/api/analysis/start",
  analysisStop: "/api/analysis/stop",
  analysisRun: "/api/analysis/run",
  analysisHistory: "/api/analysis/history",
};
