/**
 * The run loop of the engine: parallel CLI agents, cancelling a run during a step and a script that moves the workspace.
 * Hermetic: a temp workflow folder, a stub CLI executor and a test operation. No model, no network.
 */
import "./helpers/no-turn-delay.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { capturedErrors } from "./helpers/console.ts";
import { until } from "./helpers/poll.ts";
import { tempDir } from "./helpers/temp.ts";
import type { CliRequest, CliResult, Run } from "../src/types.ts";

const workflows = tempDir("factory-engine-workflows-");
fs.writeFileSync(
  path.join(workflows, "parallel.yaml"),
  `
name: parallel
version: 1.0.0
roles: { worker: low }
entry: review
nodes:
  - id: review
    kind: llm
    role: worker
    agents: [{ id: broken }, { id: slow-one }, { id: slow-two }]
    parse: { json: [verdict] }
    prompt: "Review as {{agent.id}}."
edges:
  - { from: review, to: END }
`,
);
fs.writeFileSync(
  path.join(workflows, "single.yaml"),
  `
name: single
version: 1.0.0
roles: { worker: low }
entry: work
nodes:
  - id: work
    kind: llm
    role: worker
    prompt: "Work."
  - id: after
    kind: llm
    role: worker
    prompt: "After."
edges:
  - { from: work, to: after }
  - { from: after, to: END }
`,
);
fs.writeFileSync(
  path.join(workflows, "moves.yaml"),
  `
name: moves
version: 1.0.0
entry: move
nodes:
  - id: move
    kind: script
    op: test.workspace
edges:
  - { from: move, to: END }
`,
);
fs.writeFileSync(
  path.join(workflows, "ids.yaml"),
  `
name: ids
version: 1.0.0
roles: { worker: low }
entry: work
nodes:
  - id: work
    kind: llm
    role: worker
    prompt: "Run {{runId}} in {{home}}."
edges:
  - { from: work, to: END }
`,
);
fs.writeFileSync(
  path.join(workflows, "checkpoint.yaml"),
  `
name: checkpoint
version: 1.0.0
entry: hold
nodes:
  - id: hold
    kind: script
    op: test.hold
edges:
  - { from: hold, to: END }
`,
);
process.env.FACTORY_WORKFLOWS_DIR = workflows;
const { Factory } = await import("../src/engine.ts");
const { homeDataDir } = await import("../src/paths.ts");
const SUPERVISOR_AGENT = (await import("../src/config.ts")).loadFactoryConfig().supervisor?.agent;
const { OPERATIONS } = await import("../src/ops.ts");
OPERATIONS["test.workspace"] = async ({ input }) => ({ state: {}, output: "moved", workspace: String(input.target) });

/** The blocking script of the checkpoint test: it enters, then waits until the test releases it. */
let holdEntered: () => void = () => undefined;
const holding = new Promise<void>((resolve) => {
  holdEntered = resolve;
});
let releaseHold: () => void = () => undefined;
const holdGate = new Promise<void>((resolve) => {
  releaseHold = resolve;
});
OPERATIONS["test.hold"] = async () => {
  holdEntered();
  await holdGate;
  return { state: {} };
};

type FactoryType = InstanceType<typeof Factory>;
type Executor = (request: CliRequest) => Promise<CliResult>;

const SUPERVISOR_RESULT: CliResult = { ok: true, text: "supervise | ok | none | none" };

function dataDir(): string {
  return tempDir("factory-engine-data-");
}

function cliFactory(executor: Executor): FactoryType {
  const withSupervisor: Executor = async (request) => (request.agent === SUPERVISOR_AGENT ? SUPERVISOR_RESULT : executor(request));
  return new Factory(dataDir(), { backend: "cli", cli: "claude", executors: { claude: withSupervisor } });
}

function eventTypes(run: Run): string[] {
  return run.events.map((event) => event.type);
}

function ok(text: string): CliResult {
  return { ok: true, text, usageByModel: [] };
}

test("a failing parallel agent fails the node only after its siblings finished, with every failure", async () => {
  const siblings = Promise.withResolvers<void>();
  let slowStarted = 0;
  let brokenAnswered = false;
  const factory = cliFactory(async (request) => {
    if (request.prompt.includes("broken")) {
      brokenAnswered = true;
      return ok("not json");
    }
    slowStarted += 1;
    await siblings.promise;
    return ok('{"verdict": "fine"}');
  });
  const { run } = factory.start("parallel goal", undefined, { workflow: "parallel" });
  factory.confirm(run.runId);
  await until(() => slowStarted === 2 && brokenAnswered, "the broken agent to answer while the slow agents run");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(factory.get(run.runId).status, "running", "the node waits for the slow agents");

  siblings.resolve();
  const ended = await until(() => {
    const current = factory.get(run.runId);
    const completed = current.events.filter((event) => event.type === "agent_completed").length;
    return current.status !== "running" && completed === 2 ? current : undefined;
  }, "the run to end after both slow agents completed");
  assert.equal(ended.status, "failed");
  const types = eventTypes(ended);
  const failedAt = types.findIndex((type) => type === "node_failed" || type === "run_failed");
  assert.ok(failedAt >= 0, "the failure is recorded");
  assert.equal(types.lastIndexOf("agent_completed") < failedAt, true, "no agent writes to the run after it failed");
  assert.deepEqual(ended.events.filter((event) => event.type === "agent_completed").map((event) => event.agentId).sort(), ["slow-one", "slow-two"]);
  assert.match(String(ended.events[failedAt]?.error), /broken: /);
});

async function cancelDuringStep(result: CliResult): Promise<Run> {
  let release: (value: CliResult) => void = () => undefined;
  let started = false;
  const factory = cliFactory(async (request) => {
    if (request.prompt !== "Work.") {
      return ok("later step");
    }
    started = true;
    return new Promise<CliResult>((resolve) => {
      release = resolve;
    });
  });
  const { run } = factory.start("cancel goal", undefined, { workflow: "single" });
  factory.confirm(run.runId);
  await until(() => started, "the step to start");
  factory.cancel(run.runId);
  release(result);
  await until(() => !factory.busy.has(run.runId), "the step to return");
  return factory.get(run.runId);
}

test("a run cancelled during a CLI step stays cancelled and does not move on when the step succeeds", async () => {
  const run = await cancelDuringStep(ok("done"));
  assert.equal(run.status, "cancelled");
  assert.equal(eventTypes(run).includes("edge_taken"), false, "the run did not advance");
  assert.equal(run.cursor, 0, "the cursor stays on the cancelled step");
});

test("a run cancelled during a CLI step stays cancelled when the step fails", async () => {
  const run = await cancelDuringStep({ ok: false, error: "killed" });
  assert.equal(run.status, "cancelled");
  assert.equal(eventTypes(run).includes("node_failed"), false);
});

test("cancelling a cancelled run changes nothing", () => {
  const factory = new Factory(dataDir(), { backend: "fake" });
  const { run } = factory.start("cancel twice", undefined, { workflow: "single" });
  factory.cancel(run.runId);
  const events = factory.get(run.runId).events.length;
  factory.cancel(run.runId);
  const after = factory.get(run.runId);
  assert.equal(after.status, "cancelled");
  assert.equal(after.events.length, events, "no second run_cancelled event");
});

async function moveTo(target: string): Promise<Run> {
  const factory = new Factory(dataDir(), { backend: "fake" });
  const { run } = factory.start("move goal", undefined, { workflow: "moves", input: { target } });
  factory.confirm(run.runId);
  await until(() => !["running", "needs_confirmation"].includes(factory.get(run.runId).status), "the run to end");
  return factory.get(run.runId);
}

test("a script that moves the workspace to a folder that does not exist fails the run", async () => {
  const missing = path.join(os.tmpdir(), "factory-engine-no-such-workspace");
  const run = await moveTo(missing);
  assert.equal(run.status, "failed");
  assert.match(String(run.events.find((event) => event.type === "run_failed")?.error), /is not a directory/);
  assert.equal(run.workspace, undefined);
});

test("a script that moves the workspace to a folder records the move once", async () => {
  const target = tempDir("factory-engine-workspace-");
  const run = await moveTo(target);
  assert.equal(run.status, "done");
  assert.equal(run.workspace, target);
  assert.deepEqual(run.events.filter((event) => event.type === "workspace_changed").map((event) => event.workspace), [target]);
});

/**
 * An owner pid no live process can have: above pid_max on Linux (at most 2^22) and macOS, and far above the pids
 * Windows hands out. A pid of an exited child could be reused by a new process while the test runs.
 */
const DEAD_PID = 2 ** 31 - 1;

function rewriteRun(dir: string, runId: string, change: (run: Run) => void): void {
  const file = path.join(dir, "runs", `${runId}.json`);
  const run = JSON.parse(fs.readFileSync(file, "utf8")) as Run;
  change(run);
  fs.writeFileSync(file, JSON.stringify(run));
}

test("a restart records run_recovered for each rescheduled run and for a reset supervisor", () => {
  const dir = dataDir();
  const first = new Factory(dir, { backend: "fake" });
  const { run } = first.start("recover goal", undefined, { workflow: "single" });
  const ownerPid = DEAD_PID;
  rewriteRun(dir, run.runId, (stored) => {
    Object.assign(stored, { status: "running", config: stored.proposal, ownerPid, supervisor: { status: "running", agent: SUPERVISOR_AGENT ?? "supervisor" } });
  });
  const second = new Factory(dir, { backend: "fake" });
  const recovered = second.get(run.runId).events.filter((event) => event.type === "run_recovered");
  assert.deepEqual(recovered.map((event) => ({ node: event.node, previousOwnerPid: event.previousOwnerPid })), [
    { node: undefined, previousOwnerPid: ownerPid },
    { node: "@supervisor", previousOwnerPid: ownerPid },
  ]);
  second.cancel(run.runId);
});

test("a restart keeps a waiting question by claiming a run whose owner is gone", () => {
  const dir = dataDir();
  const first = new Factory(dir, { backend: "fake" });
  const { run } = first.start("wait for a question", undefined, { workflow: "single" });
  rewriteRun(dir, run.runId, (stored) => {
    Object.assign(stored, { status: "waiting_for_user", ownerPid: DEAD_PID, config: stored.proposal, pendingQuestion: { id: "q-keep", text: "Keep it?", allowed: ["yes", "no"] } });
  });
  const second = new Factory(dir, { backend: "fake" });
  const restored = second.get(run.runId);
  assert.equal(restored.ownerPid, process.pid);
  assert.equal(restored.status, "waiting_for_user");
  assert.deepEqual(restored.pendingQuestion, { id: "q-keep", text: "Keep it?", allowed: ["yes", "no"] });
  second.cancel(run.runId);
});

test("a run that fails in its step logs one line with the run id and the error", async () => {
  const dir = dataDir();
  const first = new Factory(dir, { backend: "fake" });
  const { run } = first.start("failing goal", undefined, { workflow: "single" });
  rewriteRun(dir, run.runId, (stored) => {
    Object.assign(stored, { status: "running", ownerPid: DEAD_PID });
  });
  const errors = await capturedErrors(async () => {
    const second = new Factory(dir, { backend: "fake" });
    await until(() => second.get(run.runId).status === "failed", "the run to fail");
  });
  assert.deepEqual(errors.filter((line) => line.includes(run.runId)), [`run ${run.runId} failed: run ${run.runId} is not confirmed`]);
});

test("a prompt template sees the run id and the factory home, so a step can name a per-run branch or worktree", async () => {
  let seen = "";
  const factory = cliFactory(async (request) => {
    seen = request.prompt;
    return ok("done");
  });
  const { run } = factory.start("ids goal", undefined, { workflow: "ids" });
  factory.confirm(run.runId);
  await until(() => factory.get(run.runId).status === "done", "the ids run to finish");
  assert.equal(seen, `Run ${run.runId} in ${homeDataDir()}.`);
});

test("checkpoints node_started before the node runs", async () => {
  const dir = dataDir();
  const factory = new Factory(dir, { backend: "fake" });
  const { run } = factory.start("hold goal", undefined, { workflow: "checkpoint" });
  factory.confirm(run.runId);
  await holding;

  const saved = JSON.parse(fs.readFileSync(path.join(dir, "runs", `${run.runId}.json`), "utf8")) as Run;
  releaseHold();

  const started = saved.events.filter((event) => event.type === "node_started");
  assert.deepEqual(started.map((event) => event.node), ["checkpoint/hold"], "the step is in the run file while its script still runs");
  assert.equal(saved.events.at(-1)?.type, "node_started", "the checkpoint is written before the node runs, not after it returns");
  assert.equal(saved.status, "running");
  await until(() => factory.get(run.runId).status === "done", "the released run to finish");
});
