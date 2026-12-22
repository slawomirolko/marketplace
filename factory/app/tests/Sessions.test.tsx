import { http, HttpResponse } from "msw";
import { App } from "../src/App.tsx";
import type { RunData, RunDetail } from "../src/types.ts";
import {
  act,
  API,
  cleanup,
  CODEX_SESSION,
  deferred,
  NO_SESSION_REASON,
  OPENCODE_ATTACHMENT,
  OPENCODE_MEASUREMENT,
  OPENCODE_MEASUREMENTS_WITHOUT_TIME,
  OPENCODE_SESSION,
  OPENCODE_SESSION_WITHOUT_ACTIVITY,
  report,
  render,
  runWith,
  screen,
  server,
  settleNetwork,
  userEvent,
  within,
} from "./test-utils/index.ts";
import type { SessionAttachmentFixture, SessionCandidateFixture } from "./test-utils/index.ts";

const DIAGNOSE_RUN = "r-0000diag";
const ENGLISH_DATE_TIME = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "medium" });

function englishDateTime(iso: string): string {
  return ENGLISH_DATE_TIME.format(new Date(iso));
}

function openSessions(): void {
  window.history.replaceState(null, "", "/?mode=sessions");
}

function sessionsView(candidates: SessionCandidateFixture[], attachment: SessionAttachmentFixture | null = null, reason: string | null = null) {
  return http.get(API.sessions, () => HttpResponse.json({ candidates, attachment, reason }));
}

function diagnoseRun(events: RunData["events"]): RunDetail {
  return { run: runWith(events, { runId: DIAGNOSE_RUN, status: "running" }), report };
}

interface StreamScript {
  first: RunData["events"];
  until?: Promise<void>;
  last?: RunData["events"];
}

function streamOf({ first, until, last = [] }: StreamScript): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    async start(controller) {
      const send = (events: RunData["events"]) => {
        for (const event of events) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        }
      };
      send(first);
      if (!until) {
        return;
      }
      await until;
      send(last);
      controller.close();
    },
  });
  return new HttpResponse(body, { headers: { "content-type": "text/event-stream" } });
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function runDiagnosis(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  const activity = await screen.findByRole("region", { name: "Session activity" });
  await user.click(within(activity).getByRole("button", { name: "Run diagnosis" }));
}

describe("Sessions", () => {
  test("renders the detected OpenCode sessions in sessions mode", async () => {
    openSessions();
    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByRole("radio", { name: "OpenCode" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Codex" })).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: "OpenCode" }));

    const row = await screen.findByRole("row", { name: new RegExp(OPENCODE_SESSION.title) });
    expect(within(row).getByText(OPENCODE_SESSION.projectPath)).toBeInTheDocument();
    expect(within(row).getByText(OPENCODE_SESSION.title)).toBeInTheDocument();
    expect(within(row).getByText(OPENCODE_SESSION.model)).toBeInTheDocument();
    expect(within(row).getByText(englishDateTime(OPENCODE_SESSION.lastActivity))).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: /attach/i })).toBeInTheDocument();
  });

  test("renders a Codex session with its title, model and last activity from the index", async () => {
    openSessions();
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("radio", { name: "Codex" }));

    const row = await screen.findByRole("row", { name: new RegExp(CODEX_SESSION.title) });
    expect(within(row).getByText(CODEX_SESSION.projectPath)).toBeInTheDocument();
    expect(within(row).getByText(CODEX_SESSION.title)).toBeInTheDocument();
    expect(within(row).getByText(CODEX_SESSION.model)).toBeInTheDocument();
    expect(within(row).getByText(englishDateTime(CODEX_SESSION.lastActivity))).toBeInTheDocument();
    expect(within(row).getByText("unknown")).toBeInTheDocument();
  });

  test("shows the empty and error text when no session is detected", async () => {
    openSessions();
    const user = userEvent.setup();
    server.use(sessionsView([], null, NO_SESSION_REASON));
    render(<App />);

    await user.click(await screen.findByRole("radio", { name: "OpenCode" }));

    expect(await screen.findByText(NO_SESSION_REASON)).toBeInTheDocument();
    await settleNetwork();
    expect(screen.queryByRole("button", { name: /attach/i })).not.toBeInTheDocument();

    cleanup();
    server.use(http.get(API.sessions, () => HttpResponse.json({ error: "opencode session list failed" }, { status: 500 })));
    render(<App />);

    expect(await screen.findByRole("alert")).toHaveTextContent("opencode session list failed");
  });

  test("shows the Factory step from the stream while session activity stays separate", async () => {
    openSessions();
    const user = userEvent.setup();
    server.use(
      sessionsView([OPENCODE_SESSION], OPENCODE_ATTACHMENT),
      http.post(API.diagnoseSession, () => HttpResponse.json({ runId: DIAGNOSE_RUN, status: "running", reused: false })),
      http.get(API.run(DIAGNOSE_RUN), () => HttpResponse.json(diagnoseRun([]))),
      http.get(API.runStream(DIAGNOSE_RUN), () => streamOf({ first: [{ at: "2026-12-22T10:00:02.000Z", type: "node_started", node: "session-diagnose/collect", visit: 1 }] })),
    );
    render(<App />);

    await runDiagnosis(user);

    const activity = screen.getByRole("region", { name: "Session activity" });
    expect(within(activity).getByText(OPENCODE_SESSION.title)).toBeInTheDocument();
    const progress = await screen.findByRole("region", { name: "Factory progress" });
    expect(await within(progress).findByText(/collect/)).toBeInTheDocument();
    expect(within(progress).queryByText(OPENCODE_SESSION.title)).not.toBeInTheDocument();
    expect(within(activity).queryByText(/collect/)).not.toBeInTheDocument();
  });

  test("keeps the stream open until the run ends and shows no fallback note", async () => {
    openSessions();
    const user = userEvent.setup();
    const finishRun = deferred();
    const readRun = deferred();
    let runReads = 0;
    const doneRun: RunDetail = { run: runWith([], { runId: DIAGNOSE_RUN, status: "done" }), report };
    server.use(
      sessionsView([OPENCODE_SESSION], OPENCODE_ATTACHMENT),
      http.post(API.diagnoseSession, () => HttpResponse.json({ runId: DIAGNOSE_RUN, status: "running", reused: false })),
      http.get(API.run(DIAGNOSE_RUN), async () => {
        runReads += 1;
        await readRun.promise;
        return HttpResponse.json(doneRun);
      }),
      http.get(API.runStream(DIAGNOSE_RUN), () =>
        streamOf({
          first: [{ at: "2026-12-22T10:00:02.000Z", type: "node_started", node: "session-diagnose/collect", visit: 1 }],
          until: finishRun.promise,
          last: [{ at: "2026-12-22T10:00:03.000Z", type: "run_completed" }],
        }),
      ),
    );
    render(<App liveRefreshMs={25} />);

    await runDiagnosis(user);

    const progress = await screen.findByRole("region", { name: "Factory progress" });
    expect(await within(progress).findByText(/collect/)).toBeInTheDocument();

    readRun.resolve();
    await settleNetwork();

    finishRun.resolve();
    await act(() => pause(200));

    expect(screen.queryByText(/stream unavailable, polling/i)).not.toBeInTheDocument();
    const readsAtClose = runReads;
    await act(() => pause(150));
    expect(runReads).toBe(readsAtClose);
  });

  test("shows unknown instead of the epoch for a null last activity and a null measurement time", async () => {
    openSessions();
    const user = userEvent.setup();
    server.use(
      sessionsView([OPENCODE_SESSION_WITHOUT_ACTIVITY], OPENCODE_ATTACHMENT),
      http.get(API.sessionMeasurements, () => HttpResponse.json(OPENCODE_MEASUREMENTS_WITHOUT_TIME)),
    );
    render(<App />);

    await user.click(await screen.findByRole("radio", { name: "OpenCode" }));

    const row = await screen.findByRole("row", { name: new RegExp(OPENCODE_SESSION.title) });
    expect(within(row).queryByText(/1970/)).not.toBeInTheDocument();
    expect(within(row).getByText("unknown")).toBeInTheDocument();

    const activity = screen.getByRole("region", { name: "Session activity" });
    const measurement = await within(activity).findByRole("row", { name: new RegExp(OPENCODE_MEASUREMENT.requestId) });
    expect(within(measurement).queryByText(/1970/)).not.toBeInTheDocument();
    expect(within(measurement).getByText("unknown")).toBeInTheDocument();
  });

  test("says it fell back to polling when the stream fails", async () => {
    openSessions();
    const user = userEvent.setup();
    server.use(
      sessionsView([OPENCODE_SESSION], OPENCODE_ATTACHMENT),
      http.post(API.diagnoseSession, () => HttpResponse.json({ runId: DIAGNOSE_RUN, status: "running", reused: false })),
      http.get(API.run(DIAGNOSE_RUN), () => HttpResponse.json(diagnoseRun([{ at: "2026-12-22T10:00:02.000Z", type: "node_started", node: "session-diagnose/collect", visit: 1 }]))),
      http.get(API.runStream(DIAGNOSE_RUN), () => HttpResponse.json({ error: "stream closed" }, { status: 503 })),
    );
    render(<App />);

    await runDiagnosis(user);

    expect(await screen.findByText(/stream unavailable, polling/i)).toBeInTheDocument();
    const progress = screen.getByRole("region", { name: "Factory progress" });
    expect(within(progress).getByText(/collect/)).toBeInTheDocument();
    const activity = screen.getByRole("region", { name: "Session activity" });
    expect(within(activity).queryByText(/collect/)).not.toBeInTheDocument();
  });
});
