import { readFileSync } from "node:fs";
import path from "node:path";
import { http, HttpResponse } from "msw";
import { App } from "../src/App.tsx";
import {
  API,
  OPENCODE_ATTACHMENT,
  OPENCODE_MEASUREMENT,
  OPENCODE_SESSION,
  render,
  report,
  runWith,
  screen,
  server,
  userEvent,
  within,
} from "./test-utils/index.ts";
import type { SessionCandidateFixture, SessionMeasurementsFixture } from "./test-utils/index.ts";

const DIAGNOSE_RUN = "r-0000diag";
const TIMESTAMP = "2026-12-22T15:28:27Z";
const ENGLISH_DATE = /^[A-Z][a-z]{2} \d{1,2}, 2026,/;
const POLISH_DATE = /^\d{2}\.\d{2}\.\d{4}/;
const POLISH_INTERFACE_WORDS = ["Sesje", "Dołącz", "Podłącz", "Uruchom", "Brak", "nieznany", "Pomiary", "Koszt", "Źródło", "Wejście", "Wyjście", "Czas", "Stan"];
const BUILT_PAGE = readFileSync(path.join(process.cwd(), "dist", "index.html"), "utf8");
const SESSION_TABLE_LABELS = ["Project", "Title", "Model", "State", "Last activity"];
const MEASUREMENT_TABLE_LABELS = ["Request", "Time", "Model", "State", "Input", "Output", "Reasoning", "Cache read", "Cache write", "Cost", "Context", "Source", "Provenance"];

const SESSION = { ...OPENCODE_SESSION, lastActivity: TIMESTAMP } satisfies SessionCandidateFixture;
const POLISH_TITLED_SESSION = { ...SESSION, title: "Sesje w próbnym projekcie" } satisfies SessionCandidateFixture;
const MEASUREMENTS: SessionMeasurementsFixture = {
  summary: { ...SESSION, requests: 1, lastRequestAt: TIMESTAMP },
  records: [{ ...OPENCODE_MEASUREMENT, at: TIMESTAMP }],
};

function openSessions(): void {
  window.history.replaceState(null, "", "/?mode=sessions");
}

function sessionsView(candidates: SessionCandidateFixture[]) {
  return http.get(API.sessions, () => HttpResponse.json({ candidates, attachment: OPENCODE_ATTACHMENT, reason: null }));
}

const diagnoseHandlers = [
  http.post(API.diagnoseSession, () => HttpResponse.json({ runId: DIAGNOSE_RUN, status: "running", reused: false })),
  http.get(API.run(DIAGNOSE_RUN), () => HttpResponse.json({ run: runWith([], { runId: DIAGNOSE_RUN, status: "done" }), report })),
  http.get(API.runStream(DIAGNOSE_RUN), () => HttpResponse.json({ error: "stream unavailable" }, { status: 503 })),
];

function interfaceChromeText(): string {
  const list = screen.getByRole("region", { name: "Detected sessions" });
  const activity = screen.getByRole("region", { name: "Session activity" });
  const progress = screen.getByRole("region", { name: "Factory progress" });
  const chrome: Element[] = [
    document.querySelector("header") as Element,
    within(list).getByRole("radiogroup", { name: "Session tool" }),
    within(list).getByRole("heading", { name: "Sessions" }),
    ...within(list).getAllByRole("columnheader"),
    ...within(list).getAllByRole("button"),
    within(activity).getByRole("heading", { name: "Session activity" }),
    ...within(activity).getAllByRole("columnheader"),
    ...within(activity).getAllByRole("button"),
    progress,
  ];
  return chrome.map((node) => node.textContent ?? "").join(" | ");
}

function dateCells(): Element[] {
  const list = screen.getByRole("region", { name: "Detected sessions" });
  const activity = screen.getByRole("region", { name: "Session activity" });
  const activityDate = within(list)
    .getAllByRole("row")
    .slice(1)
    .map((row) => within(row).getAllByRole("cell")[4] as Element);
  const measurementDate = within(activity)
    .getAllByRole("row")
    .slice(1)
    .map((row) => within(row).getAllByRole("cell")[1] as Element);
  return [...activityDate, ...measurementDate];
}

async function startDiagnosis(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  const activity = screen.getByRole("region", { name: "Session activity" });
  await user.click(within(activity).getByRole("button", { name: "Run diagnosis" }));
  return screen.findByRole("region", { name: "Factory progress" });
}

describe("Sessions in English", () => {
  test("renders the sessions chrome and dates in english", async () => {
    openSessions();
    const user = userEvent.setup();
    server.use(sessionsView([SESSION]), http.get(API.sessionMeasurements, () => HttpResponse.json(MEASUREMENTS)), ...diagnoseHandlers);
    render(<App />);

    expect(await screen.findByRole("heading", { name: "Sessions" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "OpenCode" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Codex" })).toBeInTheDocument();

    const list = screen.getByRole("region", { name: "Detected sessions" });
    const row = await within(list).findByRole("row", { name: new RegExp(SESSION.title) });
    for (const label of SESSION_TABLE_LABELS) {
      expect(within(list).getByRole("columnheader", { name: label })).toBeInTheDocument();
    }

    expect(within(row).getByRole("button", { name: "Attach" })).toBeInTheDocument();

    const activity = screen.getByRole("region", { name: "Session activity" });
    expect(within(activity).getByRole("button", { name: "Run diagnosis" })).toBeInTheDocument();
    const measurements = await within(activity).findByRole("table", { name: "Measurements" });
    for (const label of MEASUREMENT_TABLE_LABELS) {
      expect(within(measurements).getByRole("columnheader", { name: label })).toBeInTheDocument();
    }

    const lastActivity = within(row).getAllByRole("cell")[4] as HTMLElement;
    expect(lastActivity.textContent ?? "").toMatch(ENGLISH_DATE);
    expect(lastActivity.textContent ?? "").not.toMatch(POLISH_DATE);

    const measuredAt = within(measurements).getAllByRole("row")[1] as HTMLElement;
    const time = within(measuredAt).getAllByRole("cell")[1] as HTMLElement;
    expect(time.textContent ?? "").toMatch(ENGLISH_DATE);
    expect(time.textContent ?? "").not.toMatch(POLISH_DATE);

    const progress = await startDiagnosis(user);
    expect(within(progress).getByRole("heading", { name: "Factory progress" })).toBeInTheDocument();
    expect(BUILT_PAGE).toContain('<html lang="en">');
  });

  test("shows no polish interface text", async () => {
    openSessions();
    const user = userEvent.setup();
    server.use(sessionsView([POLISH_TITLED_SESSION]), http.get(API.sessionMeasurements, () => HttpResponse.json(MEASUREMENTS)), ...diagnoseHandlers);
    render(<App />);

    const list = await screen.findByRole("region", { name: "Detected sessions" });
    const row = await within(list).findByRole("row", { name: new RegExp(POLISH_TITLED_SESSION.title) });
    expect(row).toHaveTextContent("Sesje");
    await startDiagnosis(user);

    const chrome = interfaceChromeText();
    for (const word of POLISH_INTERFACE_WORDS) {
      expect(chrome).not.toContain(word);
    }
    for (const cell of dateCells()) {
      expect(cell.textContent ?? "").not.toMatch(POLISH_DATE);
    }
  });
});
