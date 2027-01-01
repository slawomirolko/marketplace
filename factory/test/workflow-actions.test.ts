/**
 * The two workflow actions of the viewer's Workflows view: the static check of one workflow, and a run the page
 * starts for it (the same run `factory_start` creates).
 */
import "./helpers/isolated-home.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ALLOWED_HOSTS, ALLOWED_ORIGIN, callerFor } from "./helpers/data-api.ts";
import { tempDir } from "./helpers/temp.ts";

const home = tempDir("factory-workflow-actions-home-");
process.env.FACTORY_HOME_DIR = home;

const { apiMiddleware, createDataApi } = await import("../src/viewer-data.ts");
const { Factory } = await import("../src/engine.ts");
const { projectsAction } = await import("../src/projects.ts");
const { loadFactoryConfig } = await import("../src/config.ts");

const factoryDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const workflowsDir = path.join(factoryDir, "workflows");
const configFile = path.join(factoryDir, "config", "factory.yaml");
const headers = { "x-factory-action": "run-workflow", origin: ALLOWED_ORIGIN };
const PROJECT_ID = "sample-app";
const PROJECT_DIR = path.resolve(tempDir("factory-workflow-actions-project-"));
projectsAction({ action: "add", path: PROJECT_DIR, id: PROJECT_ID });

/** A started run as the route answers it. */
interface StartedBody {
  runId: string;
  status: string;
  reused: boolean;
  workflow: string;
  goal: string;
}

/** A data API over a delegate factory whose only executor blocks on `gate`, so a started run stays live. */
function harness() {
  const dataDir = tempDir("factory-workflow-actions-data-");
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const stub = async () => {
    await gate;
    return { ok: true, text: "```json\n{}\n```", turns: 1 };
  };
  const factory = new Factory(dataDir, { backend: "delegate", executors: { opencode: stub as never } });
  const data = createDataApi({ factoryDir, dataDir, configFile, demo: false, factory, listModels: async () => null });
  return { data, factory, call: callerFor(apiMiddleware(data, ALLOWED_HOSTS)), release };
}

/** A data API whose workflows folder is a temp one holding the given files. */
function apiWithWorkflows(files: Record<string, string>) {
  const root = tempDir("factory-workflow-actions-root-");
  const workflows = path.join(root, "workflows");
  fs.mkdirSync(workflows, { recursive: true });
  for (const [file, yaml] of Object.entries(files)) fs.writeFileSync(path.join(workflows, file), yaml);
  return createDataApi({ factoryDir: root, dataDir: tempDir("factory-workflow-actions-data-"), configFile, demo: false, listModels: async () => null });
}

/** A root workflow whose only step stops, with no state reference. */
const VALID_ROOT = `name: fine
version: 1.0.0
description: stops at once
entry: stop
nodes:
  - id: stop
    kind: script
    op: builtin.stop
    description: stops at once
edges:
  - { from: stop, to: END }
`;

/** A root workflow whose only step reads a state key that no step sets. */
const BROKEN_ROOT = `name: broken-root
version: 1.0.0
description: reads a state key nothing sets
entry: stop
nodes:
  - id: stop
    kind: script
    op: builtin.stop
    description: stops at once
    with:
      reason: "{{state.absent.reason}}"
edges:
  - { from: stop, to: END }
`;

test("the check of an installed workflow passes and is ok with its size", () => {
  const { data } = harness();

  const review = data.checkWorkflow("olko-review");
  assert.equal(review.name, "olko-review");
  assert.equal(review.ok, true, review.errors.join("; "));
  assert.ok(review.nodes > 0, "a checked workflow has nodes");
  assert.ok(review.edges > 0, "a checked workflow has edges");

  const missing = data.checkWorkflow("no-such-workflow");
  assert.equal(missing.ok, false);
  assert.deepEqual([missing.nodes, missing.edges], [0, 0]);
  assert.match(missing.errors[0] ?? "", /^no workflow file no-such-workflow\.yaml in /);
});

test("the cache optimizer workflow passes workflow validation", () => {
  const { data } = harness();

  const check = data.checkWorkflow("olko-opencode-cache-optimizer");
  assert.equal(check.ok, true, check.errors.join("; "));
  assert.ok(check.nodes > 0, "the checked workflow has nodes");
  assert.ok(check.edges > 0, "the checked workflow has edges");
});

test("an inlined part is checked without its own state references", () => {
  const { data } = harness();

  const part = data.checkWorkflow("olko-plan-editor-open");
  assert.equal(part.ok, true, part.errors.join("; "));

  const root = data.checkWorkflow("olko-plan-documentation");
  assert.equal(root.ok, true, root.errors.join("; "));
});

test("a root that reads state nothing sets is reported", () => {
  const check = apiWithWorkflows({ "broken-root.yaml": BROKEN_ROOT }).checkWorkflow("broken-root");

  assert.equal(check.ok, false);
  assert.ok(check.errors.some((error) => error.includes("reads state.absent.reason")), check.errors.join("; "));
});

test("a workflow file whose name does not match the file name is not ok", () => {
  const check = apiWithWorkflows({ "copy-review.yaml": fs.readFileSync(path.join(workflowsDir, "olko-review.yaml"), "utf8") }).checkWorkflow("copy-review");

  assert.equal(check.ok, false);
  assert.ok(check.errors.some((error) => error.includes("does not match the file name")), check.errors.join("; "));
});

test("a mid-edit sibling keeps the check a 200, without a size", async () => {
  const data = apiWithWorkflows({ "fine.yaml": VALID_ROOT, "broken.yaml": "name: [unclosed\n" });
  const response = await callerFor(apiMiddleware(data, ALLOWED_HOSTS))("GET", "/api/workflows/fine/check");

  assert.equal(response.status, 200, "a broken sibling is not a server error");
  const check = response.body as { ok: boolean; errors: string[]; nodes: number; edges: number };
  assert.equal(check.ok, false);
  assert.ok(check.errors.some((error) => error.includes("broken.yaml")), check.errors.join("; "));
  assert.deepEqual([check.nodes, check.edges], [0, 0]);
});

test("the check route is a GET and answers both a valid and an unknown name", async () => {
  const { call } = harness();

  const ok = await call("GET", "/api/workflows/olko-review/check");
  assert.equal(ok.status, 200);
  assert.equal((ok.body as { ok: boolean }).ok, true);

  const missing = await call("GET", "/api/workflows/no-such-workflow/check");
  assert.equal(missing.status, 200);
  assert.equal((missing.body as { ok: boolean }).ok, false);

  assert.equal((await call("POST", "/api/workflows/olko-review/check")).status, "next", "the check route is a GET");
});

test("starting a run needs the viewer's own request", async () => {
  const { factory, call } = harness();

  assert.equal((await call("POST", "/api/workflows/run", { body: { workflow: "olko-project-status" } })).status, 403, "needs the viewer header");
  assert.equal((await call("POST", "/api/workflows/run", { headers: { ...headers, origin: "https://example.com" }, body: { workflow: "olko-project-status" } })).status, 403, "another page");
  assert.equal(factory.runs.size, 0);
});

test("a run from the page is the run factory_start creates", async () => {
  const { factory, call, release } = harness();

  const response = await call("POST", "/api/workflows/run", { headers, body: { workflow: "olko-project-status", goal: "Check marketplace", input: { marketplace: "/tmp/m" } } });
  assert.equal(response.status, 200);
  const started = response.body as StartedBody;
  assert.equal(started.reused, false);
  assert.equal(started.status, "running");
  assert.equal(started.workflow, "olko-project-status");
  assert.equal(started.goal, "Check marketplace");

  const run = factory.get(started.runId);
  assert.equal(run.workflow, "olko-project-status");
  assert.equal(run.goal, "Check marketplace");
  assert.equal(run.input?.marketplace, "/tmp/m");

  release();
  assert.equal(factory.cancel(started.runId).status, "cancelled");
});

test("a run without a goal is named after its workflow", async () => {
  const { factory, call, release } = harness();

  const started = (await call("POST", "/api/workflows/run", { headers, body: { workflow: "olko-project-status" } })).body as StartedBody;
  assert.equal(started.goal, "Run olko-project-status");
  assert.equal(factory.get(started.runId).goal, "Run olko-project-status");

  release();
  assert.equal(factory.cancel(started.runId).status, "cancelled");
});

test("a project id scopes the run input like factory_start", async () => {
  const { factory, call, release } = harness();

  const response = await call("POST", "/api/workflows/run", { headers, body: { workflow: "olko-project-status", projectId: PROJECT_ID } });
  assert.equal(response.status, 200);
  const started = response.body as StartedBody;
  assert.equal(factory.get(started.runId).input?.project, PROJECT_DIR);
  assert.equal(factory.get(started.runId).input?.projectId, PROJECT_ID);

  release();
  assert.equal(factory.cancel(started.runId).status, "cancelled");
});

test("an input.project outside the project is refused", async () => {
  const { factory, call } = harness();

  const response = await call("POST", "/api/workflows/run", { headers, body: { workflow: "olko-project-status", projectId: PROJECT_ID, input: { project: tempDir("factory-workflow-actions-other-") } } });
  assert.equal(response.status, 409);
  assert.match(String((response.body as { error: string }).error), /is not the folder of project sample-app/);
  assert.equal(factory.runs.size, 0);
});

test("a body the run cannot use is refused before anything starts", async () => {
  const { factory, call } = harness();

  const bodies = [
    {},
    { workflow: "../x" },
    { workflow: "olko-project-status", input: [] },
    { workflow: "olko-project-status", input: { criteria: {} } },
    { workflow: "olko-project-status", input: { project: 5 } },
    { workflow: "olko-project-status", input: { switches: { "Bad Name": true } } },
    { workflow: "olko-project-status", input: { artifacts: ["Not A Name"] } },
    { workflow: "olko-project-status", input: { pr: 1.5 } },
    { workflow: "olko-project-status", input: { route: "everything" } },
  ];
  for (const body of bodies) {
    assert.equal((await call("POST", "/api/workflows/run", { headers, body })).status, 400, JSON.stringify(body));
  }
  const notJson = await call("POST", "/api/workflows/run", { headers, body: "{" });
  assert.equal(notJson.status, 400);
  const badScalar = await call("POST", "/api/workflows/run", { headers, body: { workflow: "olko-project-status", input: { criteria: {} } } });
  assert.equal((badScalar.body as { error: string }).error, "input.criteria must be a string of at most 20000 characters");
  assert.equal(factory.runs.size, 0);
});

test("an input key factory_start does not take is refused with its name", async () => {
  const { call } = harness();

  for (const key of ["cwd", "agentConfigDir"]) {
    const response = await call("POST", "/api/workflows/run", { headers, body: { workflow: "olko-project-status", input: { [key]: "/tmp/x" } } });
    assert.equal(response.status, 400);
    assert.equal((response.body as { error: string }).error, `input.${key} is not a factory_start input`);
  }
});

test("switches reach the run input", async () => {
  const { factory, call, release } = harness();

  const started = (await call("POST", "/api/workflows/run", { headers, body: { workflow: "olko-project-status", input: { switches: { "some-switch": true } } } })).body as StartedBody;
  assert.equal(factory.get(started.runId).input?.switches?.["some-switch"], true);

  release();
  assert.equal(factory.cancel(started.runId).status, "cancelled");
});

test("the feature workflow input keeps its feature request and slug", async () => {
  const { factory, call, release } = harness();

  const response = await call("POST", "/api/workflows/run", {
    headers,
    body: { workflow: "olko-software-factory-feature", input: { feature: "Add JSON output to the workflow validator", slug: "validate-workflows-json" } },
  });
  assert.equal(response.status, 200);
  const started = response.body as StartedBody;
  const run = factory.get(started.runId);
  assert.equal(run.input?.feature, "Add JSON output to the workflow validator");
  assert.equal(run.input?.slug, "validate-workflows-json");

  release();
  assert.equal(factory.cancel(started.runId).status, "cancelled");
});

test("the feature workflow input refuses a slug that is not kebab-case", async () => {
  const { call } = harness();

  const response = await call("POST", "/api/workflows/run", { headers, body: { workflow: "olko-software-factory-feature", input: { feature: "x", slug: "Not Kebab" } } });
  assert.equal(response.status, 400);
  assert.equal((response.body as { error: string }).error, "input.slug must be a kebab-case name");
});

test("a criteria of the factory_start cap fits the body", async () => {
  const { factory, call, release } = harness();
  const criteria = "x".repeat(20000);

  const response = await call("POST", "/api/workflows/run", { headers, body: { workflow: "olko-project-status", input: { criteria } } });
  assert.equal(response.status, 200);
  const started = response.body as StartedBody;
  assert.equal(factory.get(started.runId).input?.criteria, criteria);

  release();
  assert.equal(factory.cancel(started.runId).status, "cancelled");
});

test("empty inputs are dropped the way factory_start drops them", async () => {
  const { factory, call, release } = harness();

  const input = { project: "", switches: {}, artifacts: [], fresh: false, pr: 0 };
  const started = (await call("POST", "/api/workflows/run", { headers, body: { workflow: "olko-project-status", input } })).body as StartedBody;
  const run = factory.get(started.runId);
  assert.deepEqual(Object.keys(run.input ?? {}).sort(), ["switches"], "only the factory's own switches remain");
  assert.deepEqual(run.input?.switches, loadFactoryConfig().switches);

  release();
  assert.equal(factory.cancel(started.runId).status, "cancelled");
});

test("a workflow that is not installed cannot start a run", async () => {
  const { factory, call } = harness();

  const response = await call("POST", "/api/workflows/run", { headers, body: { workflow: "no-such-workflow" } });
  assert.equal(response.status, 409);
  assert.match(String((response.body as { error: string }).error), /is not installed/);
  assert.equal(factory.runs.size, 0);
});

test("two requests at once start one run, not two", async () => {
  const { factory, call, release } = harness();

  const body = { workflow: "olko-project-status", goal: "Check marketplace" };
  const [first, second] = await Promise.all([call("POST", "/api/workflows/run", { headers, body }), call("POST", "/api/workflows/run", { headers, body })]);
  const startedA = (first.body as StartedBody).runId;
  const startedB = (second.body as StartedBody).runId;
  assert.equal(startedA, startedB, "the second request waits for the start in flight");
  assert.equal(factory.runs.size, 1);

  release();
  assert.equal(factory.cancel(startedA).status, "cancelled");
});

test("a second request after the first run is live starts a second run", async () => {
  const { factory, call, release } = harness();

  const body = { workflow: "olko-project-status", goal: "Check marketplace" };
  const first = (await call("POST", "/api/workflows/run", { headers, body })).body as StartedBody;
  const second = (await call("POST", "/api/workflows/run", { headers, body })).body as StartedBody;

  assert.notEqual(first.runId, second.runId, "a person may want a second run of the same workflow");
  assert.equal(second.reused, false);
  assert.equal(factory.runs.size, 2);

  release();
  assert.equal(factory.cancel(first.runId).status, "cancelled");
  assert.equal(factory.cancel(second.runId).status, "cancelled");
});

/**
 * The diagnostic run of an attached session: POST /api/sessions/diagnose with the viewer's
 * `run-session-diagnose` header and `{ tool, sessionId }` starts the diagnostic workflow with
 * `input.session`/`input.sessionTool`, one run per session.
 */
const diagnoseHeaders = { "x-factory-action": "run-session-diagnose", origin: ALLOWED_ORIGIN };
const SESSION_A = "ses_aaaaaaaa";
const SESSION_B = "ses_bbbbbbbb";

test("starts one diagnostic run per session", async () => {
  const { factory, call, release } = harness();

  const first = await call("POST", "/api/sessions/diagnose", { headers: diagnoseHeaders, body: { tool: "opencode", sessionId: SESSION_A } });
  assert.equal(first.status, 200, JSON.stringify(first.body ?? { status: first.status }));
  const second = await call("POST", "/api/sessions/diagnose", { headers: diagnoseHeaders, body: { tool: "opencode", sessionId: SESSION_B } });
  assert.equal(second.status, 200, JSON.stringify(second.body ?? { status: second.status }));

  const firstRun = first.body as StartedBody;
  const secondRun = second.body as StartedBody;
  assert.notEqual(firstRun.runId, secondRun.runId, "two different sessions are two runs, not one reused run");
  assert.equal(factory.runs.size, 2);
  assert.deepEqual(
    [factory.get(firstRun.runId).input?.session, factory.get(secondRun.runId).input?.session],
    [SESSION_A, SESSION_B],
    "each run carries its own session",
  );
  assert.deepEqual([factory.get(firstRun.runId).input?.sessionTool, factory.get(secondRun.runId).input?.sessionTool], ["opencode", "opencode"]);

  release();
  assert.equal(factory.cancel(firstRun.runId).status, "cancelled");
  assert.equal(factory.cancel(secondRun.runId).status, "cancelled");
});
