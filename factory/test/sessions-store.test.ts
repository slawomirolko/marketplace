/**
 * The append-only session store of factory/src/sessions.ts.
 *
 * Assumed contract (the module is created by this feature):
 *   appendMeasurements(dataDir, measurements): number of newly appended records
 *   readMeasurements(dataDir, tool, sessionId): the records of one session, in file order
 *   measurementFile(dataDir, tool, sessionId): <dataDir>/sessions/<tool>/<sessionId>.jsonl
 *   isSessionTool(value) / isSessionId(value): the allowlist guards every path passes through
 *   readAttachment(dataDir) / writeAttachment(dataDir, attachment): <dataDir>/sessions/attached.json
 * A counter the source did not report is stored as null; nothing is zero-filled.
 */
import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import type { SessionMeasurement } from "../src/sessions.ts";
import { tempDir } from "./helpers/temp.ts";

const TOOL = "opencode";
const SESSION = "ses_abc12345";
const OTHER_SESSION = "ses_def67890";

function measurement(overrides: Partial<SessionMeasurement> = {}): SessionMeasurement {
  return {
    tool: TOOL,
    projectPath: "/work/sample",
    sessionId: SESSION,
    requestId: "msg_1",
    model: "claude-sonnet-4",
    at: "2026-12-22T10:00:00.000Z",
    state: "stop",
    inputTokens: 120,
    outputTokens: 30,
    reasoningTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    costUsd: 0.02,
    contextSources: [],
    provenance: "measured",
    source: "opencode session export",
    ...overrides,
  };
}

test("keeps unknown counters null and dedupes by request id", async () => {
  const { appendMeasurements, isSessionId, isSessionTool, measurementFile, readMeasurements } = await import("../src/sessions.ts");
  const dataDir = tempDir("factory-sessions-store-");

  const known = measurement({ requestId: "msg_known" });
  const partlyUnknown = measurement({ requestId: "msg_unknown", outputTokens: null, reasoningTokens: null, cacheReadTokens: null, cacheWriteTokens: null, costUsd: null });
  assert.equal(appendMeasurements(dataDir, [known, partlyUnknown]), 2, "two new requests append two records");

  const file = measurementFile(dataDir, TOOL, SESSION);
  assert.equal(file, path.join(dataDir, "sessions", TOOL, `${SESSION}.jsonl`));
  assert.ok(fs.existsSync(file), "one append-only file per session");

  const records = readMeasurements(dataDir, TOOL, SESSION);
  assert.equal(records.length, 2);
  const unknown = records[1];
  assert.ok(unknown, "the second record is read back");
  assert.equal(unknown.inputTokens, 120);
  assert.equal(unknown.outputTokens, null, "a counter the source does not report stays null");
  assert.notEqual(unknown.outputTokens, 0, "a missing counter is never zero-filled");
  assert.equal(unknown.reasoningTokens, null);
  assert.equal(unknown.cacheReadTokens, null);
  assert.equal(unknown.cacheWriteTokens, null);
  assert.equal(unknown.costUsd, null);

  const parsed = fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line) as SessionMeasurement);
  assert.equal(parsed.length, 2, "one JSON line per record");
  assert.equal(parsed[1]?.outputTokens, null);

  const again = appendMeasurements(dataDir, [measurement({ requestId: "msg_known", outputTokens: 999 })]);
  assert.equal(again, 0, "the same request id adds no second record");
  const deduped = readMeasurements(dataDir, TOOL, SESSION);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0]?.outputTokens, 30, "the first record of a request id is kept");

  assert.equal(appendMeasurements(dataDir, [measurement({ requestId: "msg_other", sessionId: OTHER_SESSION })]), 1, "another session has its own file");
  assert.equal(readMeasurements(dataDir, TOOL, OTHER_SESSION).length, 1);
  assert.equal(readMeasurements(dataDir, TOOL, SESSION).length, 2, "a record of another session does not join this file");

  assert.equal(isSessionTool("opencode"), true);
  assert.equal(isSessionTool("codex"), true);
  assert.equal(isSessionTool("claude"), false, "only the two harnesses are allowlisted");
  assert.equal(isSessionTool("../../etc"), false);
  assert.equal(isSessionId(SESSION), true);
  assert.equal(isSessionId("short"), false, "a session id shorter than eight characters is refused");
  assert.equal(isSessionId("../../etc/passwd"), false, "a path traversal is not a session id");
  assert.equal(isSessionId(`${"a".repeat(65)}`), false, "a session id longer than sixty-four characters is refused");

  assert.throws(() => appendMeasurements(dataDir, [measurement({ tool: "claude" as never })]), /tool/, "a tool outside the allowlist never reaches a path");
  assert.throws(() => appendMeasurements(dataDir, [measurement({ sessionId: "../../escape" })]), /session/, "a session id outside the allowlist never reaches a path");
  const written = fs.readdirSync(dataDir, { recursive: true }).map(String);
  assert.deepEqual(written.filter((entry) => !entry.startsWith("sessions")), [], "nothing is written outside the sessions folder");
});
