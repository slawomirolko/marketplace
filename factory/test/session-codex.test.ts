/**
 * The Codex measurement reader of factory/src/session-codex.ts, fed a synthetic rollout JSONL and a synthetic
 * session_index.jsonl row. ~/.codex is never read and no process is started.
 *
 * Assumed contract (the module is created by this feature):
 *   parseCodexSession(lines, indexRow?): { candidate, measurements, reason }
 *   A rollout line is { timestamp?, type, payload }: `session_meta` (session_id, cwd, model_provider),
 *   `turn_context` (model) and `token_usage_record` (response_id, usage{...}); unknown and malformed lines are skipped.
 *   The index row is { id, thread_name, updated_at } and supplies the title and last activity.
 *   Measurements: one per response id, at = the record timestamp, model = the latest turn_context or null,
 *   state null (the rollout states none), costUsd null, provenance "measured", contextSources [].
 *   Timestamps are ISO-8601 strings, as the source writes them.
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

interface CodexRead {
  candidate: ReadCandidate;
  measurements: ReadMeasurement[];
  reason: string | null;
}

const SESSION = "abc12345-codex-session";
const CWD = "/work/sample";
const TS_1 = "2026-12-22T10:00:00.000Z";
const TS_2 = "2026-12-22T10:01:00.000Z";
const UPDATED = "2026-12-22T10:05:00.000Z";

function line(type: string, payload: Record<string, unknown>, timestamp?: string): string {
  return JSON.stringify({ ...(timestamp ? { timestamp } : {}), type, payload });
}

function meta(): string {
  return line("session_meta", { session_id: SESSION, cwd: CWD, model_provider: "openai" });
}

function turn(model: string): string {
  return line("turn_context", { model });
}

function usage(overrides: Record<string, number | null> = {}) {
  return { input_tokens: 200, cached_input_tokens: 40, cache_write_input_tokens: 7, output_tokens: 50, reasoning_output_tokens: 10, total_tokens: 250, ...overrides };
}

function record(responseId: string, timestamp: string | undefined, counts = usage()): string {
  return line("token_usage_record", { response_id: responseId, usage: counts }, timestamp);
}

function indexRow(): Record<string, unknown> {
  return { id: SESSION, thread_name: "Fix the failing build", updated_at: UPDATED };
}

test("maps token_usage_record rows to one measurement per response id", async () => {
  const { parseCodexSession } = await import("../src/session-codex.ts");
  const read = parseCodexSession(
    [
      meta(),
      turn("gpt-5"),
      record("resp_1", TS_1),
      record("resp_2", TS_2, usage({ output_tokens: null, reasoning_output_tokens: null })),
      line("some_future_row", { ignored: true }),
      "not json",
    ],
    indexRow(),
  ) as unknown as CodexRead;

  assert.equal(read.measurements.length, 2, "one measurement per token_usage_record, unknown lines skipped");
  const [first, second] = read.measurements;
  assert.ok(first && second);
  assert.equal(first.requestId, "resp_1");
  assert.equal(first.tool, "codex");
  assert.equal(first.sessionId, SESSION);
  assert.equal(first.projectPath, CWD);
  assert.equal(first.inputTokens, 200);
  assert.equal(first.outputTokens, 50);
  assert.equal(first.reasoningTokens, 10);
  assert.equal(first.cacheReadTokens, 40, "cached_input_tokens is the cache read");
  assert.equal(first.cacheWriteTokens, 7, "cache_write_input_tokens is the cache write");
  assert.equal(first.costUsd, null, "a rollout states no price");
  assert.equal(first.state, null, "a rollout states no per-request state");
  assert.equal(first.provenance, "measured");
  assert.deepEqual(first.contextSources, []);

  assert.equal(second.requestId, "resp_2");
  assert.equal(second.outputTokens, null, "a counter the record omits is null, never zero");
  assert.notEqual(second.reasoningTokens, 0, "a missing reasoning counter is not zero-filled");
});

test("carries the record timestamp and turn model, or null when absent", async () => {
  const { parseCodexSession } = await import("../src/session-codex.ts");
  const read = parseCodexSession([
    meta(),
    record("resp_before_turn", TS_1),
    turn("gpt-5-codex"),
    record("resp_after_turn", TS_2),
    record("resp_no_timestamp", undefined, usage({ input_tokens: null })),
  ]) as unknown as CodexRead;

  assert.equal(read.measurements[0]?.at, TS_1, "at is the record timestamp");
  assert.equal(read.measurements[0]?.model, null, "no turn_context has named a model yet");
  assert.equal(read.measurements[1]?.model, "gpt-5-codex", "the latest turn_context names the record model");
  assert.equal(read.measurements[2]?.at, null, "a record without a timestamp has no at");
  assert.equal(read.measurements[2]?.inputTokens, null);
});

test("lists a rollout and states the reason when it has no token rows", async () => {
  const { parseCodexSession } = await import("../src/session-codex.ts");
  const read = parseCodexSession([meta(), turn("gpt-5")], indexRow()) as unknown as CodexRead;

  assert.deepEqual(read.measurements, [], "a rollout without token rows has no measurements");
  assert.equal(read.candidate.tool, "codex");
  assert.equal(read.candidate.sessionId, SESSION, "the rollout is still listed");
  assert.equal(read.candidate.projectPath, CWD, "the project comes from session_meta.cwd");
  assert.equal(read.candidate.title, "Fix the failing build", "the title comes from session_index");
  assert.equal(read.candidate.updatedAt, UPDATED, "the last activity comes from session_index");
  assert.equal(read.candidate.model, "gpt-5");
  assert.equal(read.candidate.state, null);
  assert.equal(typeof read.reason, "string", "the reader says why the measurements are missing");
  assert.match(String(read.reason), /token/i);
});
