import "./helpers/isolated-home.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { ALLOWED_HOSTS, ALLOWED_ORIGIN, callerFor } from "./helpers/data-api.ts";
import { withEnv } from "./helpers/env.ts";
import { runReaches } from "./helpers/poll.ts";
import { tempDir } from "./helpers/temp.ts";
import { saveTierModels } from "../src/model-settings.ts";

const home = tempDir("factory-projects-home-");
process.env.FACTORY_HOME_DIR = home;

const { addProject, addRoot, discoverProjects, listProjects, projectById, projectInput, projectScopedInput, projectsAction, projectsCli, projectsFile, readRegistry, removeProject, removeRoot, suggestId } = await import("../src/projects.ts");
const { apiMiddleware, createDataApi, parseProjectsAction, statusFileOf } = await import("../src/viewer-data.ts");
const { loadFactoryConfig, projectsOf, withStatusCli, DEFAULT_PROJECTS } = await import("../src/config.ts");
const { loadHomeEnv, readSources, registerDataSource } = await import("../src/paths.ts");
const { validate } = await import("../src/spec.ts");
const { Factory, loadedWorkflows } = await import("../src/engine.ts");

const factoryDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const settings = { markers: [".agents/skills", ".opencode/agents"], maxDepth: 3 };

function reset(): void {
  fs.rmSync(projectsFile(), { force: true });
}

function folder(...parts: string[]): string {
  const dir = path.join(...parts);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function workspace(): string {
  return tempDir("factory-projects-ws-");
}

test("the registry lives in the factory home and starts empty", () => {
  reset();
  assert.equal(projectsFile(), path.join(home, "projects.json"));
  assert.deepEqual(readRegistry(), { schemaVersion: 1, roots: [], projects: [] });
  fs.writeFileSync(projectsFile(), JSON.stringify({ projects: [{ id: "Bad Id", path: "x" }, { id: "ok", path: "y" }, null], roots: ["r", 3] }));
  assert.deepEqual(readRegistry(), { schemaVersion: 1, roots: ["r"], projects: [{ id: "ok", path: "y" }] });
});

test("a registry that cannot be read is an error and is never overwritten", () => {
  reset();
  const ws = workspace();
  fs.writeFileSync(projectsFile(), "{ \"projects\": [ { \"id\": \"kept\", \"path\": ");
  assert.throws(() => listProjects(), /projects\.json/);
  assert.throws(() => addProject({ path: folder(ws, "new-app") }), /projects\.json/);
  assert.throws(() => addRoot(ws), /projects\.json/);
  assert.throws(() => removeRoot(ws), /projects\.json/);
  assert.equal(fs.readFileSync(projectsFile(), "utf8"), "{ \"projects\": [ { \"id\": \"kept\", \"path\": ", "the damaged file is left for the user to repair");
  reset();
});

test("a data source list that cannot be read is an error and is never overwritten", () => {
  const sources = path.join(home, "sources.json");
  fs.writeFileSync(sources, "{ \"dirs\": [");
  try {
    assert.throws(() => registerDataSource(workspace()), /sources\.json/);
    assert.equal(fs.readFileSync(sources, "utf8"), "{ \"dirs\": [");
  } finally {
    fs.rmSync(sources, { force: true });
  }
  const dataDir = workspace();
  registerDataSource(dataDir);
  assert.deepEqual(readSources(), [path.resolve(dataDir)], "a missing list starts empty");
  fs.rmSync(sources, { force: true });
});

test("add, find and remove projects; ids are unique kebab-case and folders are registered once", () => {
  reset();
  const ws = workspace();
  const app = folder(ws, "Sample App");
  const other = folder(ws, "x", "sample-app");
  const first = addProject({ path: app });
  assert.deepEqual(first, { id: "sample-app", path: app });
  assert.equal(addProject({ path: other }).id, "sample-app-2");
  assert.throws(() => addProject({ path: app }), /already registered as sample-app/);
  assert.throws(() => addProject({ path: folder(ws, "y"), id: "sample-app" }), /id sample-app is taken/);
  assert.throws(() => addProject({ path: folder(ws, "z"), id: "Bad" }), /kebab-case/);
  assert.throws(() => addProject({ path: path.join(ws, "missing") }), /is not a folder/);
  assert.throws(() => addProject({ path: "" }), /must be a folder path/);
  const market = folder(ws, "market");
  assert.equal(addProject({ path: folder(ws, "w"), id: "sample-web", marketplace: market }).marketplace, market);
  assert.equal(projectById("sample-web").path, path.join(ws, "w"));
  assert.throws(() => projectById("nope"), /unknown project nope/);
  assert.equal(removeProject("sample-app-2").path, other);
  assert.throws(() => removeProject("sample-app-2"), /unknown project/);
  assert.deepEqual(listProjects().map((p) => p.id), ["sample-app", "sample-web"]);
});

test("suggested ids come from the folder name", () => {
  assert.equal(suggestId("/x/My Repo!", []), "my-repo");
  assert.equal(suggestId("/x/___", []), "project");
  assert.equal(suggestId("/x/app", ["app", "app-2"]), "app-3");
});

test("discovery proposes marked folders under the roots, skips registered ones, worktrees, hidden and skipped folders", () => {
  reset();
  const ws = workspace();
  const one = folder(ws, "one");
  folder(one, ".agents", "skills");
  folder(one, "nested", ".opencode", "agents");
  const two = folder(ws, "group", "two");
  folder(two, ".opencode", "agents");
  const linked = folder(ws, "group", "two-wt");
  folder(linked, ".agents", "skills");
  fs.writeFileSync(path.join(linked, ".git"), "gitdir: /x/two/.git/worktrees/two-wt\n");
  folder(ws, "node_modules", "pkg", ".agents", "skills");
  folder(ws, ".hidden", "p", ".agents", "skills");
  folder(ws, "a", "b", "c", "too-deep", ".agents", "skills");
  const registered = folder(ws, "registered");
  folder(registered, ".agents", "skills");
  addProject({ path: registered });
  assert.deepEqual(addRoot(ws), [ws]);
  assert.deepEqual(addRoot(ws), [ws], "a root is added once");
  const found = discoverProjects(settings);
  assert.deepEqual(found.map((c) => [path.relative(ws, c.path), c.suggestedId, c.markers]), [
    [path.join("group", "two"), "two", [".opencode/agents"]],
    ["one", "one", [".agents/skills"]],
  ].sort((a, b) => path.join(ws, String(a[0])).localeCompare(path.join(ws, String(b[0])))));
  assert.equal(listProjects().length, 1, "discovery registers nothing");
  assert.deepEqual(discoverProjects(settings, [path.join(ws, "group")]).map((c) => c.suggestedId), ["two"]);
  assert.deepEqual(discoverProjects({ ...settings, maxDepth: 4 }).map((c) => c.suggestedId).sort(), ["one", "too-deep", "two"]);
  assert.deepEqual(removeRoot(ws), []);
  assert.deepEqual(discoverProjects(settings), []);
});

test("a run started for a project gets its folder, id and marketplace", () => {
  reset();
  const ws = workspace();
  const app = folder(ws, "app");
  const market = folder(ws, "market");
  addProject({ path: app, id: "sample-app", marketplace: market });
  assert.deepEqual(projectScopedInput(undefined, { repo: "o/r" }), { repo: "o/r" });
  assert.deepEqual(projectScopedInput("sample-app", { artifacts: ["a"] }), { marketplace: market, artifacts: ["a"], project: app, projectId: "sample-app" });
  assert.equal(projectScopedInput("sample-app", { project: app, marketplace: ws }).marketplace, ws, "an explicit marketplace wins");
  assert.throws(() => projectScopedInput("sample-app", { project: ws }), /not the folder of project sample-app/);
  assert.throws(() => projectScopedInput("nope", {}), /unknown project nope/);
  fs.rmSync(app, { recursive: true });
  assert.throws(() => projectInput("sample-app"), /does not exist/);
});

test("the shared projects action and the command line", () => {
  reset();
  const ws = workspace();
  const app = folder(ws, "app");
  folder(app, ".agents", "skills");
  assert.deepEqual(projectsAction({ action: "add_root", path: ws }), { roots: [ws] });
  assert.equal((projectsAction({ action: "discover" }) as { candidates: unknown[] }).candidates.length, 1);
  assert.equal((projectsAction({ action: "add", path: app, id: "sample-app" }) as { project: { id: string } }).project.id, "sample-app");
  assert.equal((projectsAction({ action: "list" }) as { projects: unknown[] }).projects.length, 1);
  assert.equal((projectsAction({ action: "remove", id: "sample-app" }) as { project: { id: string } }).project.id, "sample-app");
  assert.deepEqual(projectsAction({ action: "remove_root", path: ws }), { roots: [] });
  assert.throws(() => projectsAction({ action: "nope" as "list" }), /unknown projects action/);
  assert.deepEqual((projectsCli(["add", app, "--id", "sample-cli"]) as { id: string }).id, "sample-cli");
  assert.deepEqual(projectsCli(["roots", "add", ws]), [ws]);
  assert.deepEqual(projectsCli(["roots"]), [ws]);
  assert.equal((projectsCli(["discover", "--root", ws]) as unknown[]).length, 0, "the only marked folder is registered");
  assert.deepEqual(projectsCli(["roots", "remove", ws]), []);
  assert.equal((projectsCli(["list"]) as { projects: unknown[] }).projects.length, 1);
  assert.equal((projectsCli(["remove", "sample-cli"]) as { id: string }).id, "sample-cli");
  assert.throws(() => projectsCli(["nope"]), /usage: projects.ts/);
});

test("project settings come from the factory config with defaults, and the schema accepts them", () => {
  assert.deepEqual(projectsOf(null), DEFAULT_PROJECTS);
  assert.equal(projectsOf({ projects: { maxDepth: 5 } }).maxDepth, 5);
  assert.equal(loadFactoryConfig().projects.statusWorkflow, "olko-project-status");
  const config = JSON.parse(fs.readFileSync(path.join(factoryDir, "spec", "examples", "valid", "factory-config.json"), "utf8"));
  assert.equal(validate("factory-config", { ...config, projects: { markers: [".agents"], maxDepth: 2, statusWorkflow: "olko-project-status" } }).valid, true);
  assert.equal(validate("factory-config", { ...config, projects: { maxDepth: 99 } }).valid, false);
  assert.deepEqual(loadFactoryConfig().projects.statusBackend, { kind: "cli", cli: "opencode" });
  assert.equal(validate("factory-config", { ...config, projects: { statusBackend: { kind: "delegate" } } }).valid, false);
});

test("the project status workflow is one script-runner step that reads the project only", () => {
  const spec = loadedWorkflows().get("olko-project-status");
  assert.ok(spec, "olko-project-status loads");
  assert.deepEqual(spec.nodes.map((n) => n.id), ["scan"]);
  const yaml = fs.readFileSync(path.join(factoryDir, "workflows", "olko-project-status.yaml"), "utf8");
  assert.match(yaml, /skill: olko-factory-project/);
  assert.match(yaml, /--id \{\{input\.projectId\}\}/);
  assert.match(fs.readFileSync(path.join(factoryDir, "workflows", "olko-workflow-sync.yaml"), "utf8"), /\{\{#input\.artifacts\}\} `--only \{\{\.\}\}`\{\{\/input\.artifacts\}\}/);
});

function apiCall(data: ReturnType<typeof createDataApi>) {
  return callerFor(apiMiddleware(data, ALLOWED_HOSTS));
}

function writeRun(dataDir: string, runId: string, run: Record<string, unknown>): void {
  folder(dataDir, "runs");
  fs.writeFileSync(path.join(dataDir, "runs", `${runId}.json`), JSON.stringify({ runId, goal: "g", status: "done", config: null, answers: {}, ledger: [], events: [{ type: "run_created", at: "2026-11-20T10:00:00.000Z" }], thresholdsHit: [], cursor: 0, nodeTurn: 0, steps: 0, pendingQuestion: null, pendingWork: null, proposal: { roles: {}, budget: { maxCostUsd: 1, infoRatio: 0.5, pauseRatio: 0.8 } }, idempotencyKey: null, ...run }));
}

test("the viewer lists projects with their latest status, shows the status file and changes the registry on its own request", async () => {
  reset();
  const ws = workspace();
  const app = folder(ws, "app");
  folder(app, ".agents", "skills");
  addProject({ path: app, id: "sample-app" });
  const dataDir = workspace();
  const statusDir = folder(home, "project-status");
  const statusFile = path.join(statusDir, "sample-app-1.json");
  fs.writeFileSync(statusFile, JSON.stringify({ summary: "1 current", counts: { current: 1 }, artifacts: [{ id: "skill:sample-skill", state: "current" }] }));
  writeRun(dataDir, "r-0000000a", { workflow: "olko-project-status", input: { project: app, projectId: "sample-app" }, state: { scan: { scan: { file: statusFile } } } });
  writeRun(dataDir, "r-0000000b", { workflow: "olko-project-status", status: "failed", input: { projectId: "sample-app" }, events: [{ type: "run_created", at: "2026-11-21T10:00:00.000Z" }] });
  writeRun(dataDir, "r-0000000c", { workflow: "hello", input: {} });
  const data = createDataApi({ factoryDir, dataDir, configFile: path.join(factoryDir, "config", "factory.yaml"), demo: false });
  const call = apiCall(data);

  const listed = (await call("GET", "/api/projects")).body as { projects: { id: string; exists: boolean; runs: number; status: { runId: string; summary: string } }[]; statusWorkflow: string };
  assert.equal(listed.statusWorkflow, "olko-project-status");
  assert.deepEqual(listed.projects.map((p) => [p.id, p.exists, p.runs, p.status.runId, p.status.summary]), [["sample-app", true, 2, "r-0000000a", "1 current"]]);
  const status = await call("GET", "/api/projects/sample-app/status");
  assert.equal(status.status, 200);
  assert.equal((status.body as { data: { artifacts: unknown[] } }).data.artifacts.length, 1);
  assert.equal((await call("GET", "/api/projects/other/status")).status, 404);
  const runs = data.runs();
  assert.equal(runs.find((r) => r.runId === "r-0000000a")?.projectId, "sample-app");
  assert.equal(runs.find((r) => r.runId === "r-0000000c")?.projectId, null);

  const headers = { "x-factory-action": "projects", origin: ALLOWED_ORIGIN };
  assert.equal((await call("POST", "/api/projects", { body: { action: "discover", path: ws } })).status, 403, "needs the viewer header");
  assert.equal((await call("POST", "/api/projects", { headers: { ...headers, origin: "https://example.com" }, body: { action: "discover" } })).status, 403);
  const added = await call("POST", "/api/projects", { headers, body: { action: "add", path: folder(ws, "web"), id: "sample-web" } });
  assert.equal(added.status, 200);
  assert.equal((added.body as { project: { id: string } }).project.id, "sample-web");
  assert.equal((await call("POST", "/api/projects", { headers, body: { action: "list" } })).status, 400, "list is a GET");
  assert.equal((await call("POST", "/api/projects", { headers, body: "not json" })).status, 400);
  assert.equal((await call("POST", "/api/projects", { headers, body: { action: "add", path: 3 } })).status, 400);
  assert.equal((await call("POST", "/api/projects", { headers, body: { action: "remove", id: "sample-web" } })).status, 200);
});

test("project action bodies and status files are checked", () => {
  assert.deepEqual(parseProjectsAction({ action: "add", path: "/x", id: "", extra: 1 }), { action: "add", path: "/x" });
  assert.throws(() => parseProjectsAction([]), /JSON object/);
  assert.throws(() => parseProjectsAction({ action: "drop" }), /action must be/);
  assert.throws(() => parseProjectsAction({ action: "add", path: "x".repeat(1001) }), /path must be a string/);
  const dir = folder(workspace(), "project-status");
  const inside = path.join(dir, "a.json");
  fs.writeFileSync(inside, "{}");
  const outside = path.join(path.dirname(dir), "b.json");
  fs.writeFileSync(outside, "{}");
  assert.equal(statusFileOf({ scan: { scan: { file: inside } } }, dir), inside);
  assert.equal(statusFileOf({ scan: { scan: { file: outside } } }, dir), null, "only files in the status folder");
  assert.equal(statusFileOf({ scan: { file: path.join(dir, "missing.json") } }, dir), null);
  assert.equal(statusFileOf(null, dir), null);
});

test("the viewer's analyze action starts the status workflow for a project once, on the configured status backend", async () => {
  reset();
  const ws = workspace();
  const app = folder(ws, "app");
  addProject({ path: app, id: "sample-app" });
  const statusFile = path.join(folder(home, "project-status"), "sample-app-analyze.json");
  fs.writeFileSync(statusFile, JSON.stringify({ summary: "0 artifacts", counts: {}, artifacts: [] }));
  const prompts: string[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const stub = async (request: { prompt: string }) => {
    prompts.push(request.prompt);
    await gate;
    return { ok: true, text: `\`\`\`json\n${JSON.stringify({ file: statusFile, head: null, counts: {}, harnesses: [], workflows: [], summary: "0 artifacts" })}\n\`\`\``, turns: 1 };
  };
  const dataDir = workspace();
  const factory = new Factory(dataDir, { backend: "delegate", executors: { opencode: stub as never } });
  const data = createDataApi({ factoryDir, dataDir, configFile: path.join(factoryDir, "config", "factory.yaml"), demo: false, factory, listModels: async () => null });
  const call = apiCall(data);
  const headers = { "x-factory-action": "projects", origin: ALLOWED_ORIGIN };

  const listed = data.projects();
  assert.equal(listed.statusWorkflowInstalled, true);
  assert.equal(listed.canAnalyze, true);
  const first = await call("POST", "/api/projects", { headers, body: { action: "analyze", id: "sample-app" } });
  assert.equal(first.status, 200);
  const started = first.body as { runId: string; status: string; reused: boolean };
  assert.equal(started.reused, false);
  const run = factory.get(started.runId);
  assert.equal(run.workflow, "olko-project-status");
  assert.equal(run.input?.projectId, "sample-app");
  assert.equal(run.input?.project, app);
  assert.equal(typeof run.input?.marketplace, "string", "the status compares with the factory's marketplace checkout");
  assert.deepEqual(run.config?.backend, { kind: "cli", cli: "opencode" });
  assert.equal(data.projects().projects[0]?.analyzing, started.runId);
  const again = (await call("POST", "/api/projects", { headers, body: { action: "analyze", id: "sample-app" } })).body as { runId: string; reused: boolean };
  assert.deepEqual([again.runId, again.reused], [started.runId, true], "a running analysis is reused");

  release();
  assert.equal((await runReaches(factory, started.runId, ["done", "failed", "stopped", "cancelled"])).status, "done");
  assert.match(prompts[0] ?? "", /--id sample-app/);
  assert.equal(data.projects().projects[0]?.analyzing, null);
  assert.equal(data.projectStatus("sample-app")?.runId, started.runId);

  assert.equal((await call("POST", "/api/projects", { headers, body: { action: "analyze", id: "nope" } })).status, 400);
  const noFactory = apiCall(createDataApi({ factoryDir, dataDir, configFile: path.join(factoryDir, "config", "factory.yaml"), demo: false }));
  const refused = await noFactory("POST", "/api/projects", { headers, body: { action: "analyze", id: "sample-app" } });
  assert.equal(refused.status, 400);
  assert.match((refused.body as { error: string }).error, /cannot start runs/);
});

test("merge action starts olko-marketplace-merge for the project", async () => {
  reset();
  const app = folder(workspace(), "app");
  addProject({ path: app, id: "sample-app" });
  const dataDir = workspace();
  const stub = async () => ({ ok: true, text: "{}", turns: 1 });
  const factory = new Factory(dataDir, { backend: "delegate", executors: { opencode: stub as never } });
  const data = createDataApi({ factoryDir, dataDir, configFile: path.join(factoryDir, "config", "factory.yaml"), demo: false, factory, listModels: async () => null });
  const call = apiCall(data);
  const headers = { "x-factory-action": "projects", origin: ALLOWED_ORIGIN };

  const listed = data.projects();
  assert.equal(listed.mergeWorkflow, "olko-marketplace-merge");
  assert.equal(listed.mergeWorkflowInstalled, true);
  const first = await call("POST", "/api/projects", { headers, body: { action: "merge", id: "sample-app" } });
  assert.equal(first.status, 200);
  const started = first.body as { runId: string; reused: boolean };
  assert.equal(started.reused, false);
  const run = factory.get(started.runId);
  assert.equal(run.workflow, "olko-marketplace-merge");
  assert.equal(run.input?.projectId, "sample-app");
  assert.equal(run.input?.project, app);
  assert.equal(typeof run.input?.marketplace, "string");
  assert.deepEqual(run.config?.backend, { kind: "cli", cli: "opencode" });
  assert.equal((await call("POST", "/api/projects", { headers, body: { action: "merge", id: "nope" } })).status, 400);
  assert.deepEqual(parseProjectsAction({ action: "merge", id: "sample-app" }), { action: "merge", id: "sample-app" });
});

test("analyze refuses a missing status workflow and a delegate backend without a status backend", async () => {
  reset();
  const app = folder(workspace(), "app");
  addProject({ path: app, id: "sample-app" });
  const dataDir = workspace();
  const factory = new Factory(dataDir, { backend: "delegate" });
  const headers = { "x-factory-action": "projects", origin: ALLOWED_ORIGIN };
  const missing = path.join(workspace(), "factory.yaml");
  fs.writeFileSync(missing, fs.readFileSync(path.join(factoryDir, "config", "factory.yaml"), "utf8").replace("statusWorkflow: olko-project-status", "statusWorkflow: sample-missing"));
  const missingApi = createDataApi({ factoryDir, dataDir, configFile: missing, demo: false, factory });
  assert.equal(missingApi.projects().statusWorkflowInstalled, false);
  await assert.rejects(async () => missingApi.projectsAction({ action: "analyze", id: "sample-app" }), /workflow sample-missing is not installed/);

  const noBackend = path.join(workspace(), "factory.yaml");
  fs.writeFileSync(noBackend, fs.readFileSync(path.join(factoryDir, "config", "factory.yaml"), "utf8").replace(/\n\s*statusBackend:.*\n/, "\n"));
  await withEnv({ FACTORY_CONFIG: noBackend }, async () => {
    const api = createDataApi({ factoryDir, dataDir, configFile: noBackend, demo: false, factory });
    await assert.rejects(async () => api.projectsAction({ action: "analyze", id: "sample-app" }), /needs a CLI backend: set projects.statusBackend/);
    assert.equal(factory.runs.size, 0, "no run is created");
  });
  assert.deepEqual(parseProjectsAction({ action: "analyze", id: "sample-app" }), { action: "analyze", id: "sample-app" });
});

test("the viewer shows the tier models, saves them, and refuses a run whose model the CLI does not list", async () => {
  reset();
  const app = folder(workspace(), "app");
  addProject({ path: app, id: "sample-app" });
  const dataDir = workspace();
  const factory = new Factory(dataDir, { backend: "delegate" });
  const headers = { "x-factory-action": "projects", origin: ALLOWED_ORIGIN };
  const modelsHeaders = { "x-factory-action": "models", origin: ALLOWED_ORIGIN };
  const modelsFile = path.join(workspace(), "models.json");
  const listModels = async () => ["anthropic/claude-haiku-5-5", "opencode/deepseek-v4.1-flash-free"];

  await withEnv({ FACTORY_MODELS_FILE: modelsFile, FACTORY_TIER_MODELS: "" }, async () => {
    const call = apiCall(createDataApi({ factoryDir, dataDir, configFile: path.join(factoryDir, "config", "factory.yaml"), demo: false, factory, listModels }));
    assert.equal((await call("GET", "/api/models")).status, 403, "the model list needs the viewer's own request");
    const first = (await call("GET", "/api/models", { headers: modelsHeaders })).body as { configured: boolean; tiers: Record<string, string>; missing: string[]; available: string[] | null; envPinned: string[] };
    assert.equal(first.configured, false, "the factory still proposes its defaults");
    assert.deepEqual(first.missing, [], "the default models are listed");
    assert.equal(first.tiers.low, "claude-haiku-5-5");
    assert.deepEqual(first.available, ["anthropic/claude-haiku-5-5", "opencode/deepseek-v4.1-flash-free"]);
    assert.deepEqual(first.envPinned, []);

    const saved = await call("POST", "/api/models", { headers: modelsHeaders, body: { tiers: { low: "opencode/deepseek-v4.1-flash-free" } } });
    assert.equal(saved.status, 200);
    assert.equal((saved.body as { configured: boolean }).configured, true);
    assert.equal((saved.body as { tiers: Record<string, string> }).tiers.low, "opencode/deepseek-v4.1-flash-free");
    assert.equal((saved.body as { tiers: Record<string, string> }).tiers.high, "claude-haiku-5-5", "an unset tier keeps the default");
    assert.equal((JSON.parse(fs.readFileSync(modelsFile, "utf8")) as { tiers: Record<string, string> }).tiers.low, "opencode/deepseek-v4.1-flash-free");
    const partial = await call("POST", "/api/models", { headers: modelsHeaders, body: { tiers: { high: "opencode/deepseek-v4.1-flash-free" } } });
    assert.equal(partial.status, 200);
    assert.deepEqual((partial.body as { tiers: Record<string, string> }).tiers, { low: "opencode/deepseek-v4.1-flash-free", medium: "claude-haiku-5-5", high: "opencode/deepseek-v4.1-flash-free" }, "a later save of one tier keeps the earlier one");

    const tierRun = factory.start("tier check", undefined, { workflow: "olko-project-status" });
    assert.equal(tierRun.run.proposal.tiers.low, "opencode/deepseek-v4.1-flash-free", "a saved model applies to the next run of the same factory");

    assert.equal((await call("POST", "/api/models", { headers, body: { tiers: { low: "opencode/deepseek-v4.1-flash-free" } } })).status, 403, "needs the models action header");
    assert.equal((await call("POST", "/api/models", { headers: { ...modelsHeaders, origin: "https://example.com" }, body: { tiers: {} } })).status, 403, "a foreign origin is refused");
    assert.equal((await call("POST", "/api/models", { headers: modelsHeaders, body: { tiers: { low: "not a model" } } })).status, 400);
    assert.equal((await call("POST", "/api/models", { headers: modelsHeaders, body: { tiers: "low" } })).status, 400);
  });

  await withEnv({ FACTORY_MODELS_FILE: modelsFile, FACTORY_TIER_MODELS: "low=opencode/from-env" }, async () => {
    const call = apiCall(createDataApi({ factoryDir, dataDir, configFile: path.join(factoryDir, "config", "factory.yaml"), demo: false, factory, listModels }));
    const view = (await call("GET", "/api/models", { headers: modelsHeaders })).body as { envPinned: string[]; tiers: Record<string, string> };
    assert.deepEqual(view.envPinned, ["low"], "the page is told which tier the environment pins");
    assert.equal(view.tiers.low, "opencode/from-env", "the environment wins over the saved file");
    const refused = await call("POST", "/api/models", { headers: modelsHeaders, body: { tiers: { low: "opencode/a", high: "opencode/h" } } });
    assert.equal(refused.status, 400);
    assert.match((refused.body as { error: string }).error, /FACTORY_TIER_MODELS sets low/);
    assert.equal((await call("POST", "/api/models", { headers: modelsHeaders, body: { tiers: { high: "opencode/h" } } })).status, 200, "a tier that is not pinned still saves");
  });

  const call = apiCall(createDataApi({ factoryDir, dataDir, configFile: path.join(factoryDir, "config", "factory.yaml"), demo: false, factory, listModels: async () => [] }));
  const before = factory.runs.size;
  const refused = await call("POST", "/api/projects", { headers, body: { action: "analyze", id: "sample-app" } });
  assert.equal(refused.status, 400);
  assert.match((refused.body as { error: string }).error, /lists no models here/);
  assert.equal(factory.runs.size, before, "no run is created before the models are set");
});

test("the gate counts the resolved role tiers and the supervisor role only when the config has a supervisor", async () => {
  reset();
  const app = folder(workspace(), "app");
  addProject({ path: app, id: "sample-app" });
  const dataDir = workspace();
  const stub = async () => ({ ok: true, text: "{}", turns: 1 });
  const factory = new Factory(dataDir, { backend: "delegate", executors: { opencode: stub as never } });
  const headers = { "x-factory-action": "projects", origin: ALLOWED_ORIGIN };
  const base = fs.readFileSync(path.join(factoryDir, "config", "factory.yaml"), "utf8");
  const withSupervisor = path.join(workspace(), "factory.yaml");
  fs.writeFileSync(withSupervisor, base.replace("  context: low", "  context: low\n  supervisor: high"));
  const modelsFile = path.join(workspace(), "models.json");
  saveTierModels({ low: "opencode/a", medium: "opencode/a", high: "opencode/h" }, modelsFile);

  await withEnv({ FACTORY_MODELS_FILE: modelsFile, FACTORY_CONFIG: withSupervisor, FACTORY_TIER_MODELS: undefined }, async () => {
    const call = apiCall(createDataApi({ factoryDir, dataDir, configFile: withSupervisor, demo: false, factory, listModels: async () => ["opencode/a"] }));
    const refused = await call("POST", "/api/projects", { headers, body: { action: "analyze", id: "sample-app" } });
    assert.equal(refused.status, 400);
    assert.match((refused.body as { error: string }).error, /high uses opencode\/h/, "factory.yaml puts the supervisor on the high tier, whose model is missing");
  });

  await withEnv({ FACTORY_MODELS_FILE: modelsFile, FACTORY_CONFIG: path.join(factoryDir, "config", "factory.yaml"), FACTORY_TIER_MODELS: undefined }, async () => {
    const call = apiCall(createDataApi({ factoryDir, dataDir, configFile: path.join(factoryDir, "config", "factory.yaml"), demo: false, factory, listModels: async () => ["opencode/a"] }));
    assert.equal((await call("POST", "/api/projects", { headers, body: { action: "analyze", id: "sample-app" } })).status, 200, "without a supervisor section only the workflow's own low tier is checked");
  });
});

test("a run starts when the CLI cannot list models, and when only a tier the workflow does not use has no model", async () => {
  reset();
  const ws = workspace();
  const statusFile = path.join(folder(home, "project-status"), "sample-unused.json");
  fs.writeFileSync(statusFile, JSON.stringify({ summary: "0 artifacts", counts: {}, artifacts: [] }));
  const stub = async () => ({ ok: true, text: `\`\`\`json\n${JSON.stringify({ file: statusFile, head: null, counts: {}, harnesses: [], workflows: [], summary: "0 artifacts" })}\n\`\`\``, turns: 1 });
  const dataDir = workspace();
  const factory = new Factory(dataDir, { backend: "delegate", executors: { opencode: stub as never } });
  const headers = { "x-factory-action": "projects", origin: ALLOWED_ORIGIN };
  const modelsFile = path.join(workspace(), "models.json");
  saveTierModels({ low: "opencode/a", high: "opencode/h" }, modelsFile);

  await withEnv({ FACTORY_MODELS_FILE: modelsFile, FACTORY_TIER_MODELS: undefined }, async () => {
    const cannotListProject = folder(ws, "cannot-list");
    addProject({ path: cannotListProject, id: "cannot-list" });
    const cannotList = apiCall(createDataApi({ factoryDir, dataDir, configFile: path.join(factoryDir, "config", "factory.yaml"), demo: false, factory, listModels: async () => null }));
    assert.equal((await cannotList("POST", "/api/projects", { headers, body: { action: "analyze", id: "cannot-list" } })).status, 200, "nothing is checked when the CLI cannot list its models");

    const unusedProject = folder(ws, "unused-tier");
    addProject({ path: unusedProject, id: "unused-tier" });
    const unusedMissing = apiCall(createDataApi({ factoryDir, dataDir, configFile: path.join(factoryDir, "config", "factory.yaml"), demo: false, factory, listModels: async () => ["opencode/a"] }));
    const started = await unusedMissing("POST", "/api/projects", { headers, body: { action: "analyze", id: "unused-tier" } });
    assert.equal(started.status, 200, "the status workflow uses only the low tier, so a missing high model does not block it");
    const runId = (started.body as { runId: string }).runId;
    assert.equal((await runReaches(factory, runId, ["done", "failed", "stopped", "cancelled"])).status, "done");
  });
});

test("every entry module loads the factory home's .env before the modules that read settings on import", () => {
  for (const entry of ["src/server.ts", "src/stdio.ts", "src/viewer-server.ts", "app/vite.config.ts"]) {
    const firstImport = fs.readFileSync(path.join(factoryDir, entry), "utf8").split("\n").find((line) => line.startsWith("import "));
    assert.match(firstImport ?? "", /^import (\{ homeEnvNote \} from )?"(\.\/|\.\.\/src\/)home-env\.ts";$/, `${entry} imports home-env.ts first`);
  }
  const probeHome = workspace();
  fs.writeFileSync(path.join(probeHome, ".env"), "FACTORY_TURN_DELAY_MS=7\n");
  const probe = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", `import ${JSON.stringify(pathToFileURL(path.join(factoryDir, "src", "home-env.ts")).href)}; console.log(process.env.FACTORY_TURN_DELAY_MS);`], { encoding: "utf8", env: { ...process.env, FACTORY_HOME_DIR: probeHome } });
  assert.equal(probe.stdout.trim().split("\n").at(-1), "7", probe.stderr);
});

test("the start-up note names the loaded settings and never their values", async () => {
  const { homeEnv, homeEnvNote } = await import("../src/home-env.ts");
  const loaded = homeEnv.loaded;
  try {
    homeEnv.loaded = [];
    assert.equal(homeEnvNote(), null, "nothing loaded, nothing to say");
    homeEnv.loaded = ["FACTORY_STATUS_CLI", "FACTORY_TOKEN"];
    withEnv({ FACTORY_TOKEN_PROBE: "secret-value" }, () => {
      const note = homeEnvNote() ?? "";
      assert.match(note, /FACTORY_STATUS_CLI, FACTORY_TOKEN$/);
      assert.ok(note.includes(homeEnv.file));
      assert.ok(!note.includes("secret-value"));
    });
  } finally {
    homeEnv.loaded = loaded;
  }
});

test("FACTORY_STATUS_CLI from the factory home's .env picks the status backend on this device", () => {
  const settings = projectsOf({ projects: { statusBackend: { kind: "cli", cli: "opencode" } } });
  assert.deepEqual(withStatusCli(settings, undefined).statusBackend, { kind: "cli", cli: "opencode" }, "the config is the default");
  assert.deepEqual(withStatusCli(settings, "claude").statusBackend, { kind: "cli", cli: "claude" });
  assert.throws(() => withStatusCli(settings, "other"), /FACTORY_STATUS_CLI must be claude or opencode/);

  const envFile = path.join(workspace(), ".env");
  fs.writeFileSync(envFile, ["# device settings", "FACTORY_STATUS_CLI=claude", "FACTORY_SAMPLE_SET=from-file", ""].join("\n"));
  withEnv({ FACTORY_SAMPLE_SET: "from-environment", FACTORY_STATUS_CLI: undefined }, () => {
    assert.deepEqual(loadHomeEnv(envFile), ["FACTORY_STATUS_CLI"], "a variable already in the environment wins");
    assert.equal(process.env.FACTORY_SAMPLE_SET, "from-environment");
    assert.deepEqual(loadFactoryConfig().projects.statusBackend, { kind: "cli", cli: "claude" });
  });
  assert.deepEqual(loadHomeEnv(path.join(workspace(), "missing.env")), []);
  assert.deepEqual(loadHomeEnv(), [], "the factory home has no .env in the tests");
});
