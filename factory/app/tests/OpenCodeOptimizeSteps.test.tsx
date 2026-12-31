import { http, HttpResponse } from "msw";
import { App } from "../src/App.tsx";
import {
  API,
  chooseProject,
  dismissButton,
  fireEvent,
  openSteps,
  openTab,
  render,
  SANDBOX_EVIDENCE_RUN,
  screen,
  serveAudit,
  serveInstalled,
  server,
  STEPS,
  stepsTable,
  userEvent,
  waitFor,
  within,
} from "./test-utils/index.ts";

describe("OpenCode optimize steps", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/?mode=workflows&workflow=main");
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
    expect(within(table).getByRole("columnheader", { name: /^requests$/i })).toBeInTheDocument();
    expect(within(table).getByRole("columnheader", { name: /^workflow$/i })).toBeInTheDocument();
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

    expect(
      within(first)
        .getAllByRole("cell")
        .some((cell) => cell.textContent?.trim() === "—"),
    ).toBe(true);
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

  test("the steps panel lists the sandbox evidence of completed measured stages", async () => {
    serveInstalled();
    serveAudit();
    const measuredRun = SANDBOX_EVIDENCE_RUN;
    server.use(http.get(API.analysisHistory, () => HttpResponse.json({ runs: [measuredRun], lastRun: { ...measuredRun, stale: false, changedFiles: [] } })));
    const user = userEvent.setup();
    render(<App />);
    const panel = await openTab(user);
    await chooseProject(user, panel);

    const evidence = await within(panel).findByRole("list", { name: /sandbox evidence/i });
    expect(evidence).toHaveTextContent(/baseline done · checks passed · 43 requests · changes hello\.txt · PR #1 Add Hello World/);
    expect(evidence).toHaveTextContent(/m2-skills done · checks passed · 39 requests · changes hello\.txt/);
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
