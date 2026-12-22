/**
 * The OpenCode measurement reader of factory/src/session-opencode.ts, fed a synthetic
 * `opencode session export` payload. No CLI is spawned and ~/.local/share/opencode is never read.
 *
 * Assumed contract (the module is created by this feature):
 *   parseOpencodeExport(raw): { candidate, measurements, reason }
 *   candidate: { tool, sessionId, projectPath, title, model, state, updatedAt }
 *   measurements: one per assistant message that carries tokens; requestId = message id,
 *     at = ISO string of message time.created, model = message model.id, state = message finish,
 *     costUsd = that message's cost (null when absent), provenance "measured", contextSources []
 *   reason: a sentence naming why a listed session has no measurements
 */
import assert from "node:assert/strict";
import test from "node:test";

interface ReadCandidate {
  tool: string;
  sessionId: string;
  projectPath: string | null;
  title: string | null;
  model: string | null;
  state: string | null;
  updatedAt: string | null;
}

interface ReadMeasurement {
  tool: string;
  sessionId: string;
  requestId: string;
  projectPath: string | null;
  at: string | null;
  model: string | null;
  state: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  costUsd: number | null;
  contextSources: unknown[];
  provenance: string;
}

interface OpenCodeRead {
  candidate: ReadCandidate;
  measurements: ReadMeasurement[];
  reason: string | null;
}

const SESSION = "ses_abc12345";
const CREATED = 1766400000000;
const UPDATED = CREATED + 60_000;

function tokens(input = 120, output = 30, reasoning = 0, read = 10, write = 5) {
  return { input, output, reasoning, cache: { read, write } };
}

function assistant(id: string, created: number, { model = "claude-sonnet-4", finish = "stop", cost }: { model?: string; finish?: string | null; cost?: number } = {}) {
  return { id, time: { created }, model: { id: model }, finish, ...(cost === undefined ? {} : { cost }), tokens: tokens() };
}

function exported({ time, cost = 12.5, outcome = "completed", title = "Fix the failing build", directory = "/work/sample" }: { time?: Record<string, number>; cost?: number; outcome?: string; title?: string; directory?: string } = {}, messages: unknown[] = []) {
  return {
    info: { id: SESSION, projectID: "proj_1", model: { id: "claude-sonnet-4" }, cost, tokens: tokens(), outcome, time: { created: CREATED, updated: UPDATED, ...time }, title, location: { directory } },
    messages,
  };
}

test("maps export assistant messages to one measurement per request", async () => {
  const { parseOpencodeExport } = await import("../src/session-opencode.ts");
  const read = parseOpencodeExport(
    exported({}, [
      { id: "msg_user", role: "user", time: { created: CREATED + 1 }, text: "please fix it" },
      assistant("msg_a", CREATED + 1000),
      assistant("msg_b", CREATED + 2000, { model: "claude-opus-4", finish: "tool-calls" }),
    ]),
  ) as unknown as OpenCodeRead;

  assert.equal(read.measurements.length, 2, "only the assistant messages with tokens are measured");
  const [first, second] = read.measurements;
  assert.ok(first && second);
  assert.equal(first.requestId, "msg_a");
  assert.equal(first.at, new Date(CREATED + 1000).toISOString());
  assert.equal(first.model, "claude-sonnet-4");
  assert.equal(first.state, "stop", "state comes from the message finish");
  assert.equal(first.inputTokens, 120);
  assert.equal(first.outputTokens, 30);
  assert.equal(first.reasoningTokens, 0);
  assert.equal(first.cacheReadTokens, 10);
  assert.equal(first.cacheWriteTokens, 5);
  assert.equal(first.provenance, "measured");
  assert.deepEqual(first.contextSources, [], "no context source is invented without harness data");
  assert.equal(first.tool, "opencode");
  assert.equal(first.sessionId, SESSION);
  assert.equal(first.projectPath, "/work/sample");

  assert.equal(second.requestId, "msg_b");
  assert.equal(second.model, "claude-opus-4");
  assert.equal(second.state, "tool-calls");
});

test("uses the message cost instead of the session total", async () => {
  const { parseOpencodeExport } = await import("../src/session-opencode.ts");
  const read = parseOpencodeExport(
    exported({ cost: 12.5 }, [assistant("msg_a", CREATED + 1000, { cost: 0.03 }), assistant("msg_b", CREATED + 2000)]),
  ) as unknown as OpenCodeRead;

  assert.deepEqual(
    read.measurements.map((measurement) => measurement.costUsd),
    [0.03, null],
    "the per-message cost is used, and an absent message cost is null",
  );
  assert.ok(read.measurements.every((measurement) => measurement.costUsd !== 12.5), "the session total is never copied onto a request");
});

test("lists a session and states the reason when the export has no tokens", async () => {
  const { parseOpencodeExport } = await import("../src/session-opencode.ts");
  const read = parseOpencodeExport(
    exported({}, [
      { id: "msg_user", role: "user", time: { created: CREATED + 1 }, text: "hello" },
      { id: "msg_no_tokens", time: { created: CREATED + 1000 }, model: { id: "claude-sonnet-4" }, finish: null },
    ]),
  ) as unknown as OpenCodeRead;

  assert.deepEqual(read.measurements, [], "a session without tokens has no measurements");
  assert.equal(read.candidate.sessionId, SESSION, "the session is still listed");
  assert.equal(read.candidate.title, "Fix the failing build");
  assert.equal(read.candidate.projectPath, "/work/sample");
  assert.equal(read.candidate.model, "claude-sonnet-4");
  assert.equal(read.candidate.tool, "opencode");
  assert.equal(read.candidate.updatedAt, new Date(UPDATED).toISOString());
  assert.equal(typeof read.reason, "string", "the reader says why the measurements are missing");
  assert.match(String(read.reason), /token/i);
});

test("maps busy, idle and untouched exports to running, idle and unknown", async () => {
  const { parseOpencodeExport } = await import("../src/session-opencode.ts");
  const stateOf = (time: Record<string, number>, outcome = "completed") => (parseOpencodeExport(exported({ time, outcome })) as unknown as OpenCodeRead).candidate.state;

  assert.equal(stateOf({ idle: CREATED + 30_000, busy: CREATED + 40_000 }), "running", "busy newer than idle is running");
  assert.equal(stateOf({ busy: CREATED + 40_000 }), "running", "busy without idle is running");
  assert.equal(stateOf({ idle: CREATED + 40_000, busy: CREATED + 30_000 }), "idle", "idle at least as new as busy is idle");
  assert.equal(stateOf({ idle: CREATED + 30_000, busy: CREATED + 30_000 }), "idle", "an idle as new as busy is idle");
  assert.equal(stateOf({}), null, "an export with neither busy nor idle states no liveness");
  assert.equal(stateOf({ idle: CREATED + 30_000, busy: CREATED + 40_000 }, "failed"), "running", "outcome is not a liveness signal");
});
