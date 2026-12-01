import { http, HttpResponse } from "msw";
import { App } from "../src/App.tsx";
import type { RunDetail, RunListItem } from "../src/types.ts";
import { API, askingWorkflow, fireEvent, mainWorkflow, projectList, render, report, run, RUN_ID, runDetail, runListItem, screen, server, userEvent, waitFor } from "./test-utils/index.ts";

const STARTED_ID = "r-0000000f";

const startedItem: RunListItem = { ...runListItem, runId: STARTED_ID, goal: "Run main", status: "running" };
const startedDetail: RunDetail = { ...runDetail, run: { ...run, runId: STARTED_ID, goal: "Run main", status: "running" }, report: { ...report, runId: STARTED_ID } };

function openWorkflow(name: string): void {
  window.history.replaceState(null, "", `/?mode=workflows&workflow=${name}`);
}

/** Serves one check answer of the open workflow. */
function serveCheck(answer: { ok: boolean; errors: string[] }): void {
  server.use(http.get(API.workflowCheck("main"), () => HttpResponse.json({ name: "main", nodes: 4, edges: 5, ...answer })));
}

/** Records the body of every run start; the answer is a started run unless a test overrides it. */
function captureStarts(): unknown[] {
  const posted: unknown[] = [];
  server.use(
    http.post(API.runWorkflow, async ({ request }) => {
      posted.push(await request.json());
      return HttpResponse.json({ runId: STARTED_ID, status: "running", reused: false, workflow: "main", goal: "Run main" });
    }),
  );
  return posted;
}

describe("Workflow actions", () => {
  beforeEach(() => openWorkflow("main"));

  test("Validate shows the size of the checked workflow", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByTestId("validate-workflow"));

    expect(await screen.findByTestId("check-note")).toHaveTextContent("Valid: main · 4 nodes, 5 edges");
  });

  test("Validate reports the problems of the workflow instead", async () => {
    serveCheck({ ok: false, errors: ["main: node run has no description"] });
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByTestId("validate-workflow"));

    expect(await screen.findByTestId("check-note")).toHaveTextContent("main: node run has no description");
    expect(screen.queryByText(/^Valid:/)).not.toBeInTheDocument();
  });

  test("a failed check shows the server error", async () => {
    server.use(http.get(API.workflowCheck("main"), () => HttpResponse.json({ error: "no workflows folder" }, { status: 500 })));
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByTestId("validate-workflow"));

    expect(await screen.findByTestId("check-note")).toHaveTextContent("/workflows/main/check: 500 (no workflows folder)");
  });

  test("Run starts the workflow and offers the started run", async () => {
    const posted = captureStarts();
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByTestId("run-workflow"));
    expect(screen.getByTestId("run-goal")).toHaveValue("Run main");
    await user.click(screen.getByTestId("run-start"));

    expect(await screen.findByText("Started run r-0000000f on main.")).toBeInTheDocument();
    expect(posted).toEqual([{ workflow: "main", goal: "Run main", input: {} }]);

    server.use(
      http.get(API.runs, () => HttpResponse.json([startedItem, runListItem])),
      http.get(API.run(STARTED_ID), () => HttpResponse.json(startedDetail)),
    );
    await user.click(screen.getByTestId("open-started-run"));

    expect(await screen.findByRole("heading", { name: `Run ${STARTED_ID}` })).toBeInTheDocument();
    expect(screen.getByTestId("view-mode-runs")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("run-select")).toHaveValue(STARTED_ID);
  });

  test("the form sends the selected project and the parsed inputs", async () => {
    server.use(http.get(API.projects, () => HttpResponse.json(projectList)));
    const posted = captureStarts();
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByTestId("run-workflow"));
    await screen.findByRole("option", { name: "sample-app" });
    await user.selectOptions(screen.getByTestId("run-project"), "sample-app");
    fireEvent.change(screen.getByTestId("run-input"), { target: { value: '{"marketplace": "/tmp/m", "fresh": true}' } });
    await user.click(screen.getByTestId("run-start"));

    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({ workflow: "main", goal: "Run main", projectId: "sample-app", input: { marketplace: "/tmp/m", fresh: true } });
  });

  test("inputs that are not a JSON object are refused before any request", async () => {
    const posted = captureStarts();
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByTestId("run-workflow"));
    fireEvent.change(screen.getByTestId("run-input"), { target: { value: "[]" } });
    await user.click(screen.getByTestId("run-start"));

    expect(await screen.findByText("Inputs must be a JSON object.")).toBeInTheDocument();
    expect(posted).toHaveLength(0);
  });

  test("a run that cannot start says why and keeps the form", async () => {
    server.use(http.post(API.runWorkflow, () => HttpResponse.json({ error: "workflow main is not installed" }, { status: 409 })));
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByTestId("run-workflow"));
    await user.click(screen.getByTestId("run-start"));

    expect(await screen.findByText("workflow main is not installed")).toBeInTheDocument();
    expect(screen.getByTestId("run-goal")).toBeInTheDocument();
    expect(screen.getByTestId("run-start")).toBeInTheDocument();
  });

  test("Cancel hides the form without a request", async () => {
    const posted = captureStarts();
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByTestId("run-workflow"));
    expect(screen.getByTestId("run-goal")).toBeVisible();
    await user.click(screen.getByTestId("run-cancel"));

    expect(screen.getByTestId("run-goal")).not.toBeVisible();
    expect(posted).toHaveLength(0);
  });

  test("reopening the form keeps what was typed", async () => {
    const posted = captureStarts();
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByTestId("run-workflow"));
    fireEvent.change(screen.getByTestId("run-goal"), { target: { value: "Check the plan" } });
    await user.click(screen.getByTestId("run-cancel"));
    await user.click(screen.getByTestId("run-workflow"));

    expect(screen.getByTestId("run-goal")).toHaveValue("Check the plan");
    expect(posted).toHaveLength(0);
  });

  test("a check note belongs to the workflow it checked", async () => {
    server.use(http.get(API.workflows, () => HttpResponse.json([mainWorkflow, askingWorkflow])));
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByTestId("validate-workflow"));
    expect(await screen.findByTestId("check-note")).toHaveTextContent("Valid: main · 4 nodes, 5 edges");

    await user.selectOptions(screen.getByTestId("workflow-select"), "asking");

    expect(screen.queryByTestId("check-note")).not.toBeInTheDocument();
  });

  test("a start note belongs to the workflow it started", async () => {
    server.use(http.get(API.workflows, () => HttpResponse.json([mainWorkflow, askingWorkflow])));
    captureStarts();
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByTestId("run-workflow"));
    await user.click(screen.getByTestId("run-start"));
    expect(await screen.findByText("Started run r-0000000f on main.")).toBeInTheDocument();

    await user.click(screen.getByTestId("run-cancel"));
    await user.selectOptions(screen.getByTestId("workflow-select"), "asking");
    await user.click(screen.getByTestId("run-workflow"));

    expect(screen.queryByText("Started run r-0000000f on main.")).not.toBeInTheDocument();
    expect(screen.getByTestId("run-goal")).toHaveValue("Run asking");
  });
});
