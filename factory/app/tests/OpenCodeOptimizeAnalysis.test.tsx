import { http, HttpResponse } from "msw";
import { App } from "../src/App.tsx";
import {
  API,
  analysisRun,
  BASELINE_STAGE,
  chooseProject,
  confirmButton,
  CONSENT_NOT_RECORDED,
  MEASURED_STAGE,
  openSteps,
  openTab,
  render,
  SANDBOX_EVIDENCE_RUN,
  screen,
  serveAnalysis,
  serveAudit,
  serveHistory,
  serveInstalled,
  server,
  stoppedRun,
  STEPS,
  stepsTable,
  userEvent,
  waitFor,
  within,
} from "./test-utils/index.ts";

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
        { ...MEASURED_STAGE, stage: "m2-skills", metrics: { ...MEASURED_STAGE.metrics, capturedTokens: 3818, deltaVsBaseline: 0 } },
        { ...MEASURED_STAGE, stage: "m4-memory", metrics: { ...MEASURED_STAGE.metrics, capturedTokens: 4200, deltaVsBaseline: 382 } },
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
    const measuredRun = SANDBOX_EVIDENCE_RUN;
    server.use(http.get(API.analysisHistory, () => HttpResponse.json({ runs: [measuredRun], lastRun: { ...measuredRun, stale: false, changedFiles: [] } })));
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    const evidence = await within(panel).findByRole("list", { name: /sandbox evidence/i });
    await waitFor(() => expect(evidence).toHaveTextContent(/baseline done · checks passed · 43 requests/));
    expect(evidence).toHaveTextContent(/m2-skills done · checks passed · 39 requests/);
    expect(evidence).toHaveTextContent(/changes hello\.txt/);
    expect(evidence).toHaveTextContent(/PR #1 Add Hello World/);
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
      steps: STEPS.map((row) =>
        row.step === "m2-skills" ? { ...row, state: "applied", status: "applied", totalTokens: 11564, total: 11564, deltaTokens: -1576, delta: -1576, verdict: "improved" } : row,
      ),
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
