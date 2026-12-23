import { http, HttpResponse } from "msw";
import { App } from "../src/App.tsx";
import type { Workflow } from "../src/types.ts";
import { API, fireEvent, mainWorkflow, OPTIMIZER_WORKFLOW, projectList, render, RUN_ID, screen, server, settleNetwork, userEvent, waitFor, within } from "./test-utils/index.ts";

type User = ReturnType<typeof userEvent.setup>;

const optimizerWorkflow: Workflow = {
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

const STEPS = [
  { step: "m1-scope", id: "m1-scope", changes: "audit scope", tool: "opencode", test: "plan-files", totalTokens: 11564, total: 11564, deltaTokens: null, delta: null, verdict: "first", state: "applied", status: "applied" },
  { step: "m5-optimizer", id: "m5-optimizer", changes: "optimizer prompt", tool: "opencode", test: "optimizer", totalTokens: 11564, total: 11564, deltaTokens: 0, delta: 0, verdict: "unchanged", state: "applied", status: "applied" },
  { step: "m2-skills", id: "m2-skills", changes: "deny + allow list", tool: "opencode", test: "audit tests", totalTokens: null, total: null, deltaTokens: null, delta: null, verdict: null, state: "suggested", status: "suggested" },
  { step: "m3-mcp", id: "m3-mcp", changes: "MCP frozen", tool: "opencode", test: "route test", totalTokens: null, total: null, deltaTokens: null, delta: null, verdict: null, state: "approved", status: "approved" },
  { step: "m4-memory", id: "m4-memory", changes: "plugin 0.3.1", tool: "opencode", test: "audit tests", totalTokens: null, total: null, deltaTokens: null, delta: null, verdict: null, state: "suggested", status: "suggested" },
  { step: "codex-steps", id: "codex-steps", changes: "codex backend", tool: "codex", test: null, totalTokens: null, total: null, deltaTokens: null, delta: null, verdict: null, state: "not-applicable", status: "not-applicable" },
];

const audit = {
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

const MEASURED_STAGE = { runId: "an-1", stage: "m2-skills", status: "completed", capturedTokens: 3424, systemChars: 13696, toolCount: 10, deltaVsBaseline: -394, note: "deny + allow list" };
const BASELINE_STAGE = { runId: "an-1", stage: "baseline", status: "completed", capturedTokens: 3818, systemChars: 15272, toolCount: 10, deltaVsBaseline: 0, note: "installed state" };

const analysisRun = {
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

const stoppedRun = {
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

const comparison = { beforeTokens: 820, afterTokens: 340, savedTokens: 480, savedPercent: 59, improved: true };
const UPSTREAM = "run olko-marketplace-upstream on agents/opencode/olko-cache-writer.md";
const STARTED = { runId: RUN_ID, status: "running", reused: false, workflow: OPTIMIZER_WORKFLOW, goal: "Optimize main" };

const serveInstalled = (): void => {
  server.use(
    http.get(API.workflows, () => HttpResponse.json([mainWorkflow, optimizerWorkflow])),
    http.get(API.projects, () => HttpResponse.json(projectList)),
  );
};

const serveAudit = (extra: Record<string, unknown> = {}): void => {
  server.use(http.get(API.opencodeAudit, () => HttpResponse.json({ ...audit, ...extra })));
};

const openTab = async (user: User): Promise<HTMLElement> => {
  await user.click(await screen.findByTestId("optimize-opencode"));
  await waitFor(() => expect(screen.getByTestId("details-tab-opencode")).toHaveAttribute("aria-selected", "true"));
  return screen.getByRole("tabpanel");
};

const chooseProject = async (user: User, panel: HTMLElement, projectId = "sample-app"): Promise<void> => {
  const [select] = await within(panel).findAllByRole("combobox");
  if (!select) {
    throw new Error("the OpenCode tab holds no project select");
  }
  await user.selectOptions(select, projectId);
};

const blockTable = (container: HTMLElement): HTMLElement => {
  const table = within(container)
    .getAllByRole("table")
    .find((candidate) => within(candidate).queryAllByRole("columnheader", { name: /^block$/i }).length > 0);
  if (!table) {
    throw new Error("no block table");
  }
  return table;
};

const stepsTable = (container: HTMLElement): HTMLElement => {
  const table = within(container)
    .getAllByRole("table")
    .find((candidate) => within(candidate).queryAllByRole("columnheader", { name: /verdict/i }).length > 0);
  if (!table) {
    throw new Error("no steps table");
  }
  return table;
};

const openSteps = async (user: User, panel: HTMLElement): Promise<HTMLElement> => {
  await user.click(within(panel).getByRole("button", { name: /steps/i }));
  return screen.findByRole("dialog");
};

const dismissButton = (dialog: HTMLElement): HTMLElement => {
  const button = within(dialog)
    .queryAllByRole("button")
    .find((candidate) => /^(×|close)$/i.test((candidate.textContent ?? "").trim()) || /^(×|close)$/i.test((candidate.getAttribute("aria-label") ?? "").trim()));
  if (!button) {
    throw new Error("the modal has no × close button");
  }
  return button;
};

const confirmButton = (dialog: HTMLElement): HTMLElement => {
  const button = within(dialog)
    .queryAllByRole("button")
    .find((candidate) => !/cancel|close|×/i.test(`${candidate.textContent ?? ""} ${candidate.getAttribute("aria-label") ?? ""}`));
  if (!button) {
    throw new Error("the dialog has no confirm button");
  }
  return button;
};

describe("OpenCode optimize", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/?mode=workflows&workflow=main");
  });

  test("the OpenCode tab and its button are absent until the workflow is installed", async () => {
    const notInstalled = render(<App />);
    await screen.findByTestId("workflow-select");
    await settleNetwork();

    expect(screen.queryByTestId("details-tab-opencode")).not.toBeInTheDocument();
    expect(screen.queryByTestId("optimize-opencode")).not.toBeInTheDocument();
    notInstalled.unmount();

    serveInstalled();
    render(<App />);
    await screen.findByTestId("workflow-select");

    expect(await screen.findByTestId("details-tab-opencode")).toBeInTheDocument();
    expect(screen.getByTestId("optimize-opencode")).toBeInTheDocument();
    expect(screen.getByTestId("details-tab-node")).toBeInTheDocument();
  });

  test("the optimize button opens the OpenCode tab", async () => {
    serveInstalled();
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByTestId("optimize-opencode"));

    expect(await screen.findByTestId("details-tab-opencode")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("details-tab-node")).toHaveAttribute("aria-selected", "false");
  });

  test("the tab lists blocks, findings and the estimate", async () => {
    serveInstalled();
    const auditUrls: string[] = [];
    server.use(
      http.get(API.opencodeAudit, ({ request }) => {
        auditUrls.push(request.url);
        return HttpResponse.json(audit);
      }),
    );
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    expect(await within(panel).findByText("AGENTS.md")).toBeInTheDocument();
    expect(within(panel).getByText(".agents/skills/olko-agent-browser/SKILL.md")).toBeInTheDocument();
    expect(within(panel).getByText(/the memory block of this project is 12 KB/)).toBeInTheDocument();
    expect(within(panel).getByText(/base system prompt/)).toBeInTheDocument();
    expect(within(panel).getByText(/fixed/i)).toHaveTextContent(/9[ ,]?812/);
    const asked = auditUrls.map((url) => new URL(url).searchParams);
    expect(asked.some((params) => params.get("projectId") === "sample-app" && params.get("workflow") === "main"), `the tab asked ${auditUrls.join(", ")}`).toBe(true);
  });

  test("starting the run posts the workflow and the selected subject", async () => {
    serveInstalled();
    serveAudit();
    const posted: { workflow?: unknown; goal?: unknown; projectId?: unknown; input?: unknown }[] = [];
    server.use(
      http.post(API.runWorkflow, async ({ request }) => {
        posted.push((await request.json()) as { workflow?: unknown; goal?: unknown; projectId?: unknown; input?: unknown });
        return HttpResponse.json(STARTED);
      }),
    );
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    await user.click(within(panel).getByRole("button", { name: "Run optimization" }));

    await waitFor(() => expect(posted).toHaveLength(1));
    const [start] = posted;
    expect(start).toMatchObject({ workflow: OPTIMIZER_WORKFLOW, projectId: "sample-app", input: { workflow: "main" } });
    expect(typeof start?.goal).toBe("string");
    expect((start?.goal as string).trim()).not.toBe("");
  });

  test("a finished run shows the before and after tokens and the upstream suggestion", async () => {
    serveInstalled();
    let afterRun: Record<string, unknown> | null = null;
    server.use(
      http.get(API.opencodeAudit, () => HttpResponse.json({ ...audit, ...afterRun })),
      http.post(API.runWorkflow, () => {
        afterRun = { comparison, runId: RUN_ID, upstream: UPSTREAM };
        return HttpResponse.json(STARTED);
      }),
    );
    const user = userEvent.setup();
    render(<App liveRefreshMs={50} />);
    const panel = await openTab(user);
    await chooseProject(user, panel);
    await within(panel).findByText("AGENTS.md");

    await user.click(within(panel).getByRole("button", { name: "Run optimization" }));

    expect(await within(panel).findByText(/820/)).toBeInTheDocument();
    expect(within(panel).getByText(/340/)).toBeInTheDocument();
    expect(within(panel).getByText(/480/)).toBeInTheDocument();
    expect(within(panel).getByText(/olko-marketplace-upstream/)).toBeInTheDocument();
  });

  test("the block table header is Block, Chars, Tokens and Owner in that order", async () => {
    serveInstalled();
    serveAudit();
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);
    await within(panel).findByText("AGENTS.md");

    const table = blockTable(panel);
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((header) => header.textContent);

    expect(headers).toEqual(["Block", "Chars", "Tokens", "Owner"]);
  });

  test("the skill-catalogue row keeps the id and the file path in the same cell beside its token count", async () => {
    serveInstalled();
    serveAudit();
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    const row = await within(panel).findByRole("row", { name: /skill-catalogue/ });
    const cells = within(row).getAllByRole("cell");

    expect(cells).toHaveLength(4);
    expect(cells[0]).toHaveTextContent("skill-catalogue");
    expect(cells[0]).toHaveTextContent(".agents/skills/olko-agent-browser/SKILL.md");
    expect(within(row).getByText("300")).toBeInTheDocument();
  });

  test("the block table has no File column header", async () => {
    serveInstalled();
    serveAudit();
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);
    await within(panel).findByText("AGENTS.md");

    const table = blockTable(panel);

    expect(within(table).getByRole("columnheader", { name: "Block" })).toBeInTheDocument();
    expect(within(table).queryByRole("columnheader", { name: "File" })).not.toBeInTheDocument();
  });

  test("the run action sits above the measured table so it is visible with the total", async () => {
    serveInstalled();
    serveAudit();
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    const button = await within(panel).findByRole("button", { name: "Run optimization" });
    const actions = panel.querySelector<HTMLElement>(".optimize-actions");
    const table = blockTable(panel);

    expect(actions, "the run action has no .optimize-actions container").not.toBeNull();
    expect(actions).toContainElement(button);
    expect(panel).toContainElement(table);
    expect(actions!.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING, "the run action must come before the block table in document order").toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  test("a failed audit keeps the tab open with the message", async () => {
    serveInstalled();
    server.use(http.get(API.opencodeAudit, () => HttpResponse.json({ error: "the project has no opencode.json" }, { status: 500 })));
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    expect(await within(panel).findByText(/the project has no opencode\.json/)).toBeInTheDocument();
    expect(screen.getByTestId("details-tab-opencode")).toHaveAttribute("aria-selected", "true");
    expect(within(panel).getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });

  test("a failed start keeps the tab open with a retry action", async () => {
    serveInstalled();
    serveAudit();
    const posted: unknown[] = [];
    server.use(
      http.post(API.runWorkflow, async ({ request }) => {
        posted.push(await request.json());
        return HttpResponse.json({ error: "sample-app is not registered" }, { status: 500 });
      }),
    );
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    await user.click(within(panel).getByRole("button", { name: "Run optimization" }));

    expect(await within(panel).findByText(/sample-app is not registered/)).toBeInTheDocument();
    expect(screen.getByTestId("details-tab-opencode")).toHaveAttribute("aria-selected", "true");
    await user.click(within(panel).getByRole("button", { name: /retry/i }));

    await waitFor(() => expect(posted).toHaveLength(2));
  });

  test("the tab lists the measured steps with step, total, delta and verdict under the totals line", async () => {
    serveInstalled();
    serveAudit();
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    const totals = await within(panel).findByText(/on.demand/i);
    const table = stepsTable(panel);

    expect(within(table).getByRole("columnheader", { name: /^step$/i })).toBeInTheDocument();
    expect(within(table).getByRole("columnheader", { name: /^total$/i })).toBeInTheDocument();
    expect(within(table).getByRole("columnheader", { name: /^(δ|delta)$/i })).toBeInTheDocument();
    expect(within(table).getByRole("columnheader", { name: /^verdict$/i })).toBeInTheDocument();
    expect(within(table).getByRole("row", { name: /m1-scope/ })).toHaveTextContent(/11[ ,]?564/);
    expect(within(table).getByRole("row", { name: /m5-optimizer/ })).toHaveTextContent(/no change/);
    expect(totals.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING, "the step table must sit under the totals line").toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  test("the step summary counts the first step and shows its delta as an em dash", async () => {
    serveInstalled();
    serveAudit();
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    await waitFor(() => expect(panel).toHaveTextContent(/\b6 steps\b[\s\S]{0,20}\bimproved 0\b[\s\S]{0,20}\bunchanged 1\b[\s\S]{0,20}\bworse 0\b/));
    const first = within(panel).getByRole("row", { name: /m1-scope/ });

    expect(within(first).getAllByRole("cell").some((cell) => cell.textContent?.trim() === "—")).toBe(true);
  });

  test("the Steps button opens a dialog outside the tab with the same steps and a State column", async () => {
    serveInstalled();
    serveAudit();
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    const dialog = await openSteps(user, panel);

    expect(panel.contains(dialog), "the modal must not be a block glued into the aside").toBe(false);
    expect(within(dialog).getByRole("columnheader", { name: /^state$/i })).toBeInTheDocument();
    expect(within(dialog).getByRole("row", { name: /m2-skills/ })).toBeInTheDocument();
    expect(dialog).toHaveTextContent(/\b6 steps\b[\s\S]{0,80}\bworse 0\b/);
  });

  test("the modal shows the verdict summary first and the state counts second", async () => {
    serveInstalled();
    serveAudit();
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    const dialog = await openSteps(user, panel);
    const text = dialog.textContent ?? "";

    expect(text).toMatch(/\d+ applied[\s\S]{0,20}\d+ approved[\s\S]{0,20}\d+ suggested/);
    expect(text).toMatch(/2 applied/);
    expect(text).toMatch(/1 approved/);
    expect(text).toMatch(/2 suggested/);
    expect(text.search(/\d+ steps/), "the verdict summary must come first").toBeGreaterThanOrEqual(0);
    expect(text.search(/\d+ applied/), "the state counts must come second").toBeGreaterThan(text.search(/\d+ steps/));
  });

  test("the × close button dismisses the modal", async () => {
    serveInstalled();
    serveAudit();
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    const dialog = await openSteps(user, panel);
    await user.click(dismissButton(dialog));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("Escape dismisses the modal", async () => {
    serveInstalled();
    serveAudit();
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    const dialog = await openSteps(user, panel);
    dismissButton(dialog).focus();
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("a click on the backdrop dismisses the modal", async () => {
    serveInstalled();
    serveAudit();
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    const dialog = await openSteps(user, panel);
    const backdrop = dialog.parentElement;
    if (!backdrop) {
      throw new Error("the modal has no backdrop");
    }
    fireEvent.click(backdrop);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("a suggested step offers a selectable checkbox and a waiting spinner and is never called planned", async () => {
    serveInstalled();
    serveAudit();
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    const dialog = await openSteps(user, panel);
    const row = within(dialog).getByRole("row", { name: /m2-skills/ });

    expect(within(row).getByRole("checkbox")).toBeEnabled();
    expect(within(row).getByLabelText("suggested, waiting")).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent(/planned/i);
  });

  test("an applied, an approved and a not applicable step are not selectable", async () => {
    serveInstalled();
    serveAudit();
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    const dialog = await openSteps(user, panel);

    for (const step of ["m1-scope", "m3-mcp", "codex-steps"]) {
      expect(within(within(dialog).getByRole("row", { name: new RegExp(step) })).getByRole("checkbox"), `${step} must not be selectable`).toBeDisabled();
    }
  });

  test("Apply selected posts one approval per selected step and re-renders from the response", async () => {
    serveInstalled();
    serveAudit();
    const approved: string[] = [];
    const actions: (string | null)[] = [];
    server.use(
      http.post(API.approveAgentSteps, async ({ request }) => {
        const body = (await request.json()) as { step?: string };
        approved.push(body.step ?? "");
        actions.push(request.headers.get("x-factory-action"));
        return HttpResponse.json({ steps: STEPS.map((row) => (row.step === body.step ? { ...row, state: "approved", status: "approved" } : row)) });
      }),
    );
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    const dialog = await openSteps(user, panel);
    await user.click(within(within(dialog).getByRole("row", { name: /m2-skills/ })).getByRole("checkbox"));
    await user.click(within(within(dialog).getByRole("row", { name: /m4-memory/ })).getByRole("checkbox"));
    await user.click(within(dialog).getByRole("button", { name: /apply selected/i }));

    await waitFor(() => expect(approved).toHaveLength(2));
    expect(approved).toEqual(["m2-skills", "m4-memory"]);
    expect(actions).toEqual(["agent-steps", "agent-steps"]);
    await waitFor(() => expect(within(within(dialog).getByRole("row", { name: /m2-skills/ })).getByRole("checkbox")).toBeDisabled());
    expect(within(dialog).getByRole("row", { name: /m4-memory/ })).toHaveTextContent(/approved/);
  });

  test("the totals line separates fixed, memory and on demand tokens", async () => {
    serveInstalled();
    serveAudit();
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    await waitFor(() => expect(panel).toHaveTextContent(/9[ ,]?812/));

    expect(panel).toHaveTextContent(/fixed[\s\S]{0,20}9[ ,]?812[\s\S]{0,80}memory[\s\S]{0,20}1[ ,]?752[\s\S]{0,80}on.demand[\s\S]{0,20}6[ ,]?404/i);
  });

  test("an unchanged total explains why the tokens stayed the same and never claims no saving", async () => {
    serveInstalled();
    serveAudit({ comparison: { beforeTokens: 11564, afterTokens: 11564, savedTokens: 0, savedPercent: 0, improved: false } });
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    await waitFor(() => expect(panel).toHaveTextContent(/did not change/i));

    expect(panel).toHaveTextContent(/placement, permission and MCP/);
    expect(panel).not.toHaveTextContent(/found no saving/i);
  });
});

const CONSENT_NOT_RECORDED = { fingerprint: "9f3c2a1b", consented: false, commands: { mcpServer: "node /opt/factory/dist/stdio.mjs", plugin: "opencode-agent-memory@0.2.0" } };
const LIVE_STAGE = { ...BASELINE_STAGE, status: "running", capturedTokens: null, systemChars: null, toolCount: null, deltaVsBaseline: null };

const serveAnalysis = (run: Record<string, unknown> = { runId: "an-1", status: "running", stages: [LIVE_STAGE] }): void => {
  server.use(http.get(API.analysisRun, () => HttpResponse.json(run)));
};

const serveHistory = (lastRun: Record<string, unknown> | null, extra: Record<string, unknown> = {}): void => {
  server.use(http.get(API.analysisHistory, () => HttpResponse.json({ runs: [], lastRun, ...extra })));
};

describe("OpenCode analysis", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/?mode=workflows&workflow=main");
  });

  test("Start analysis asks for the consent of a new fingerprint and posts it once", async () => {
    serveInstalled();
    serveAudit();
    serveAnalysis();
    const starts: Record<string, unknown>[] = [];
    const actions: (string | null)[] = [];
    server.use(
      http.get(API.analysisConsent, () => HttpResponse.json(CONSENT_NOT_RECORDED)),
      http.post(API.analysisStart, async ({ request }) => {
        starts.push((await request.json()) as Record<string, unknown>);
        actions.push(request.headers.get("x-factory-action"));
        return HttpResponse.json({ runId: "an-1", status: "running" });
      }),
    );
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    await user.click(await within(panel).findByRole("button", { name: /start analysis/i }));
    const dialog = await screen.findByRole("dialog");

    expect(dialog).toHaveTextContent(/node \/opt\/factory\/dist\/stdio\.mjs/);
    expect(dialog).toHaveTextContent(/opencode-agent-memory@0\.2\.0/);
    expect(dialog).toHaveTextContent(/9f3c2a1b/);
    expect(dialog).toHaveTextContent(/docker|node:24/i);
    await user.click(confirmButton(dialog));

    await waitFor(() => expect(starts).toHaveLength(1));
    expect(starts[0]).toMatchObject({ projectId: "sample-app", workflow: "main", tool: "opencode", consentFingerprint: "9f3c2a1b" });
    expect(actions).toEqual(["analysis-start"]);
    expect(starts).toHaveLength(1);
  });

  test("Start analysis runs at once when the fingerprint already has consent", async () => {
    serveInstalled();
    serveAudit();
    serveAnalysis();
    const starts: unknown[] = [];
    server.use(
      http.post(API.analysisStart, async ({ request }) => {
        starts.push(await request.json());
        return HttpResponse.json({ runId: "an-1", status: "running" });
      }),
    );
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    await user.click(await within(panel).findByRole("button", { name: /start analysis/i }));

    await waitFor(() => expect(starts).toHaveLength(1));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("the running analysis shows the current stage with a spinner, a Stop button and a disabled Start", async () => {
    serveInstalled();
    serveAudit();
    serveAnalysis();
    server.use(http.post(API.analysisStart, () => HttpResponse.json({ runId: "an-1", status: "running" })));
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    await user.click(await within(panel).findByRole("button", { name: /start analysis/i }));

    expect(await within(panel).findByRole("button", { name: /^stop$/i })).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: /start analysis/i })).toBeDisabled();
    expect(within(panel).getByText(/baseline/)).toBeInTheDocument();
    expect(within(panel).getAllByLabelText(/running/i).length).toBeGreaterThan(0);
  });

  test("Stop posts the run id and hands Start analysis back", async () => {
    serveInstalled();
    serveAudit();
    serveAnalysis();
    const stops: Record<string, unknown>[] = [];
    const actions: (string | null)[] = [];
    server.use(
      http.post(API.analysisStart, () => HttpResponse.json({ runId: "an-1", status: "running" })),
      http.post(API.analysisStop, async ({ request }) => {
        stops.push((await request.json()) as Record<string, unknown>);
        actions.push(request.headers.get("x-factory-action"));
        return HttpResponse.json({ runId: "an-1", status: "stopped" });
      }),
    );
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    await user.click(await within(panel).findByRole("button", { name: /start analysis/i }));
    await user.click(await within(panel).findByRole("button", { name: /^stop$/i }));

    await waitFor(() => expect(stops).toHaveLength(1));
    expect(stops[0]).toMatchObject({ runId: "an-1" });
    expect(actions).toEqual(["analysis-stop"]);
    await waitFor(() => expect(within(panel).getByRole("button", { name: /start analysis/i })).toBeEnabled());
  });

  test("the idle tab reports the last analysis with its baseline and the changed file count", async () => {
    serveInstalled();
    serveAudit();
    serveHistory({ ...analysisRun, stale: true, changedFiles: ["AGENTS.md", "opencode.json"] });
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    await waitFor(() => expect(panel).toHaveTextContent(/last analysis/i));

    expect(panel).toHaveTextContent(/last analysis[\s\S]{0,80}completed/i);
    expect(panel).toHaveTextContent(/baseline[\s\S]{0,20}3[ ,]?818/i);
    expect(panel).toHaveTextContent(/changed since: 2 files/);
  });

  test("a stale environment without changed files reads environment changed", async () => {
    serveInstalled();
    serveAudit();
    serveHistory({ ...analysisRun, stale: true, changedFiles: [] });
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    await waitFor(() => expect(panel).toHaveTextContent(/environment changed/i));

    expect(panel).not.toHaveTextContent(/changed since:/i);
  });

  test("the history lists the newest run first with its status and best measured delta", async () => {
    serveInstalled();
    serveAudit();
    server.use(http.get(API.analysisHistory, () => HttpResponse.json({ runs: [analysisRun, stoppedRun], lastRun: { ...analysisRun, stale: false, changedFiles: [] } })));
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    expect(await within(panel).findByRole("heading", { name: /history/i })).toBeInTheDocument();
    const [best] = within(panel).getAllByText(/394/);
    const [stopped] = within(panel).getAllByText(/stopped/i);

    expect(best, "the newest completed run must carry its best measured delta").toBeDefined();
    expect(stopped, "the older stopped run must be listed").toBeDefined();
    expect(best!.compareDocumentPosition(stopped!) & Node.DOCUMENT_POSITION_FOLLOWING, "the newest run must come first").toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(panel).toHaveTextContent(/completed/);
    expect(panel).toHaveTextContent(/Dec/);
  });

  test("the measured analysis stages drive the step delta, verdict and summary", async () => {
    serveInstalled();
    serveAudit({
      steps: STEPS.map((row) => (row.step === "m4-memory" ? { ...row, state: "approved", status: "approved" } : row)),
    });
    const measuredRun = {
      ...analysisRun,
      stages: [
        BASELINE_STAGE,
        { ...MEASURED_STAGE, stage: "m2-skills", capturedTokens: 3818, deltaVsBaseline: 0 },
        { ...MEASURED_STAGE, stage: "m4-memory", capturedTokens: 4200, deltaVsBaseline: 382 },
      ],
    };
    server.use(http.get(API.analysisHistory, () => HttpResponse.json({ runs: [measuredRun], lastRun: { ...measuredRun, stale: false, changedFiles: [] } })));
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    await waitFor(() => expect(panel).toHaveTextContent(/6 steps · improved 0 · unchanged 2 · worse 1/));
    const table = stepsTable(panel);
    expect(within(table).getByRole("row", { name: /m2-skills/ })).toHaveTextContent(/0 measured/);
    expect(within(table).getByRole("row", { name: /m2-skills/ })).toHaveTextContent(/no change/);
    expect(within(table).getByRole("row", { name: /m4-memory/ })).toHaveTextContent(/382 measured/);
    expect(within(table).getByRole("row", { name: /m4-memory/ })).toHaveTextContent(/worse/);
    const dialog = await openSteps(user, panel);
    const row = within(dialog).getByRole("row", { name: /m4-memory/ });
    expect(row).toHaveTextContent(/382/);
    expect(row).toHaveTextContent(/worse measured/);
  });

  test("the measured stages surface their sandbox requests, workflow status and checks", async () => {
    serveInstalled();
    serveAudit();
    const measuredRun = {
      ...analysisRun,
      stages: [
        {
          ...BASELINE_STAGE,
          requests: 43,
          workflowStatus: "done",
          checksPassed: true,
          evidence: { changes: ["hello.txt"], pullRequests: [{ number: 1, title: "Add Hello World", url: "https://github.com/sandbox/project/pull/1" }] },
        },
        {
          ...MEASURED_STAGE,
          stage: "m2-skills",
          requests: 39,
          workflowStatus: "done",
          checksPassed: true,
          evidence: { changes: ["hello.txt"], pullRequests: [] },
        },
      ],
    };
    server.use(http.get(API.analysisHistory, () => HttpResponse.json({ runs: [measuredRun], lastRun: { ...measuredRun, stale: false, changedFiles: [] } })));
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    await waitFor(() => expect(panel).toHaveTextContent(/baseline done · checks passed · 43 requests/));
    expect(panel).toHaveTextContent(/m2-skills done · checks passed · 39 requests/);
    expect(panel).toHaveTextContent(/changes hello\.txt/);
    expect(panel).toHaveTextContent(/PR #1 Add Hello World/);
    const table = stepsTable(panel);
    expect(within(table).getByRole("columnheader", { name: /^requests$/i })).toBeInTheDocument();
    expect(within(table).getByRole("columnheader", { name: /^workflow$/i })).toBeInTheDocument();
    const row = within(table).getByRole("row", { name: /m2-skills/ });
    expect(row).toHaveTextContent(/39/);
    expect(row).toHaveTextContent(/done · checks passed/);
    const dialog = await openSteps(user, panel);
    const dialogRow = within(dialog).getByRole("row", { name: /m2-skills/ });
    expect(dialogRow).toHaveTextContent(/39/);
    expect(dialogRow).toHaveTextContent(/done · checks passed/);
  });

  test("a step row names the audit estimate and the measured delta of the newest analysis", async () => {
    serveInstalled();
    serveAudit({
      steps: STEPS.map((row) => (row.step === "m2-skills" ? { ...row, state: "applied", status: "applied", totalTokens: 11564, total: 11564, deltaTokens: -1576, delta: -1576, verdict: "improved" } : row)),
    });
    server.use(http.get(API.analysisHistory, () => HttpResponse.json({ runs: [analysisRun], lastRun: { ...analysisRun, stale: false, changedFiles: [] } })));
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    const dialog = await openSteps(user, panel);
    const row = within(dialog).getByRole("row", { name: /m2-skills/ });

    expect(row).toHaveTextContent(/1[ ,]?576/);
    expect(row).toHaveTextContent(/est \(workflow total\)/);
    expect(row).toHaveTextContent(/394/);
    expect(row).toHaveTextContent(/measured \(captured request\)/);
  });
});
