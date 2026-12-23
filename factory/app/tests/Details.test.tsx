import { http, HttpResponse } from "msw";
import { App } from "../src/App.tsx";
import { Details } from "../src/Details.tsx";
import { buildLevel, findItem } from "../src/tree.ts";
import type { Item, Workflow } from "../src/types.ts";
import { API, mainWorkflow, projectList, render, renderWithViewer, report, run, screen, server, userEvent, waitFor, within } from "./test-utils/index.ts";

const wrapperWorkflow: Workflow = { name: "wrap", version: "1.0.0", entry: "inner", nodes: [{ id: "inner", kind: "subgraph", workflow: "main" }], edges: [{ from: "inner", to: "END" }] };

const item = (key: string, workflows: Workflow[] = [mainWorkflow], root = "main"): Item => {
  const found = findItem(buildLevel(workflows, root), key);
  if (!found) throw new Error(`no item ${key}`);
  return found;
};

const row = (label: string): HTMLElement => {
  const cell = screen.getByText(label);
  const line = cell.parentElement;
  if (!line) throw new Error(`no row ${label}`);
  return line;
};

describe("Details", () => {
  test("keeps the raw error text of a failed step next to its short form", () => {
    const raw = '{"type":"http","status":429,"message":"rate limited","retryAfter":30}';
    renderWithViewer(<Details item={item("main/run")} />, { mode: "runs", run: { ...run, status: "failed", events: [...run.events, { at: run.events[0]!.at, type: "node_failed", node: "main/run", error: raw }] } });

    expect(screen.getByText("Failed: http 429: rate limited")).toHaveAttribute("title", raw);
  });

  test("names a script step an engine script and shows its operation", () => {
    renderWithViewer(<Details item={item("main/stop")} />);

    expect(screen.getByRole("heading", { name: "stop" })).toBeInTheDocument();
    expect(within(row("Kind")).getByText("engine script")).toBeInTheDocument();
    expect(within(row("Operation")).getByText("builtin.stop")).toBeInTheDocument();
  });

  test("shows the agent of an llm step with the skills it may use", () => {
    renderWithViewer(<Details item={item("main/run")} />);

    expect(screen.getByRole("heading", { name: "Agent: syncer" })).toBeInTheDocument();
    expect(screen.getByText("syncer description")).toBeInTheDocument();
    expect(screen.getByText("sync", { selector: "strong" })).toBeInTheDocument();
    expect(screen.getByText(/keeps sources in sync/)).toBeInTheDocument();
  });

  test("says when an agent declares no skills", () => {
    renderWithViewer(<Details item={item("main/team#two")} />);

    expect(screen.getByRole("heading", { name: "two (agent of team)" })).toBeInTheDocument();
    expect(screen.getByText("None declared.")).toBeInTheDocument();
  });

  test("shows the question an interrupt asks", () => {
    renderWithViewer(<Details item={item("main/ask")} />);

    expect(screen.getByRole("heading", { name: "Question to the user" })).toBeInTheDocument();
    expect(screen.getByText("Continue?")).toBeInTheDocument();
  });

  test("shows the active time of a step from the report and keeps the user wait apart", () => {
    renderWithViewer(<Details item={item("main/ask")} />, { mode: "runs", run, report });

    expect(within(row("Total")).getByText("1s")).toBeInTheDocument();
    const cells = within(screen.getByRole("columnheader", { name: "Waiting for answer" }).closest("table")!).getAllByRole("cell");
    expect(cells.map((cell) => cell.textContent).slice(2)).toEqual(["done", "1s", "1m 00s"]);
  });

  test("shows a team's wall time from the report, not the sum of its agents", () => {
    renderWithViewer(<Details item={item("main/team")} />, { mode: "runs", run, report });

    expect(within(row("Total")).getByText("29s")).toBeInTheDocument();
  });

  test("shows a subgraph's cost and time as the report sums them", () => {
    const bySubgraph = { "wrap/inner": { costUsd: 0.35, tokens: 3600, cacheTokens: 0, steps: 3, llmSteps: 3, unknownSteps: 1, costSource: "mixed" } };
    const passes = report.passes.map((pass) => ({ ...pass, node: pass.node.replace("main/", "wrap/inner/") }));
    renderWithViewer(<Details item={item("wrap/inner", [wrapperWorkflow, mainWorkflow], "wrap")} />, { mode: "runs", run, report: { ...report, bySubgraph, passes } });

    expect(within(row("Cost")).getByText("≥ $0.350000 (partial, 1 of 3 LLM steps unknown)")).toBeInTheDocument();
    expect(within(row("Steps")).getByText("3")).toBeInTheDocument();
    expect(within(row("Cost source")).getByText("mixed")).toBeInTheDocument();
    expect(within(row("Total")).getByText("1m 00s over 4 step runs inside")).toBeInTheDocument();
    expect(within(row("Waiting for answers")).getByText("1m 00s (not counted)")).toBeInTheDocument();
  });

  test("without a selected node summarizes the workflow configuration", () => {
    renderWithViewer(<Details item={null} />);

    expect(screen.getByRole("heading", { name: "main" })).toBeInTheDocument();
    expect(screen.getByText("Configuration only: no run, no cost.")).toBeInTheDocument();
  });
});

const AGENT_STEPS = [
  { id: "m1-scope", step: "m1-scope", title: "audit scope", changes: "audit scope", tool: "opencode", agents: ["syncer"], test: "plan-files", status: "applied", state: "applied", verdict: "first", deltaTokens: null, delta: null, totalTokens: 11564 },
  { id: "m5-optimizer", step: "m5-optimizer", title: "optimizer prompt", changes: "optimizer prompt", tool: "opencode", agents: [], test: "optimizer", status: "applied", state: "applied", verdict: "unchanged", deltaTokens: 0, delta: 0, totalTokens: 11564 },
  { id: "m2-skills", step: "m2-skills", title: "deny + allow list", changes: "deny + allow list", tool: "opencode", agents: ["syncer"], test: "audit tests", status: "applied", state: "applied", verdict: "improved", deltaTokens: -1576, delta: -1576, totalTokens: 9988 },
  { id: "m3-mcp", step: "m3-mcp", title: "MCP frozen", changes: "MCP frozen", tool: "opencode", agents: ["syncer"], test: "route test", status: "approved", state: "approved", verdict: null, deltaTokens: null, delta: null, totalTokens: null },
  { id: "m4-memory", step: "m4-memory", title: "plugin 0.3.1", changes: "plugin 0.3.1", tool: "opencode", agents: ["syncer"], test: "audit tests", status: "suggested", state: "suggested", verdict: null, deltaTokens: null, delta: null, totalTokens: null },
  { id: "codex-steps", step: "codex-steps", title: "codex backend", changes: "codex backend", tool: "codex", agents: [], test: null, status: "not-applicable", state: "not-applicable", verdict: null, deltaTokens: null, delta: null, totalTokens: null },
];

const detailsActionFor = (panel: HTMLElement, agent: string): HTMLElement => {
  let node: HTMLElement | null = within(panel).getByText(agent);
  while (node && node !== panel) {
    const buttons = within(node)
      .queryAllByRole("button")
      .filter((candidate) => /details/i.test(`${candidate.textContent ?? ""} ${candidate.getAttribute("aria-label") ?? ""}`));
    if (buttons.length === 1) {
      return buttons[0]!;
    }
    node = node.parentElement;
  }
  throw new Error(`no details action for the agent ${agent}`);
};

describe("Details agent steps", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/?mode=workflows&workflow=main");
    server.use(
      http.get(API.projects, () => HttpResponse.json(projectList)),
      http.get(API.agentSteps, () => HttpResponse.json({ steps: AGENT_STEPS })),
    );
  });

  const openAgentSteps = async (agent = "syncer"): Promise<HTMLElement> => {
    const user = userEvent.setup();
    render(<App />);
    const panel = await screen.findByRole("tabpanel");
    await within(panel).findByRole("heading", { name: /agents and skills/i });
    await user.click(detailsActionFor(panel, agent));
    return screen.findByRole("dialog");
  };

  test("every agent name in the details panel opens the measurement steps for that agent", async () => {
    const urls: string[] = [];
    server.use(
      http.get(API.agentSteps, ({ request }) => {
        urls.push(request.url);
        return HttpResponse.json({ steps: AGENT_STEPS });
      }),
    );
    const user = userEvent.setup();
    render(<App />);
    const panel = await screen.findByRole("tabpanel");
    await within(panel).findByRole("heading", { name: /agents and skills/i });

    const forReviewer = detailsActionFor(panel, "reviewer");
    const forSyncer = detailsActionFor(panel, "syncer");

    expect(forReviewer).toBeInTheDocument();
    await user.click(forSyncer);
    const dialog = await screen.findByRole("dialog");

    expect(dialog).toHaveTextContent(/syncer/);
    await waitFor(() => expect(urls).toHaveLength(1));
    const params = new URL(urls[0]!).searchParams;
    expect(params.get("projectId")).toBe("sample-app");
    expect(params.get("workflow")).toBe("main");
    expect(params.get("tool")).toBe("opencode");
  });

  test("the agent steps list each step with its state, gain and covering test", async () => {
    const dialog = await openAgentSteps();

    expect(within(dialog).getByRole("row", { name: /m1-scope/ })).toHaveTextContent(/applied/);
    expect(within(dialog).getByRole("row", { name: /m1-scope/ })).toHaveTextContent(/first/);
    expect(within(dialog).getByRole("row", { name: /m5-optimizer/ })).toHaveTextContent(/no change/);
    expect(within(dialog).getByRole("row", { name: /m2-skills/ })).toHaveTextContent(/1[ ,]?576/);
    expect(within(dialog).getByRole("row", { name: /m2-skills/ })).toHaveTextContent(/audit tests/);
    expect(within(dialog).getByRole("row", { name: /m3-mcp/ })).toHaveTextContent(/approved/);
    expect(within(dialog).getByRole("row", { name: /m3-mcp/ })).toHaveTextContent(/route test/);
    expect(within(dialog).getByRole("row", { name: /m4-memory/ })).toHaveTextContent(/suggested/);
    expect(within(within(dialog).getByRole("row", { name: /m4-memory/ })).getByLabelText("suggested, waiting")).toBeInTheDocument();
    expect(within(dialog).getByRole("row", { name: /codex-steps/ })).toHaveTextContent(/not.applicable/i);
  });

  test("an applied or an approved step is not selectable in the agent steps", async () => {
    const dialog = await openAgentSteps();

    for (const step of ["m1-scope", "m3-mcp"]) {
      const row = within(dialog).getByRole("row", { name: new RegExp(step) });
      for (const box of within(row).queryAllByRole("checkbox")) {
        expect(box, `${step} must not be selectable`).toBeDisabled();
      }
    }
  });
});
