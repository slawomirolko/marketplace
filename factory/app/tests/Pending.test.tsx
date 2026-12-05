import { http, HttpResponse } from "msw";
import { PendingDecisions } from "../src/Pending.tsx";
import { READ_ONLY_NOTE } from "../src/api.ts";
import type { PendingDecision } from "../src/types.ts";
import { API, render, screen, server, settleNetwork, userEvent, waitFor, within } from "./test-utils/index.ts";

function serveRun(runId: string, options: { events?: object[]; ledger?: object[]; status?: string } = {}) {
  return http.get(API.run(runId), () =>
    HttpResponse.json({
      run: { runId, goal: "", status: options.status ?? "running", ledger: options.ledger ?? [], events: options.events ?? [], pendingWorkItems: [] },
      report: {},
      questions: [],
    }),
  );
}

const decision: PendingDecision = {
  runId: "r-0000abcd",
  goal: "Upstream skill:sample-skill changed",
  workflow: "olko-marketplace-upstream",
  questionId: "q-upstream-decision",
  text: "skill:sample-skill changed in a project.\nok: open a draft PR.\nno: never ask again.",
  allowed: ["ok", "no"],
};

describe("PendingDecisions", () => {
  test("renders nothing when no run waits for a decision", async () => {
    let listed = 0;
    server.use(
      http.get(API.pending, () => {
        listed += 1;
        return HttpResponse.json([]);
      }),
    );
    const { container } = render(<PendingDecisions onOpenRun={() => undefined} />);

    await waitFor(() => expect(listed).toBe(1));
    await settleNetwork();
    expect(container).toBeEmptyDOMElement();
  });

  test("shows each waiting question with one button per allowed answer and posts the chosen one", async () => {
    const posted: { url: string; action: string | null }[] = [];
    server.use(
      http.get(API.pending, () => HttpResponse.json([decision])),
      http.post(API.answer(decision.runId), ({ request }) => {
        posted.push({ url: request.url, action: request.headers.get("x-factory-action") });
        return HttpResponse.json([]);
      }),
      serveRun(decision.runId),
    );
    const user = userEvent.setup();
    render(<PendingDecisions onOpenRun={() => undefined} />);

    expect(await screen.findByText("Waiting for your decision (1)")).toBeInTheDocument();
    expect(screen.getByText(/never ask again/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "no" }));

    expect(posted).toHaveLength(1);
    expect(posted[0]?.action).toBe("answer");
    const url = new URL(posted[0]!.url);
    expect(url.searchParams.get("question")).toBe("q-upstream-decision");
    expect(url.searchParams.get("answer")).toBe("no");
    await waitFor(() => expect(screen.queryByText(/Waiting for your decision/)).not.toBeInTheDocument());
  });

  test("a long question shows the ask first and hides the agent report behind a disclosure", async () => {
    const long: PendingDecision = {
      ...decision,
      allowed: ["continue", "stop"],
      text: "agents/x.md is still open after three rounds:\nI checked the workflows.\n\nFindings:\n\n- one\n\nverify | pass | 0 | 0\nContinue with the next source, or stop?",
    };
    server.use(http.get(API.pending, () => HttpResponse.json([long])), serveRun(long.runId));
    render(<PendingDecisions onOpenRun={() => undefined} />);

    expect(await screen.findByText("Continue with the next source, or stop?")).toBeInTheDocument();
    expect(screen.getByText(/still open after three rounds/)).toBeInTheDocument();
    const disclosure = screen.getByText("Report from the run (4 lines)").closest("details");
    expect(disclosure).not.toBeNull();
    expect(disclosure).not.toHaveAttribute("open");
    expect(within(disclosure as HTMLElement).getByText(/Findings:/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "continue" })).toBeInTheDocument();
  });

  test("groups the three rounds of a source and says how its gaps moved", async () => {
    const long: PendingDecision = {
      ...decision,
      allowed: ["continue", "stop"],
      text: "agents/x.md is still open after three rounds:\nI checked the workflows.\n\nFindings:\n\n- one\n\nverify | pass | 0 | 0\nContinue with the next source, or stop?",
    };
    const ledger = [
      { at: "1", nodePath: "olko-workflow-sync/map", output: "Changed files:\n- `factory/workflows/a.yaml`\n\nmapping | changed | 1 | valid: true | first try" },
      { at: "2", nodePath: "olko-workflow-sync/verify", output: "yaml: a: a gap\nverify | fail | 1 | 0" },
      { at: "3", nodePath: "olko-workflow-sync/map", output: "Changed files:\n- `factory/workflows/a.yaml`\n\nmapping | changed | 2 | valid: true | second try" },
      { at: "4", nodePath: "olko-workflow-sync/verify", output: "yaml: a: more gaps\nverify | fail | 4 | 0" },
      { at: "5", nodePath: "olko-workflow-sync/map", output: "Changed files:\n- `factory/workflows/a.yaml`\n- `factory/workflows/b.yaml`\n\nmapping | changed | 3 | valid: true | third try" },
      { at: "6", nodePath: "olko-workflow-sync/verify", output: "the rules are covered\nverify | pass | 0 | 0" },
    ];
    server.use(http.get(API.pending, () => HttpResponse.json([long])), serveRun(long.runId, { ledger }));
    render(<PendingDecisions onOpenRun={() => undefined} />);

    expect(await screen.findByText("3 rounds on the same source: YAML gaps 1 → 4 → 0; the verifier passed on the last round.")).toBeInTheDocument();
    expect(screen.getByText("Round 3")).toBeInTheDocument();
    expect(screen.getByText("Continue with the next source, or stop?")).toBeInTheDocument();
    expect(screen.queryByText(/Report from the run/)).toBeNull();
    expect(screen.getByRole("button", { name: "continue" })).toBeInTheDocument();
  });

  test("keeps the answered run on screen and names the step it works on", async () => {
    const long: PendingDecision = {
      ...decision,
      allowed: ["continue", "stop"],
      text: "agents/x.md is still open after three rounds:\nI checked the workflows.\n\nFindings:\n\n- one\n\nverify | pass | 0 | 0\nContinue with the next source, or stop?",
    };
    const events = [
      { at: "1", type: "node_started", node: "olko-workflow-sync/ask-open", visit: 1 },
      { at: "2", type: "node_completed", node: "olko-workflow-sync/ask-open", visit: 1 },
      { at: "3", type: "node_started", node: "olko-workflow-sync/diff", visit: 1 },
    ];
    server.use(
      http.get(API.pending, () => HttpResponse.json([long])),
      http.post(API.answer(long.runId), () => HttpResponse.json([])),
      serveRun(long.runId, { events }),
    );
    const user = userEvent.setup();
    render(<PendingDecisions onOpenRun={() => undefined} />);

    await user.click(await screen.findByRole("button", { name: "continue" }));

    expect(await screen.findByText("Your answer was sent")).toBeInTheDocument();
    expect(screen.getByText(/You answered/)).toHaveTextContent("continue");
    await waitFor(() => expect(screen.getByTestId(`pending-follow-${long.runId}`)).toHaveTextContent("Working on diff"));
  });

  test("a free-text question starts with the suggestion and posts the edited answer", async () => {
    const freeText: PendingDecision = {
      runId: "r-0000abcd",
      goal: "Resolve agent:olko-dotnet-auditor",
      workflow: "olko-marketplace-skill-sync",
      questionId: "q-sync-5",
      text: "The local and marketplace copies both have content the other lacks.",
      allowed: [],
      default: "Take the local copy as the base and keep the marketplace sentence about a data-only carrier type.",
    };
    const posted: string[] = [];
    server.use(
      http.get(API.pending, () => HttpResponse.json([freeText])),
      http.post(API.answer(freeText.runId), ({ request }) => {
        posted.push(new URL(request.url).searchParams.get("answer") ?? "");
        return HttpResponse.json([]);
      }),
      serveRun(freeText.runId),
    );
    const user = userEvent.setup();
    render(<PendingDecisions onOpenRun={() => undefined} />);

    const field = await screen.findByRole("textbox", { name: "Your answer" });
    expect(field).toHaveValue(freeText.default);
    await user.clear(field);
    await user.type(field, "Keep both: local base plus the carrier sentence.");
    await user.click(screen.getByRole("button", { name: "Answer" }));

    expect(posted).toEqual(["Keep both: local base plus the carrier sentence."]);
  });

  test("shows the server's error and keeps the question when the answer is refused", async () => {
    server.use(
      http.get(API.pending, () => HttpResponse.json([decision])),
      http.post(API.answer(decision.runId), () => HttpResponse.json({ error: "answer it in the session that owns it" }, { status: 409 })),
    );
    const user = userEvent.setup();
    render(<PendingDecisions onOpenRun={() => undefined} />);

    await user.click(await screen.findByRole("button", { name: "ok" }));

    expect(await screen.findByText("answer it in the session that owns it")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "ok" })).toBeInTheDocument();
  });

  test("an answer that fails with an HTML page shows its status", async () => {
    server.use(
      http.get(API.pending, () => HttpResponse.json([decision])),
      http.post(API.answer(decision.runId), () => new HttpResponse("<html>bad gateway</html>", { status: 502 })),
    );
    const user = userEvent.setup();
    render(<PendingDecisions onOpenRun={() => undefined} />);

    await user.click(await screen.findByRole("button", { name: "ok" }));

    expect(await screen.findByText("answer failed: 502")).toBeInTheDocument();
  });

  test("an answer refused for the missing token says that the viewer is read-only", async () => {
    server.use(
      http.get(API.pending, () => HttpResponse.json([decision])),
      http.post(API.answer(decision.runId), () => HttpResponse.json({ error: "unauthorized" }, { status: 401 })),
    );
    const user = userEvent.setup();
    render(<PendingDecisions onOpenRun={() => undefined} />);

    await user.click(await screen.findByRole("button", { name: "ok" }));

    expect(await screen.findByText(READ_ONLY_NOTE)).toBeInTheDocument();
  });

  test("a failing pending list is named instead of looking like no question", async () => {
    server.use(http.get(API.pending, () => HttpResponse.json({ error: "runs folder unreadable" }, { status: 500 })));
    render(<PendingDecisions onOpenRun={() => undefined} />);

    expect(await screen.findByText("Could not load the pending decisions: /pending: 500 (runs folder unreadable)")).toBeInTheDocument();
  });

  test("opens the run when its id is clicked", async () => {
    server.use(http.get(API.pending, () => HttpResponse.json([decision])));
    const opened: string[] = [];
    const user = userEvent.setup();
    render(<PendingDecisions onOpenRun={(id) => opened.push(id)} />);

    await user.click(await screen.findByRole("button", { name: decision.runId }));

    expect(opened).toEqual([decision.runId]);
  });

  describe("a multiple question", () => {
    const mergeQuestion: PendingDecision = {
      runId: "r-0000merg",
      goal: "Merge updates of sample-app",
      workflow: "olko-marketplace-merge",
      questionId: "q-merge",
      text: "Which updates should be applied?",
      allowed: ["skill:sample-a", "skill:sample-b"],
      multiple: true,
      items: [
        { id: "skill:sample-a", label: "skill sample-a: clean merge", detail: "@@ -1 +1 @@\n-old line\n+new line", checked: true },
        { id: "skill:sample-b", label: "skill sample-b: 1 conflict", detail: "conflict reason", checked: false },
        { id: "agent:sample-agent", label: "agent sample-agent: push local change", detail: "no newer marketplace version", checked: false, upload: true },
      ],
    };

    function serveMerge(answers: string[]) {
      server.use(
        http.get(API.pending, () => HttpResponse.json([mergeQuestion])),
        http.post(API.answer(mergeQuestion.runId), ({ request }) => {
          answers.push(new URL(request.url).searchParams.get("answer") ?? "");
          return HttpResponse.json([]);
        }),
        serveRun(mergeQuestion.runId),
      );
    }

    test("a multiple question renders checkboxes and sends the checked ids", async () => {
      const answers: string[] = [];
      serveMerge(answers);
      const user = userEvent.setup();
      render(<PendingDecisions onOpenRun={() => undefined} />);

      const first = await screen.findByTestId("merge-item-skill:sample-a");
      const second = screen.getByTestId("merge-item-skill:sample-b");
      expect(first).toBeChecked();
      expect(second).not.toBeChecked();
      expect(screen.getByTestId("merge-upload-agent:sample-agent")).toBeInTheDocument();
      expect(screen.queryByTestId("merge-upload-skill:sample-a")).not.toBeInTheDocument();
      expect(screen.getByText("skill sample-b: 1 conflict")).toBeInTheDocument();
      expect(screen.getByText(/-old line/)).toBeInTheDocument();
      await user.click(second);
      await user.click(screen.getByTestId("apply-selected"));

      expect(answers).toEqual(["skill:sample-a,skill:sample-b"]);
      await waitFor(() => expect(screen.queryByText(/Waiting for your decision/)).not.toBeInTheDocument());
    });

    test("Apply selected sends none when nothing is checked", async () => {
      const answers: string[] = [];
      serveMerge(answers);
      const user = userEvent.setup();
      render(<PendingDecisions onOpenRun={() => undefined} />);

      await user.click(await screen.findByTestId("merge-item-skill:sample-a"));
      await user.click(screen.getByTestId("apply-selected"));

      expect(answers).toEqual(["none"]);
    });

    test("Apply none sends none", async () => {
      const answers: string[] = [];
      serveMerge(answers);
      const user = userEvent.setup();
      render(<PendingDecisions onOpenRun={() => undefined} />);

      await user.click(await screen.findByTestId("apply-none"));

      expect(answers).toEqual(["none"]);
    });
  });
});
