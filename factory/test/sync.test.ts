import "./helpers/isolated-home.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ALLOWED_HOSTS, ALLOWED_ORIGIN, callerFor } from "./helpers/data-api.ts";
import { tempDir } from "./helpers/temp.ts";

const home = tempDir("factory-sync-home-");
process.env.FACTORY_HOME_DIR = home;

const { apiMiddleware, createDataApi, SYNC_WORKFLOW } = await import("../src/viewer-data.ts");
const { Factory } = await import("../src/engine.ts");

const factoryDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const headers = { "x-factory-action": "sync", origin: ALLOWED_ORIGIN };

/** A data API over a delegate factory whose only executor blocks on `gate`, so a started sync stays in progress. */
function harness() {
  const dataDir = tempDir("factory-sync-data-");
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const stub = async () => {
    await gate;
    return { ok: true, text: "```json\n{}\n```", turns: 1 };
  };
  const factory = new Factory(dataDir, { backend: "delegate", executors: { opencode: stub as never } });
  const data = createDataApi({ factoryDir, dataDir, configFile: path.join(factoryDir, "config", "factory.yaml"), demo: false, factory, listModels: async () => null });
  return { dataDir, factory, call: callerFor(apiMiddleware(data, ALLOWED_HOSTS)), release };
}

/** One run file in the data dir, as another process or a data source would leave it. */
function writeRun(dataDir: string, runId: string, run: Record<string, unknown>): void {
  fs.mkdirSync(path.join(dataDir, "runs"), { recursive: true });
  const base = { runId, goal: "g", status: "running", config: null, answers: {}, ledger: [], events: [{ type: "run_created", at: "2026-11-20T10:00:00.000Z" }], thresholdsHit: [], cursor: 0, nodeTurn: 0, steps: 0, pendingQuestion: null, pendingWork: null, proposal: { roles: {}, budget: { maxCostUsd: 1, infoRatio: 0.5, pauseRatio: 0.8 } }, idempotencyKey: null };
  fs.writeFileSync(path.join(dataDir, "runs", `${runId}.json`), JSON.stringify({ ...base, ...run }));
}

test("the changed source badge starts the workflow sync behind the viewer's own request", async () => {
  const { factory, call, release } = harness();

  assert.equal((await call("POST", "/api/sync")).status, 403, "needs the viewer header");
  assert.equal((await call("POST", "/api/sync", { headers: { ...headers, origin: "https://example.com" } })).status, 403, "another page");

  const first = await call("POST", "/api/sync", { headers });
  assert.equal(first.status, 200);
  const started = first.body as { runId: string; status: string; reused: boolean };
  assert.equal(started.reused, false);
  const run = factory.get(started.runId);
  assert.equal(run.workflow, SYNC_WORKFLOW);
  assert.equal(run.input?.workflowsDir, path.join(factoryDir, "workflows"));
  assert.equal(typeof run.input?.marketplace, "string", "the sync compares with the factory's marketplace checkout");

  const again = (await call("POST", "/api/sync", { headers })).body as { runId: string; reused: boolean };
  assert.deepEqual([again.runId, again.reused], [started.runId, true], "a sync in progress is reused");

  release();
  assert.equal(factory.cancel(started.runId).status, "cancelled");
});

test("a page opened later reads the sync already in progress, so its button stays busy", async () => {
  const { factory, call, release } = harness();

  assert.deepEqual((await call("GET", "/api/sync")).body, { sync: null }, "no sync means an idle button");

  const started = (await call("POST", "/api/sync", { headers })).body as { runId: string };
  const status = (await call("GET", "/api/sync")).body as { sync: { runId: string; status: string } | null };
  assert.equal(status.sync?.runId, started.runId);
  assert.equal(status.sync?.status, "running");

  release();
  factory.cancel(started.runId);
  assert.deepEqual((await call("GET", "/api/sync")).body, { sync: null }, "an ended sync leaves the button idle");
});

test("two sync requests at once start one run, not two", async () => {
  const { factory, call, release } = harness();

  const [first, second] = await Promise.all([call("POST", "/api/sync", { headers }), call("POST", "/api/sync", { headers })]);
  const startedA = (first.body as { runId: string }).runId;
  const startedB = (second.body as { runId: string }).runId;
  assert.equal(startedA, startedB, "the second request waits for the start in flight");
  assert.equal(factory.runs.size, 1);

  release();
  assert.equal(factory.cancel(startedA).status, "cancelled");
});

test("a sync left in progress by another process is not reused, because this viewer cannot answer it", async () => {
  const { dataDir, factory, call, release } = harness();
  writeRun(dataDir, "r-0000000a", { workflow: SYNC_WORKFLOW, ownerPid: process.pid + 1, input: { marketplace: "", workflowsDir: "" } });

  const started = (await call("POST", "/api/sync", { headers })).body as { runId: string; reused: boolean };
  assert.notEqual(started.runId, "r-0000000a");
  assert.equal(started.reused, false);

  release();
  assert.equal(factory.cancel(started.runId).status, "cancelled");
});
