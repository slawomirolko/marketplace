import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { operationNamed } from "../src/ops.ts";
import { homeDataDir } from "../src/paths.ts";
import type { SessionMeasurement } from "../src/sessions.ts";
import { tempDir } from "./helpers/temp.ts";

const count = operationNamed("list.count")!;

test("list.count counts each value, most frequent first, ties in first-seen order", async () => {
  const result = await count({ state: { merge: { entries: ["b", "a", "a", "c", "b", "a", "d"] } }, args: { over: "merge.entries" } } as any);
  assert.deepEqual(result.state, { counts: [{ value: "a", count: 3 }, { value: "b", count: 2 }, { value: "c", count: 1 }, { value: "d", count: 1 }], total: 7 });
});

test("list.count counts by a field of each item", async () => {
  const result = await count({ state: { v: [{ entry: "x" }, { entry: "y" }, { entry: "x" }] }, args: { over: "v", by: "entry" } } as any);
  assert.deepEqual(result.state, { counts: [{ value: "x", count: 2 }, { value: "y", count: 1 }], total: 3 });
});

test("list.count on an empty list gives no counts", async () => {
  const result = await count({ state: { v: [] }, args: { over: "v" } } as any);
  assert.deepEqual(result.state, { counts: [], total: 0 });
});

test("list.count stops when the path is not a list", async () => {
  await assert.rejects(count({ state: {}, args: { over: "v.items" } } as any), /state\.v\.items is not a list/);
});

const append = operationNamed("list.append")!;

test("list.append reads nested state paths without a state prefix and keeps the prior items", async () => {
  const state = {
    "decide-next": { item: { type: "agent", name: "olko-implementation-orchestrator", classification: "conflict", marketplaceVersion: "2.12.0", nextVersion: "none" } },
    "conflict-grill": { "conflict-grill": { question: "q", suggestion: "take upstream" } },
    "conflict-risk": { "conflict-risk": { risk: "none", reason: "mechanical" } },
  };
  const args = { values: { type: "decide-next.item.type", name: "decide-next.item.name", suggestion: "conflict-grill.conflict-grill.suggestion", risk: "conflict-risk.conflict-risk.risk" } };
  const first = await append({ state, args, nodeId: "conflict-auto" } as any);
  assert.deepEqual(first.state, { items: [{ number: 1, type: "agent", name: "olko-implementation-orchestrator", suggestion: "take upstream", risk: "none" }], count: 1 });
  const second = await append({ state: { ...state, "conflict-auto": first.state }, args, nodeId: "conflict-auto" } as any);
  assert.equal((second.state as { items: unknown[] }).items.length, 2);
});

const pick = operationNamed("list.pick")!;
const workers = [{ id: "flow" }, { id: "runtime" }, { id: "test" }];

test("list.pick keeps the items named in the ids list, in the order of the fixed list", async () => {
  const result = await pick({ state: { apply: { areas: ["test", "flow", "unknown"] } }, args: { items: workers, ids: "apply.areas" } } as any);
  assert.deepEqual(result.state, { items: [{ id: "flow" }, { id: "test" }], count: 2 });
});

test("list.pick keeps no item when the ids list is empty", async () => {
  const result = await pick({ state: { apply: { areas: [] } }, args: { items: workers, ids: "apply.areas" } } as any);
  assert.deepEqual(result.state, { items: [], count: 0 });
});

test("list.pick keeps every item when the ids path holds no list", async () => {
  const result = await pick({ state: { apply: { areas: null } }, args: { items: workers, ids: "apply.areas" } } as any);
  assert.deepEqual(result.state, { items: workers, count: 3 });
});

const merge = operationNamed("list.merge")!;

test("list.merge adds new values once and keeps every value already kept", async () => {
  const first = await merge({ state: { d: ["a", "b"] }, args: { from: "d" }, nodeId: "locked" } as any);
  assert.deepEqual(first.state, { items: ["a", "b"], count: 2, added: 2 });
  const second = await merge({ state: { d: ["b", "c"], locked: first.state }, args: { from: "d" }, nodeId: "locked" } as any);
  assert.deepEqual(second.state, { items: ["a", "b", "c"], count: 3, added: 1 });
  const third = await merge({ state: { d: null, locked: second.state }, args: { from: "d" }, nodeId: "locked" } as any);
  assert.deepEqual(third.state, { items: ["a", "b", "c"], count: 3, added: 0 });
});

const streak = operationNamed("builtin.streak")!;

test("builtin.streak counts consecutive hits, resets on a miss and starts again after reaching the limit", async () => {
  const run = async (verdict: string, previous: unknown) => (await streak({ state: { c: { verdict }, s: previous }, args: { when: 'c.verdict == "fail"', limit: 2 }, nodeId: "s" } as any)).state;
  const one = await run("fail", undefined);
  assert.deepEqual(one, { count: 1, reached: false });
  const two = await run("fail", one);
  assert.deepEqual(two, { count: 2, reached: true });
  assert.deepEqual(await run("fail", two), { count: 1, reached: false }, "the visit after the limit starts again");
  assert.deepEqual(await run("pass", one), { count: 0, reached: false });
});

const verdicts = operationNamed("builtin.verdicts")!;

interface VerdictState {
  attempt: number;
  total: number;
  passed: number;
  failed: number;
  all: boolean;
  failures: { key: string; verdict: string; detail: string }[];
  summary: string;
}

async function invoke(state: Record<string, unknown>, args: Record<string, unknown> = { over: "step.step" }): Promise<VerdictState> {
  return (await verdicts({ state, args, nodeId: "gate" } as any)).state as VerdictState;
}

test("builtin.verdicts passes only when every recorded verdict is a pass", async () => {
  const one = await invoke({ step: { step: { phase: "closure", verdict: "pass", detail: "" } } });
  assert.deepEqual(one, { attempt: 1, total: 1, passed: 1, failed: 0, all: true, failures: [], summary: "1 verdict(s) passed" });

  const map = await invoke({ runtime: { runtime: { dotnet: { check: "runtime", verdict: "verified" }, python: { check: "runtime", verdict: "Not Verified", detail: "no tick after ten minutes" } } } }, { over: "runtime.runtime" });
  assert.equal(map.all, false);
  assert.equal(map.failed, 1);
  assert.deepEqual(map.failures, [{ key: "python", verdict: "not verified", detail: "no tick after ten minutes" }]);
  assert.equal(map.summary, "python: not verified (no tick after ten minutes)");
});

test("builtin.verdicts never passes without evidence and counts its own attempts", async () => {
  const empty = await invoke({}, { over: "missing.gate" });
  assert.deepEqual(empty, { attempt: 1, total: 0, passed: 0, failed: 0, all: false, failures: [], summary: "no verdict was recorded" });

  const first = await invoke({ gate: { attempt: 1 }, step: { step: { verdict: "fail" } } });
  assert.equal(first.attempt, 2);
  const custom = await invoke({ step: { step: { verdict: "FAIL" } } }, { over: "step.step", pass: ["fail"] });
  assert.equal(custom.all, true, "a custom pass list is compared case-insensitively");
});

test("builtin.verdicts reads a list of parsed lines", async () => {
  const result = await invoke({ steps: [{ verdict: "pass" }, { verdict: "not verified" }] }, { over: "steps" });
  assert.equal(result.total, 2);
  assert.deepEqual(result.failures, [{ key: "1", verdict: "not verified", detail: "" }]);
});

const exec = operationNamed("builtin.exec")!;

function recordingExec() {
  const calls: { command: string; args: string[]; cwd?: string }[] = [];
  const run = async (command: string, args: string[], options: { cwd?: string } = {}) => {
    calls.push({ command, args, ...(options.cwd ? { cwd: options.cwd } : {}) });
    return { code: 0, stdout: "ok", stderr: "" };
  };
  return { calls, run };
}

test("builtin.exec runs {{node}} or a literal program, never a program named by state", async () => {
  const { calls, run } = recordingExec();
  await exec({ state: {}, input: {}, answers: {}, args: { command: ["{{node}}", "-e", "1"] }, exec: run } as any);
  assert.equal(calls[0]?.command, process.execPath);
  await exec({ state: {}, input: {}, answers: {}, args: { command: ["git", "status"] }, exec: run } as any);
  assert.equal(calls[1]?.command, "git");
  await assert.rejects(exec({ state: { tool: "calc" }, input: {}, answers: {}, args: { command: ["{{state.tool}}"] }, exec: run } as any), /command\[0\] must be \{\{node\}\} or a literal program/);
  assert.equal(calls.length, 2, "the templated program never runs");
});

test("builtin.exec refuses a rendered argument that turns into an option", async () => {
  const { calls, run } = recordingExec();
  await assert.rejects(exec({ state: { name: "--upload-pack=evil" }, input: {}, answers: {}, args: { command: ["git", "clone", "{{state.name}}"] }, exec: run } as any), /argument 2 .* starts with "-"/);
  assert.equal(calls.length, 0);
  await exec({ state: { name: "repo" }, input: {}, answers: {}, args: { command: ["git", "--no-pager", "log", "{{state.name}}"] }, exec: run } as any);
  assert.deepEqual(calls[0]?.args, ["--no-pager", "log", "repo"], "an option written in the template stays allowed");
});

test("builtin.pass reports its note, rendered, or the default output", async () => {
  const pass = operationNamed("builtin.pass")!;
  assert.equal((await pass({ state: {}, input: { project: "/p" }, answers: {}, args: { note: "Nothing for {{input.project}}" } } as any)).output, "Nothing for /p");
  assert.equal((await pass({ state: {}, input: {}, answers: {}, args: {} } as any)).output, "verify passed");
});

test("builtin.exec templates see the run id and the factory home", async () => {
  const { calls, run } = recordingExec();
  await exec({ state: {}, input: {}, answers: {}, runId: "r-12345678", args: { command: ["{{node}}", "--out", "{{home}}/merges/{{runId}}"] }, exec: run } as any);
  assert.deepEqual(calls[0]?.args, ["--out", `${homeDataDir()}/merges/r-12345678`]);
});

test("builtin.exec runs only in an existing absolute folder", async () => {
  const { calls, run } = recordingExec();
  await assert.rejects(exec({ state: { dir: "relative/dir" }, input: {}, answers: {}, args: { command: ["git"], cwd: "{{state.dir}}" }, exec: run } as any), /cwd .* is not an absolute existing folder/);
  await assert.rejects(exec({ state: { dir: path.join(os.tmpdir(), "factory-no-such-cwd-probe") }, input: {}, answers: {}, args: { command: ["git"], cwd: "{{state.dir}}" }, exec: run } as any), /not an absolute existing folder/);
  assert.equal(calls.length, 0);
  await exec({ state: { dir: os.tmpdir() }, input: {}, answers: {}, args: { command: ["git"], cwd: "{{state.dir}}" }, exec: run } as any);
  assert.equal(calls[0]?.cwd, os.tmpdir());
});

/**
 * The diagnostic workflow's aggregation step: builtin.sessionReport reads the store at `context.dataDir` for
 * `input.session`/`input.sessionTool` (never the current attachment) and writes `state` with
 *   requests, inputTokens, outputTokens, reasoningTokens, cacheReadTokens, cacheWriteTokens, costUsd.
 * A counter every record reports is summed; a counter any record omits is null, never a partial sum or 0.
 */
const SESSION_A = "ses_aaaaaaaa";
const SESSION_B = "ses_bbbbbbbb";

function sessionMeasurement(overrides: Partial<SessionMeasurement> = {}): SessionMeasurement {
  return {
    tool: "opencode",
    projectPath: "/work/sample",
    sessionId: SESSION_A,
    requestId: "msg_1",
    model: "claude-sonnet-4",
    at: "2026-12-22T10:00:00.000Z",
    state: "stop",
    inputTokens: 100,
    outputTokens: 20,
    reasoningTokens: null,
    cacheReadTokens: 5,
    cacheWriteTokens: null,
    costUsd: 0.01,
    contextSources: [],
    provenance: "measured",
    source: "opencode session export",
    ...overrides,
  };
}

test("builtin.sessionReport aggregates one session without zero-filling", async () => {
  const report = operationNamed("builtin.sessionReport");
  assert.ok(report, "builtin.sessionReport is registered");
  const { appendMeasurements } = await import("../src/sessions.ts");
  const dataDir = tempDir("factory-ops-sessions-");
  appendMeasurements(dataDir, [
    sessionMeasurement(),
    sessionMeasurement({ requestId: "msg_2", inputTokens: 50, outputTokens: null, cacheReadTokens: 7, costUsd: null }),
  ]);

  const result = await report({ state: {}, input: { session: SESSION_A, sessionTool: "opencode" }, answers: {}, args: {}, dataDir } as any);
  const state = result.state as Record<string, unknown>;
  assert.equal(state.requests, 2);
  assert.equal(state.inputTokens, 150, "a counter every record reports is summed");
  assert.equal(state.cacheReadTokens, 12);
  assert.equal(state.outputTokens, null, "a counter one record omits stays null, not the partial sum");
  assert.equal(state.reasoningTokens, null);
  assert.equal(state.cacheWriteTokens, null);
  assert.equal(state.costUsd, null);
});

test("keeps aggregating the run's session after another session is attached", async () => {
  const report = operationNamed("builtin.sessionReport");
  assert.ok(report, "builtin.sessionReport is registered");
  const { appendMeasurements, writeAttachment } = await import("../src/sessions.ts");
  const dataDir = tempDir("factory-ops-sessions-");
  appendMeasurements(dataDir, [sessionMeasurement()]);
  appendMeasurements(dataDir, [sessionMeasurement({ sessionId: SESSION_B, requestId: "msg_1", inputTokens: 999, outputTokens: 999, reasoningTokens: 999, cacheReadTokens: 999, cacheWriteTokens: 999, costUsd: 9.99 })]);
  writeAttachment(dataDir, { tool: "opencode", sessionId: SESSION_B, attachedAt: "2026-12-22T10:05:00.000Z" });

  const result = await report({ state: {}, input: { session: SESSION_A, sessionTool: "opencode" }, answers: {}, args: {}, dataDir } as any);
  const state = result.state as Record<string, unknown>;
  assert.equal(state.requests, 1, "the run input names the session, not the current attachment");
  assert.equal(state.inputTokens, 100);
  assert.equal(state.outputTokens, 20);
});
