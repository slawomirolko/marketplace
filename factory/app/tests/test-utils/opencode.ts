import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import type { Workflow } from "../../src/types.ts";
import { mainWorkflow, RUN_ID } from "./data.ts";
import { API, OPTIMIZER_WORKFLOW } from "./paths.ts";
import { projectList } from "./projects.ts";
import { server } from "./server.ts";

type User = ReturnType<typeof userEvent.setup>;

export const optimizerWorkflow: Workflow = {
  name: OPTIMIZER_WORKFLOW,
  version: "1.0.0",
  entry: "measure-before",
  nodes: [
    { id: "measure-before", kind: "script", op: "builtin.opencodeAudit", with: { state: "before" } },
    { id: "optimize", kind: "llm", agent: "cache-writer", description: "applies the smaller prefix" },
    { id: "measure-after", kind: "script", op: "builtin.opencodeAudit", with: { state: "after" } },
    { id: "compare", kind: "script", op: "builtin.opencodeCompare" },
    { id: "report", kind: "llm", agent: "cache-writer", description: "reports the saving" },
  ],
  edges: [
    { from: "measure-before", to: "optimize" },
    { from: "optimize", to: "measure-after" },
    { from: "measure-after", to: "compare" },
    { from: "compare", to: "report" },
    { from: "report", to: "END" },
  ],
};

export const STEPS = [
  {
    step: "m1-scope",
    id: "m1-scope",
    changes: "audit scope",
    tool: "opencode",
    test: "plan-files",
    totalTokens: 11564,
    total: 11564,
    deltaTokens: null,
    delta: null,
    verdict: "first",
    state: "applied",
    status: "applied",
  },
  {
    step: "m5-optimizer",
    id: "m5-optimizer",
    changes: "optimizer prompt",
    tool: "opencode",
    test: "optimizer",
    totalTokens: 11564,
    total: 11564,
    deltaTokens: 0,
    delta: 0,
    verdict: "unchanged",
    state: "applied",
    status: "applied",
  },
  {
    step: "m2-skills",
    id: "m2-skills",
    changes: "deny + allow list",
    tool: "opencode",
    test: "audit tests",
    totalTokens: null,
    total: null,
    deltaTokens: null,
    delta: null,
    verdict: null,
    state: "suggested",
    status: "suggested",
  },
  {
    step: "m3-mcp",
    id: "m3-mcp",
    changes: "MCP frozen",
    tool: "opencode",
    test: "route test",
    totalTokens: null,
    total: null,
    deltaTokens: null,
    delta: null,
    verdict: null,
    state: "approved",
    status: "approved",
  },
  {
    step: "m4-memory",
    id: "m4-memory",
    changes: "plugin 0.3.1",
    tool: "opencode",
    test: "audit tests",
    totalTokens: null,
    total: null,
    deltaTokens: null,
    delta: null,
    verdict: null,
    state: "suggested",
    status: "suggested",
  },
  {
    step: "codex-steps",
    id: "codex-steps",
    changes: "codex backend",
    tool: "codex",
    test: null,
    totalTokens: null,
    total: null,
    deltaTokens: null,
    delta: null,
    verdict: null,
    state: "not-applicable",
    status: "not-applicable",
  },
];

export const audit = {
  blocks: [
    { id: "agents-md", file: "AGENTS.md", chars: 400, tokens: 100, owner: "project-local" },
    { id: "skill-catalogue", file: ".agents/skills/olko-agent-browser/SKILL.md", chars: 1200, tokens: 300, owner: "marketplace" },
  ],
  findings: [{ rule: "memory-size", file: ".opencode/memory/core.md", detail: "the memory block of this project is 12 KB", severity: "warn", estTokens: 3000 }],
  total: 11564,
  fixedTokens: 9812,
  memoryTokens: 1752,
  onDemandTokens: 6404,
  steps: STEPS,
  unmeasured: ["base system prompt", "tool schemas"],
  comparison: null,
  runId: null,
  upstream: null,
};

export const MEASURED_STAGE = {
  runId: "an-1",
  stage: "m2-skills",
  status: "completed",
  metrics: { capturedTokens: 3424, systemChars: 13696, toolCount: 10, deltaVsBaseline: -394 },
  completion: { note: "deny + allow list" },
  sandbox: { requests: null, workflowStatus: null, checksPassed: null, evidence: null },
};
export const BASELINE_STAGE = {
  runId: "an-1",
  stage: "baseline",
  status: "completed",
  metrics: { capturedTokens: 3818, systemChars: 15272, toolCount: 10, deltaVsBaseline: 0 },
  completion: { note: "installed state" },
  sandbox: { requests: null, workflowStatus: null, checksPassed: null, evidence: null },
};

export const analysisRun = {
  id: "an-1",
  runId: "an-1",
  projectId: "sample-app",
  workflow: "main",
  tool: "opencode",
  agent: "syncer",
  status: "completed",
  startedAt: "2026-12-23T14:30:00.000Z",
  finishedAt: "2026-12-23T14:34:00.000Z",
  baselineTokens: 3818,
  bestDeltaTokens: -394,
  fingerprint: "9f3c2a1b",
  error: null,
  stages: [BASELINE_STAGE, MEASURED_STAGE],
};

export const SANDBOX_EVIDENCE_RUN = {
  ...analysisRun,
  stages: [
    {
      ...BASELINE_STAGE,
      sandbox: {
        requests: 43,
        workflowStatus: "done",
        checksPassed: true,
        evidence: { changes: ["hello.txt"], pullRequests: [{ number: 1, title: "Add Hello World", url: "https://github.com/sandbox/project/pull/1" }] },
      },
    },
    {
      ...MEASURED_STAGE,
      stage: "m2-skills",
      sandbox: {
        requests: 39,
        workflowStatus: "done",
        checksPassed: true,
        evidence: { changes: ["hello.txt"], pullRequests: [] },
      },
    },
  ],
};

export const stoppedRun = {
  id: "an-0",
  runId: "an-0",
  projectId: "sample-app",
  workflow: "main",
  tool: "opencode",
  agent: "syncer",
  status: "stopped",
  startedAt: "2026-12-22T18:40:00.000Z",
  finishedAt: "2026-12-22T18:41:00.000Z",
  baselineTokens: 3818,
  bestDeltaTokens: null,
  fingerprint: "9f3c2a1b",
  error: null,
  stages: [BASELINE_STAGE],
};

export const comparison = { beforeTokens: 820, afterTokens: 340, savedTokens: 480, savedPercent: 59, improved: true };
export const UPSTREAM = "run olko-marketplace-upstream on agents/opencode/olko-cache-writer.md";
export const STARTED = { runId: RUN_ID, status: "running", reused: false, workflow: OPTIMIZER_WORKFLOW, goal: "Optimize main" };
export const CONSENT_NOT_RECORDED = { fingerprint: "9f3c2a1b", consented: false, commands: { mcpServer: "node /opt/factory/dist/stdio.mjs", plugin: "opencode-agent-memory@0.2.0" } };
export const LIVE_STAGE = { ...BASELINE_STAGE, status: "running", metrics: { capturedTokens: null, systemChars: null, toolCount: null, deltaVsBaseline: null } };

export const serveInstalled = (): void => {
  server.use(
    http.get(API.workflows, () => HttpResponse.json([mainWorkflow, optimizerWorkflow])),
    http.get(API.projects, () => HttpResponse.json(projectList)),
  );
};

export const serveAudit = (extra: Record<string, unknown> = {}): void => {
  server.use(http.get(API.opencodeAudit, () => HttpResponse.json({ ...audit, ...extra })));
};

export const serveAnalysis = (run: Record<string, unknown> = { runId: "an-1", status: "running", stages: [LIVE_STAGE] }): void => {
  server.use(http.get(API.analysisRun, () => HttpResponse.json(run)));
};

export const serveHistory = (lastRun: Record<string, unknown> | null, extra: Record<string, unknown> = {}): void => {
  server.use(http.get(API.analysisHistory, () => HttpResponse.json({ runs: [], lastRun, ...extra })));
};

export const openTab = async (user: User): Promise<HTMLElement> => {
  await user.click(await screen.findByTestId("optimize-opencode"));
  await waitFor(() => expect(screen.getByTestId("details-tab-opencode")).toHaveAttribute("aria-selected", "true"));
  return screen.getByRole("tabpanel");
};

export const chooseProject = async (user: User, panel: HTMLElement, projectId = "sample-app"): Promise<void> => {
  const [select] = await within(panel).findAllByRole("combobox");
  if (!select) {
    throw new Error("the OpenCode tab holds no project select");
  }
  await user.selectOptions(select, projectId);
};

export const blockTable = (container: HTMLElement): HTMLElement => {
  const table = within(container)
    .getAllByRole("table")
    .find((candidate) => within(candidate).queryAllByRole("columnheader", { name: /^block$/i }).length > 0);
  if (!table) {
    throw new Error("no block table");
  }
  return table;
};

export const stepsTable = (container: HTMLElement): HTMLElement => {
  const table = within(container)
    .getAllByRole("table")
    .find((candidate) => within(candidate).queryAllByRole("columnheader", { name: /verdict/i }).length > 0);
  if (!table) {
    throw new Error("no steps table");
  }
  return table;
};

export const openSteps = async (user: User, panel: HTMLElement): Promise<HTMLElement> => {
  await user.click(within(panel).getByRole("button", { name: /steps/i }));
  return screen.findByRole("dialog");
};

export const dismissButton = (dialog: HTMLElement): HTMLElement => {
  const button = within(dialog)
    .queryAllByRole("button")
    .find((candidate) => /^(×|close)$/i.test((candidate.textContent ?? "").trim()) || /^(×|close)$/i.test((candidate.getAttribute("aria-label") ?? "").trim()));
  if (!button) {
    throw new Error("the modal has no × close button");
  }
  return button;
};

export const confirmButton = (dialog: HTMLElement): HTMLElement => {
  const button = within(dialog)
    .queryAllByRole("button")
    .find((candidate) => !/cancel|close|×/i.test(`${candidate.textContent ?? ""} ${candidate.getAttribute("aria-label") ?? ""}`));
  if (!button) {
    throw new Error("the dialog has no confirm button");
  }
  return button;
};
