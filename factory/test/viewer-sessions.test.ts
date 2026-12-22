/**
 * The viewer's session endpoints through the middleware tier: attaching a session persists it and survives a
 * reload, and nothing outside the tool/session allowlist reaches the store. The harnesses are injected, so no
 * Codex or OpenCode process or home folder is touched.
 *
 * Assumed contract (the module is extended by this feature):
 *   createDataApi({ ..., sessionAdapters: { [tool]: { tool, list(), measure(sessionId) } } })
 *   GET  /api/sessions?tool=<tool>    -> { tool, candidates, attachment, reason }
 *   POST /api/sessions/attach         -> records the attachment in <dataDir>/sessions/attached.json
 *   A candidate is { tool, sessionId, projectPath, title, model, state, updatedAt };
 *   measure() returns the measurements of one session, which attach ingests.
 */
import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { ALLOWED_HOSTS, ALLOWED_ORIGIN, callerFor } from "./helpers/data-api.ts";
import { tempDir } from "./helpers/temp.ts";

const factoryDir = path.join(import.meta.dirname, "..");
const configFile = path.join(factoryDir, "config", "factory.yaml");
const SESSION = "ses_abc12345";

interface Candidate {
  tool: string;
  sessionId: string;
  projectPath: string | null;
  title: string | null;
  model: string | null;
  state: string | null;
  updatedAt: string | null;
}

function candidate(): Candidate {
  return { tool: "opencode", sessionId: SESSION, projectPath: "/work/sample", title: "Fix the failing build", model: "claude-sonnet-4", state: "idle", updatedAt: "2026-12-22T10:05:00.000Z" };
}

function measurement() {
  return {
    tool: "opencode",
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
  };
}

/** A harness reader as createDataApi takes one: the view lists what it returns and ingests what it measures. */
const adapter = {
  tool: "opencode" as const,
  list: async () => [candidate()],
  measure: async () => [measurement()],
};

function api(dataDir: string) {
  return import("../src/viewer-data.ts").then(({ createDataApi, apiMiddleware }) => callerFor(apiMiddleware(createDataApi({ factoryDir, dataDir, configFile, demo: false, sessionAdapters: { opencode: adapter } }), ALLOWED_HOSTS)));
}

const attachHeaders = { "x-factory-action": "attach-session", origin: ALLOWED_ORIGIN };

test("attach persists the session and lists it as attached after a reload", async () => {
  const dataDir = tempDir("factory-viewer-sessions-data-");
  const call = await api(dataDir);

  const before = await call("GET", "/api/sessions?tool=opencode");
  assert.equal(before.status, 200);
  const listed = before.body as { candidates: Candidate[]; attachment: { tool: string; sessionId: string } | null };
  assert.deepEqual(listed.candidates.map((row) => row.sessionId), [SESSION], "the injected reader's sessions are listed");
  assert.equal(listed.attachment, null, "nothing is attached yet");

  const attached = await call("POST", "/api/sessions/attach", { headers: attachHeaders, body: { tool: "opencode", sessionId: SESSION } });
  assert.equal(attached.status, 200);
  assert.ok(fs.existsSync(path.join(dataDir, "sessions", "attached.json")), "the attachment is written to the data folder");

  const reloaded = await api(dataDir);
  const after = await reloaded("GET", "/api/sessions?tool=opencode");
  assert.equal(after.status, 200);
  const listedAgain = after.body as { candidates: Candidate[]; attachment: { tool: string; sessionId: string } | null };
  assert.ok(listedAgain.attachment, "the reloaded data API lists an attachment");
  assert.equal(listedAgain.attachment.tool, "opencode");
  assert.equal(listedAgain.attachment.sessionId, SESSION, "a new data API over the same folder lists the same attachment");
});

test("rejects a tool or session id that is not allowlisted", async () => {
  const dataDir = tempDir("factory-viewer-sessions-data-");
  const call = await api(dataDir);

  for (const tool of ["claude", "../..", ""]) {
    const response = await call("GET", `/api/sessions?tool=${encodeURIComponent(tool)}`);
    assert.equal(response.status, 400, `GET tool ${JSON.stringify(tool)} is refused`);
    assert.equal(typeof (response.body as { error: unknown }).error, "string", "the refusal says why");
  }

  for (const body of [
    { tool: "claude", sessionId: SESSION },
    { tool: "../../etc", sessionId: SESSION },
    { tool: "opencode", sessionId: "../../etc/passwd" },
    { tool: "opencode", sessionId: "short" },
    { tool: "opencode", sessionId: "a".repeat(65) },
    { tool: "opencode" },
  ]) {
    const response = await call("POST", "/api/sessions/attach", { headers: attachHeaders, body });
    assert.equal(response.status, 400, `attach ${JSON.stringify(body)} is refused`);
    assert.equal(typeof (response.body as { error: unknown }).error, "string", "the refusal says why");
  }

  assert.equal(fs.existsSync(path.join(dataDir, "sessions", "attached.json")), false, "a refused attach records nothing");
  assert.deepEqual(fs.readdirSync(dataDir, { recursive: true }).map(String).filter((entry) => entry.endsWith(".jsonl")), [], "a refused attach writes no session file");
});
