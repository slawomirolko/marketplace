import { http, HttpResponse } from "msw";
import { App } from "../src/App.tsx";
import type { Workflow } from "../src/types.ts";
import { API, mainWorkflow, OPTIMIZER_WORKFLOW, projectList, render, RUN_ID, screen, server, settleNetwork, userEvent, waitFor, within } from "./test-utils/index.ts";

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

const audit = {
  blocks: [
    { id: "agents-md", file: "AGENTS.md", chars: 400, tokens: 100, owner: "project-local" },
    { id: "skill-catalogue", file: ".agents/skills/olko-agent-browser/SKILL.md", chars: 1200, tokens: 300, owner: "marketplace" },
  ],
  findings: [{ rule: "memory-size", file: ".opencode/memory/core.md", detail: "the memory block of this project is 12 KB", severity: "warn", estTokens: 3000 }],
  total: 987,
  unmeasured: ["base system prompt", "tool schemas"],
  comparison: null,
  runId: null,
  upstream: null,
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
    expect(within(panel).getByText(/987/)).toBeInTheDocument();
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

    const table = await within(panel).findByRole("table");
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

    const table = await within(panel).findByRole("table");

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
    const table = within(panel).getByRole("table");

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
});
