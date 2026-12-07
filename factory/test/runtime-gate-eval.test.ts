import "./helpers/no-turn-delay.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { driveRun, stoppedBy, type DriveResult } from "./helpers/plan-driver.ts";
import { tempDir } from "./helpers/temp.ts";

type Factory = import("../src/engine.ts").Factory;

const json = (value: unknown) => `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;

const PLAN_DIR = "/tmp/opencode/runtime-gate-eval/plans/features/F";
const PROJECT = "/tmp/opencode/runtime-gate-eval/project";

const TASK = {
  task: {
    taskName: "MAIN-777 runtime gate",
    taskFile: `${PLAN_DIR}/task.md`,
    featurePlan: `${PLAN_DIR}/technical.md`,
    featureDir: PLAN_DIR,
    featureId: "F",
    tracker: `${PLAN_DIR}/tracker.md`,
    criteria: "- AC1 the runtime gate is authoritative\n",
    base: "origin/main",
  },
};

const WORKTREE = {
  worktree: {
    path: "/tmp/opencode/runtime-gate-eval/worktree",
    base: "origin/main",
    branch: "feat/runtime-gate-eval",
  },
};

const STACKS_JSON = {
  stacks: ["dotnet"],
  authors: [{ id: "dotnet", agentName: "olko-test-first-author" }],
  implementers: [{ id: "dotnet", agentName: "olko-dotnet-implementer" }],
  runners: [{ id: "dotnet", agentName: "olko-dotnet-test-runner" }],
};

const STACKS = { stacks: { stacks: STACKS_JSON } };

interface Started {
  factory: Factory;
  runId: string;
}

async function start(workflow: string, input: Record<string, unknown>, seed: Record<string, unknown>): Promise<Started> {
  const { Factory: FactoryClass } = await import("../src/engine.ts");
  const factory = new FactoryClass(tempDir("factory-runtime-gate-"), { backend: "delegate" });
  const { run } = factory.start("evaluate the runtime gate", undefined, { workflow, input });
  run.state = structuredClone(seed);
  factory.confirm(run.runId);
  return { factory, runId: run.runId };
}

/** Drives a run with the replies keyed by the last segment of each offered node path, and records every question. */
async function drive(
  started: Started,
  replies: Record<string, (prompt: string, visit: number) => string>,
  answer: (id: string, text: string) => string = () => "stop",
): Promise<DriveResult & { questions: { id: string; text: string }[] }> {
  const questions: { id: string; text: string }[] = [];
  const result = await driveRun(started.factory, started.runId, {
    reply: ({ nodePath, step, prompt, visit }) => {
      const handler = replies[step];
      if (!handler) throw new Error(`no scripted reply for ${nodePath}`);
      return handler(prompt, visit);
    },
    answer: (id, question) => {
      questions.push({ id, text: question.text });
      return answer(id, question.text);
    },
  });
  return { ...result, questions };
}

function edges(run: DriveResult["done"]): string[] {
  return run.events.filter((event) => event.type === "edge_taken").map((event) => `${event.from} -> ${event.to}`);
}

const E2E_PASS = "implementation | pass | every criterion passed; cleanup proof: none left";
const E2E_FAIL = "implementation | fail | AC3 failed: no report written";

/** The replies of a full verify run whose step 5a passes and whose Docker step runs; `runtime` is called per visit. */
function verifyReplies(runtime: (prompt: string, visit: number) => string, dockerCheck = "runtime | verified | recorded") {
  return {
    stacks: () => json(STACKS_JSON),
    style: () => "style | pass | none",
    runners: () => "tests | pass | 12 tests passed",
    check: () => json({ verdict: "pass", failures: [], testFailures: [] }),
    "e2e-recheck": () => E2E_PASS,
    "docker-rebuild": () => "docker | pass | pp-runtime-gate-eval; main project untouched",
    runtime,
    "docker-check": () => dockerCheck,
    teardown: () => "composed down pp-runtime-gate-eval; main project untouched",
  };
}

test("verify step 7: one NOT VERIFIED runtime is retried exactly once and a verified retry finishes the run", async () => {
  const started = await start("olko-impl-verify", {}, { ...TASK, ...WORKTREE, ...STACKS });
  const { done, prompts, questions } = await drive(
    started,
    verifyReplies((_prompt, visit) => (visit === 1 ? "runtime | not-verified | no tick after ten minutes" : "runtime | verified | tick 07:44Z, no errors")),
  );

  assert.equal(done.status, "done", JSON.stringify(done.events.slice(-3)));
  assert.deepEqual(questions, []);
  assert.equal(prompts.runtime?.length, 2, "the first NOT VERIFIED is retried exactly once");
  assert.equal(prompts["docker-check"]?.length, 1);
  assert.equal(prompts.teardown?.length, 1);
  const taken = edges(done);
  assert.ok(taken.includes("docker/runtime-gate -> docker/runtime"), "the retry edge was taken");
  assert.ok(taken.includes("docker/runtime-gate -> docker/docker-check"));
  assert.ok(taken.includes("docker/teardown -> END"), "a verified runtime reaches the end");
  assert.ok(!taken.some((edge) => edge.includes("alarm")), "no alarm on a verified retry");
});

test("verify step 7: a second NOT VERIFIED alarms the owner and stops; no later delivery step runs and the agent line cannot override the gate", async () => {
  const started = await start("olko-impl-verify", {}, { ...TASK, ...WORKTREE, ...STACKS });
  const { done, prompts, questions } = await drive(
    started,
    verifyReplies(
      () => "runtime | not-verified | Open-Meteo soil_moisture_0_1cm[193] is null",
      "runtime | verified | the recorder claims VERIFIED",
    ),
  );

  assert.ok(stoppedBy(done, /ALARM: Docker\/runtime verification could not be achieved/), JSON.stringify(done.events.slice(-4)));
  assert.equal(prompts.runtime?.length, 2, "exactly one retry, never a third attempt");
  assert.equal(prompts["docker-check"]?.length, 1, "the failure is recorded before the alarm");
  assert.equal(prompts.teardown?.length, 1, "the isolated project is torn down before the alarm");
  assert.equal(questions.length, 1);
  assert.equal(questions[0]!.id, "q-impl-runtime-alarm");
  assert.match(questions[0]!.text, /ALARM: THE DOCKER\/RUNTIME VERIFICATION \(STEP 7\) OF THIS TASK CANNOT BE ACHIEVED/);
  assert.match(questions[0]!.text, /Open-Meteo soil_moisture_0_1cm\[193\] is null/);
  assert.match(questions[0]!.text, /no commit, no merge, no closure/);
  assert.match(questions[0]!.text, /Docker step: pass/);
  const taken = edges(done);
  assert.ok(taken.includes("docker/teardown -> docker/alarm-runtime"));
  assert.ok(taken.includes("docker/alarm-runtime -> docker/stop-runtime-alarm"));
  assert.ok(!taken.includes("docker/teardown -> END"), "a NOT VERIFIED runtime never ends the workflow");
});

test("verify step 7: a failed Docker step stops with the alarm even when the runtime step and the recorder claim success", async () => {
  const started = await start("olko-impl-verify", {}, { ...TASK, ...WORKTREE, ...STACKS });
  const replies = { ...verifyReplies(() => "runtime | verified | tick 07:44Z"), "docker-rebuild": () => "docker | fail | port 5432 already allocated by the main stack" };
  const { done, prompts, questions } = await drive(started, replies);

  assert.ok(stoppedBy(done, /ALARM: Docker\/runtime verification could not be achieved/), JSON.stringify(done.events.slice(-4)));
  assert.equal(prompts.runtime?.length, 1, "a verified runtime is not retried");
  assert.equal(prompts.teardown?.length, 1, "the isolated project is still torn down");
  assert.equal(questions.length, 1);
  assert.match(questions[0]!.text, /Docker step: fail — port 5432 already allocated by the main stack/);
  assert.ok(edges(done).includes("docker/teardown -> docker/alarm-runtime"));
});

test("verify step 5a: two failed acceptance E2E rechecks alarm before Docker ever runs", async () => {
  const started = await start("olko-impl-verify", {}, { ...TASK, ...WORKTREE, ...STACKS });
  const { done, prompts, questions } = await drive(started, { ...verifyReplies(() => "runtime | verified | unused"), "e2e-recheck": () => E2E_FAIL });

  assert.ok(stoppedBy(done, /ALARM: acceptance E2E recheck could not be achieved/), JSON.stringify(done.events.slice(-4)));
  assert.equal(prompts["e2e-recheck"]?.length, 2, "step 5a is retried exactly once");
  assert.equal(prompts["docker-rebuild"], undefined, "the Docker step never runs after the alarm");
  assert.equal(questions.length, 1);
  assert.match(questions[0]!.text, /THE ACCEPTANCE E2E RECHECK OF THIS TASK CANNOT BE ACHIEVED/);
  assert.match(questions[0]!.text, /AC3 failed: no report written/);
  assert.ok(edges(done).includes("e2e-gate -> alarm-e2e"));
  assert.ok(edges(done).includes("alarm-e2e -> stop-e2e-alarm"));
});

const CLOSURE_SEED = { ...TASK, ...WORKTREE, "merge-retain": { "merge-retain": "deadbeef" } };

test("closure step 12: a second NOT-PASS post-merge runtime alarms and stops before the audit, cleanup and the report", async () => {
  const started = await start("olko-impl-closure", { project: PROJECT }, CLOSURE_SEED);
  const { done, prompts, questions } = await drive(started, {
    "e2e-decision": () => "closure | off | skipped: postMergeE2E off, evaluation",
    "post-merge": () => "closure | not verified | main stack serves 200 but the feature path returns no evidence",
  });

  assert.ok(stoppedBy(done, /ALARM: step 12 post-merge runtime could not be achieved/), JSON.stringify(done.events.slice(-4)));
  assert.equal(prompts["post-merge"]?.length, 2, "step 12 is retried exactly once");
  assert.equal(questions.length, 1);
  assert.equal(questions[0]!.id, "q-impl-post-merge-runtime-alarm");
  assert.match(questions[0]!.text, /THE POST-MERGE RUNTIME VERIFICATION OF THIS TASK CANNOT BE ACHIEVED/);
  assert.match(questions[0]!.text, /no evidence/);
  for (const later of ["feature-audit", "ask-cleanup", "finalize", "relocate", "cleanup"]) {
    assert.equal(prompts[later], undefined, `${later} must not run after the alarm`);
  }
  assert.ok(edges(done).includes("post-merge-gate -> alarm-post-merge"));
  assert.ok(edges(done).includes("alarm-post-merge -> stop-post-merge-alarm"));
});

test("closure step 11: two failed post-merge acceptance E2E runs alarm before step 12", async () => {
  const started = await start("olko-impl-closure", { project: PROJECT }, CLOSURE_SEED);
  const { done, prompts, questions } = await drive(started, {
    "e2e-decision": () => "closure | required | postMergeE2E required, step 11 runs next",
    "post-merge-e2e": () => "closure | not verified | criterion AC10 not verified: no screenshot",
  });

  assert.ok(stoppedBy(done, /ALARM: step 11 post-merge acceptance E2E could not be achieved/), JSON.stringify(done.events.slice(-4)));
  assert.equal(prompts["post-merge-e2e"]?.length, 2, "step 11 is retried exactly once");
  assert.equal(prompts["post-merge"], undefined, "step 12 never runs after the step 11 alarm");
  assert.equal(questions.length, 1);
  assert.match(questions[0]!.text, /THE POST-MERGE ACCEPTANCE E2E OF THIS TASK CANNOT BE ACHIEVED/);
  assert.match(questions[0]!.text, /no screenshot/);
  assert.ok(edges(done).includes("post-merge-e2e-gate -> alarm-post-merge-e2e"));
});
