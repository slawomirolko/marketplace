import fs from "node:fs";
import { loadWorkflowSpecs } from "./workflow-yaml.ts";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { Factory, loadedWorkflows } from "./engine.ts";
import { errorMessage } from "./errors.ts";
import { runReport, subgraphCosts } from "./run-report.ts";
import type { SubgraphCost } from "./run-report.ts";
import { runTimeline } from "./run-timing.ts";
import type { RunTimeline } from "./run-timing.ts";
import { homeDataDir, longPath, readSources } from "./paths.ts";
import { describeAgent, marketplaceDir } from "./marketplace-agents.ts";
import { readQuestions } from "./questions.ts";
import type { AskedQuestion } from "./questions.ts";
import { loadFactoryConfig, memoryLayerOf, projectsOf } from "./config.ts";
import { projectScopedInput, projectsAction, readRegistry } from "./projects.ts";
import type { Project, ProjectsActionRequest } from "./projects.ts";
import { standaloneNames, workflowsThatRan } from "./standalone.ts";
import { readLock, scanMarketplace, updateMarketplace } from "./sources-lock.ts";
import { definedFields } from "./fields.ts";
import type { MarketplaceScan, UpdateResult } from "./sources-lock.ts";
import { execFileSync } from "node:child_process";
import { cliModelId, hostExec } from "./cli-backend.ts";
import { checkWorkflow as checkWorkflowFromYaml } from "./validate-workflows.ts";
import type { AgentInfo } from "./marketplace-agents.ts";
import type { Coverage, FactoryConfigFile, QuestionItem, Report, Run, RunInput, Tier, WorkflowSpec } from "./types.ts";
import { TIERS, parseTierModelsEnv, readTierModels, saveTierModels, tierModels } from "./model-settings.ts";
import { availableModels } from "./model-discovery.ts";
import { DEFAULT_TIER_MODELS } from "./models.ts";

const RUN_ID = /^r-[a-f0-9]{8}$/;

/** The workflow the stale badge starts: it brings the factory workflows back in line with their changed sources. */
export const SYNC_WORKFLOW = "olko-workflow-sync";

/** A run the viewer started: its id, its status, and whether it returned the run already in progress. */
export interface StartedRun {
  runId: string;
  status: Run["status"];
  reused: boolean;
}

/** The static check of one workflow as the page shows it: its problems, and its size. */
export interface WorkflowCheckView {
  name: string;
  ok: boolean;
  errors: string[];
  nodes: number;
  edges: number;
}

/** A run the page starts for the selected workflow: its goal, an optional registered project and optional inputs. */
export interface ViewerRunRequest {
  workflow: string;
  goal: string;
  projectId?: string;
  input: RunInput;
}

export interface DataApiOptions {
  factoryDir: string;
  dataDir: string;
  configFile: string;
  demo: boolean;
  /** The factory of this process. Only its own runs can be answered from the viewer. */
  factory?: Factory;
  /** The model discovery of a backend; the tests pass a stub instead of running a CLI. */
  listModels?: (cli: string) => Promise<string[] | null>;
}

/** The tier-to-model map of this device, what the models.json sets, and whether the CLI lists those models. */
export interface TierModelsView {
  /** The CLI whose models a run uses: the configured status backend, else `opencode`. */
  cli: string;
  /** The model of every tier now in force. */
  tiers: Record<Tier, string>;
  /** The tiers set in `models.json` or `FACTORY_TIER_MODELS`; empty means the factory still proposes its defaults. */
  saved: Partial<Record<Tier, string>>;
  /** Whether this device set any tier model. */
  configured: boolean;
  /** The model ids the CLI lists, or null when it cannot list them (nothing is checked then). */
  available: string[] | null;
  /** The tiers whose model the CLI does not list, so a run would stop at its first model call. */
  missing: Tier[];
  /** The id the CLI receives for each tier, after the alias mapping. */
  cliModels: Record<Tier, string>;
  /** The tiers `FACTORY_TIER_MODELS` pins on this machine; the page cannot change them. */
  envPinned: Tier[];
}

/** The report of one run as the viewer shows it, with subgraph costs for the graph of the run's own workflow. */
export function viewerReport(run: Run, specs: WorkflowSpec[]): ViewerReport {
  const report = runReport(run);
  const root = report.workflow.split("@")[0] ?? report.workflow;
  return { ...report, ...runTimeline(run), bySubgraph: subgraphCosts(specs, root, report.byNode) };
}

export interface PendingDecision {
  runId: string;
  goal: string;
  workflow: string;
  questionId: string;
  text: string;
  allowed: string[];
  multiple: boolean;
  items: QuestionItem[];
  /** Free-text questions: the value the answer field starts with. */
  default: string | null;
}

export interface RunListItem {
  runId: string;
  goal: string;
  status: Run["status"];
  createdAt: string | null;
  costUsd: number;
  coverage: Coverage;
  harness: string | null;
  synthetic: boolean;
  requestedModels: string[];
  usedModels: string[];
  source: string;
  workflow: string;
  ran: string[];
  projectId: string | null;
}

/** The latest finished status run of a project and the status file it wrote. */
export interface ProjectStatusView {
  runId: string;
  status: Run["status"];
  createdAt: string | null;
  data: unknown;
}

export interface ProjectView extends Project {
  exists: boolean;
  runs: number;
  /** The status run that is in progress for this project, if any. */
  analyzing: string | null;
  status: { runId: string; createdAt: string | null; summary: string | null; counts: Record<string, number> | null } | null;
}

/** The run report with what the viewer draws on top of it: the cost of each subgraph and the timed passes and calls. */
export interface ViewerReport extends Report, RunTimeline {
  bySubgraph: Record<string, SubgraphCost>;
}

export interface RunDetail {
  run: Pick<Run, "runId" | "goal" | "status" | "config" | "answers" | "ledger" | "events" | "pendingQuestion" | "pendingWorkItems">;
  report: ViewerReport;
  questions: AskedQuestion[];
}

export interface DataApi {
  dataDir: string;
  ensureDemo(): Promise<boolean>;
  workflows(): (WorkflowSpec & { standalone: boolean })[];
  agents(): Record<string, AgentInfo>;
  config(): FactoryConfigFile;
  runs(): RunListItem[];
  run(runId: string): RunDetail | null;
  stale(): MarketplaceScan;
  update(): Promise<UpdateResult & MarketplaceScan>;
  sync(): Promise<StartedRun>;
  /** The sync run this process already works on, so a page opened later still shows the button busy. */
  syncStatus(): { runId: string; status: string } | null;
  checkWorkflow(name: string): WorkflowCheckView;
  runWorkflow(request: ViewerRunRequest): Promise<StartedRun & { workflow: string; goal: string }>;
  projects(): { roots: string[]; projects: ProjectView[]; statusWorkflow: string; statusWorkflowInstalled: boolean; mergeWorkflow: string; mergeWorkflowInstalled: boolean; canAnalyze: boolean };
  projectStatus(id: string): ProjectStatusView | null;
  projectsAction(request: ViewerProjectsRequest): object | Promise<object>;
  models(): Promise<TierModelsView>;
  saveModels(body: unknown): Promise<TierModelsView>;
  pending(): PendingDecision[];
  answer(runId: string, questionId: string, answer: string): PendingDecision[];
}

export interface ApiRequest {
  method?: string | undefined;
  url?: string | undefined;
  headers?: Record<string, string | string[] | undefined>;
  on?(event: string, listener: (chunk?: unknown) => void): unknown;
}

const MAX_BODY = 64 * 1024;

function readBody(req: ApiRequest): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (!req.on) return resolve(undefined);
    let data = "";
    req.on("data", (chunk) => {
      data += String(chunk);
      if (data.length > MAX_BODY) reject(new Error("request body is too large"));
    });
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : undefined);
      } catch {
        reject(new Error("request body is not JSON"));
      }
    });
    req.on("error", (error) => reject(error instanceof Error ? error : new Error(String(error))));
  });
}

/** A project action from the viewer: a registry action, analyze (starts the status workflow for one project) or merge (starts the merge workflow). */
export type ViewerProjectsRequest = Omit<ProjectsActionRequest, "action"> & { action: ProjectsActionRequest["action"] | "analyze" | "merge" };

const PROJECT_ACTIONS = new Set(["add", "remove", "add_root", "remove_root", "discover", "analyze", "merge"]);
const IN_PROGRESS = new Set<Run["status"]>(["needs_confirmation", "running", "waiting_for_user", "waiting_for_client"]);

/** A project action from the viewer: only the known fields, only strings. */
export function parseProjectsAction(body: unknown): ViewerProjectsRequest {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("the request body must be a JSON object");
  const b = body as Record<string, unknown>;
  if (typeof b.action !== "string" || !PROJECT_ACTIONS.has(b.action)) throw new Error("action must be add, remove, add_root, remove_root, discover, analyze or merge");
  const text = (name: string) => {
    const value = b[name];
    if (value === undefined || value === "") return undefined;
    if (typeof value !== "string" || value.length > 1000) throw new Error(`${name} must be a string`);
    return value;
  };
  const dir = text("path");
  const id = text("id");
  const marketplace = text("marketplace");
  return { action: b.action as ViewerProjectsRequest["action"], ...definedFields({ path: dir, id, marketplace }) };
}

const WORKFLOW_NAME = /^[a-z][a-z0-9-]*$/;
const PROJECT_ID = /^[a-z0-9][a-z0-9-]*$/;
const MAX_GOAL_CHARS = 2000;
const MAX_INPUT_KEYS = 30;
const MAX_INPUT_TEXT = 20000;
const MAX_INPUT_ITEMS = 50;
const INPUT_PATH_KEYS = ["project", "marketplace", "target", "olko", "user", "workflowsDir"] as const;
const RUN_INPUT_KEYS = new Set(["repo", "pr", "fresh", "plan", "criteria", "project", "marketplace", "artifacts", "target", "targetName", "olko", "user", "stateDir", "switches", "idea", "route", "featureId", "base", "taskId", "adopt", "workflowsDir"]);
const RUN_INPUT_TEXT_KEYS = new Set(["repo", "plan", "criteria", "project", "marketplace", "target", "targetName", "olko", "user", "stateDir", "idea", "featureId", "base", "taskId", "workflowsDir"]);
const RUN_ROUTES = new Set(["discovery", "planning", "both"]);
const SWITCH_NAME = /^[a-z][a-z0-9-]*$/;
const ARTIFACT_NAME = /^[a-z0-9-]+$/;

function isScalarInputValue(value: unknown): boolean {
  if (typeof value === "string") return value.length <= MAX_INPUT_TEXT;
  if (typeof value === "number") return Number.isFinite(value);
  return typeof value === "boolean";
}

function isSwitchMap(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value as Record<string, unknown>);
  return entries.length <= MAX_INPUT_KEYS && entries.every(([name, flag]) => SWITCH_NAME.test(name) && typeof flag === "boolean");
}

function isArtifactList(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0 && value.length <= MAX_INPUT_ITEMS && value.every((item) => typeof item === "string" && ARTIFACT_NAME.test(item));
}

/** The problem of one `factory_start` input field, or null when the value has its type. */
function inputFieldError(key: string, value: unknown): string | null {
  switch (key) {
    case "switches":
      return isSwitchMap(value) ? null : "switches must map kebab-case names to true or false";
    case "artifacts":
      return isArtifactList(value) ? null : "input.artifacts must be a non-empty list of kebab-case artifact names";
    case "pr":
      return Number.isInteger(value) && (value as number) > 0 ? null : "input.pr must be a positive integer";
    case "route":
      return typeof value === "string" && RUN_ROUTES.has(value) ? null : "input.route must be discovery, planning or both";
    case "fresh":
    case "adopt":
      return typeof value === "boolean" ? null : `input.${key} must be true or false`;
    default:
      return RUN_INPUT_TEXT_KEYS.has(key) ? (typeof value === "string" && value.length <= MAX_INPUT_TEXT ? null : `input.${key} must be a string of at most ${MAX_INPUT_TEXT} characters`) : isScalarInputValue(value) ? null : `input.${key} must be a string, a number or a boolean`;
  }
}

/** A field that carries nothing, like `definedFields` drops it: falsy, an empty switch map or an empty artifact list. */
function isEmptyInput(key: string, value: unknown): boolean {
  if (key === "artifacts") return Array.isArray(value) && value.length === 0;
  if (key === "switches") return typeof value === "object" && value !== null && !Array.isArray(value) && Object.keys(value).length === 0;
  return !value;
}

/** The path inputs the way `factory_start` reads them: their long form, and `stateDir` resolved. */
function normalisedInput(input: RunInput): RunInput {
  const result: RunInput = { ...input };
  for (const key of INPUT_PATH_KEYS) {
    const value = result[key];
    if (typeof value === "string") result[key] = longPath(value);
  }
  if (typeof result.stateDir === "string") result.stateDir = path.resolve(result.stateDir);
  return result;
}

/** The run input of the page: only the fields `factory_start` takes, each with its type, and without the empty ones. */
function parsedInput(input: unknown): RunInput {
  if (input === undefined) return {};
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("input must be a JSON object");
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > MAX_INPUT_KEYS) throw new Error(`input must hold at most ${MAX_INPUT_KEYS} keys`);
  for (const [key] of entries) {
    if (!RUN_INPUT_KEYS.has(key)) throw new Error(`input.${key} is not a factory_start input`);
  }
  const kept = Object.fromEntries(entries.filter(([key, value]) => !isEmptyInput(key, value)));
  for (const [key, value] of Object.entries(kept)) {
    const error = inputFieldError(key, value);
    if (error) throw new Error(error);
  }
  return normalisedInput(kept as RunInput);
}

/** A run request from the page: the workflow, its goal and the run input, the same fields `factory_start` takes. */
export function parseWorkflowRun(body: unknown): ViewerRunRequest {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("the request body must be a JSON object");
  const b = body as Record<string, unknown>;
  if (typeof b.workflow !== "string" || !WORKFLOW_NAME.test(b.workflow)) throw new Error("workflow must be a lowercase kebab-case name");
  const workflow = b.workflow;
  if (b.goal !== undefined && typeof b.goal !== "string") throw new Error(`goal must be a string of at most ${MAX_GOAL_CHARS} characters`);
  const goal = typeof b.goal === "string" ? b.goal.trim() : "";
  if (goal.length > MAX_GOAL_CHARS) throw new Error(`goal must be a string of at most ${MAX_GOAL_CHARS} characters`);
  const projectId = b.projectId;
  if (projectId !== undefined && (typeof projectId !== "string" || !PROJECT_ID.test(projectId))) throw new Error("projectId must be a lowercase kebab-case name");
  return { workflow, goal: goal || `Run ${workflow}`, ...(typeof projectId === "string" ? { projectId } : {}), input: parsedInput(b.input) };
}

/** The status file named in a status run's state; only JSON files in the factory home's project-status folder. */
export function statusFileOf(state: unknown, statusDir = path.join(homeDataDir(), "project-status")): string | null {
  if (!state || typeof state !== "object") return null;
  const root = path.resolve(statusDir);
  const queue: unknown[] = [state];
  while (queue.length) {
    const value = queue.shift();
    if (!value || typeof value !== "object") continue;
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      if (key === "file" && typeof inner === "string" && inner.endsWith(".json")) {
        const full = path.resolve(inner);
        if (full.startsWith(root + path.sep) && fs.existsSync(full)) return full;
      } else if (inner && typeof inner === "object") queue.push(inner);
    }
  }
  return null;
}

export interface JsonResponse {
  writeHead(status: number, headers: Record<string, string>): { end(body: string): unknown };
}

function readJson(file: string): unknown {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

async function finishFakeRun(factory: Factory, goal: string): Promise<Run> {
  const { run } = factory.start(goal);
  factory.confirm(run.runId, { backend: { kind: "fake" } });
  for (;;) {
    const { run: current } = await factory.waitForChange(run.runId, 30000);
    const question = current.pendingQuestion;
    if (current.status === "waiting_for_user" && question) {
      factory.answer(run.runId, question.id, question.id === "q-budget-pause" ? "continue" : "extend");
      continue;
    }
    if (current.status !== "running") return current;
  }
}

/** Runs of this process that wait for an answer with fixed choices: the viewer can answer them. */
function answerable(factory: Factory | undefined): Run[] {
  if (!factory) return [];
  return [...factory.runs.values()].filter((run) => run.status === "waiting_for_user" && run.ownerPid === process.pid && Boolean(run.pendingQuestion));
}

export function createDataApi(options: DataApiOptions): DataApi {
  const { factoryDir, dataDir, configFile, demo, factory } = options;
  const readConfig = (): FactoryConfigFile => {
    const text = fs.readFileSync(configFile, "utf8");
    return (/\.ya?ml$/i.test(configFile) ? parseYaml(text) : JSON.parse(text)) as FactoryConfigFile;
  };
  const runsDir = path.join(dataDir, "runs");
  const listModels = options.listModels ?? availableModels;

  function runFiles(): string[] {
    if (!fs.existsSync(runsDir)) return [];
    return fs.readdirSync(runsDir).filter((f) => RUN_ID.test(path.basename(f, ".json")));
  }

  function allRunFiles(): { file: string; source: string }[] {
    const sources = [path.resolve(dataDir), ...(path.resolve(dataDir) === path.resolve(homeDataDir()) ? readSources() : [])];
    return [...new Set(sources)].flatMap((dir) => {
      const runs = path.join(dir, "runs");
      if (!fs.existsSync(runs)) return [];
      const source = dir === path.resolve(dataDir) ? "main" : `test · ${path.basename(dir)}`;
      return fs.readdirSync(runs).filter((f) => RUN_ID.test(path.basename(f, ".json"))).map((f) => ({ file: path.join(runs, f), source }));
    });
  }

  let demoRun: Promise<Run> | null = null;

  /** The starts of this process still in flight, one per workflow: a second click waits for the first instead of doubling it. */
  const starting = new Map<string, Promise<StartedRun>>();

  return {
    dataDir,

    async ensureDemo() {
      if (demoRun) {
        await demoRun;
        return false;
      }
      if (!demo || runFiles().length > 0) return false;
      demoRun = finishFakeRun(new Factory(dataDir, { backend: "fake" }), "add a greeting function (demo run, fake model)").catch((error: unknown) => {
        demoRun = null;
        throw error;
      });
      await demoRun;
      return true;
    },

    workflows() {
      const specs = loadWorkflowSpecs(path.join(factoryDir, "workflows"));
      const standalone = standaloneNames(specs, marketplaceDir());
      return specs.map((s) => ({ ...s, standalone: standalone.has(s.name) }));
    },

    agents() {
      const memoryLayer = memoryLayerOf(readConfig());
      const names = new Set<string>();
      for (const w of loadWorkflowSpecs(path.join(factoryDir, "workflows"))) {
        for (const n of w.nodes) {
          if (n.agent) names.add(n.agent);
          if (n.skill) names.add(n.skill);
          for (const a of n.agents ?? []) if (a.agent) names.add(a.agent);
        }
      }
      return Object.fromEntries([...names].sort().flatMap((name) => {
        const info = describeAgent(name, memoryLayer);
        return info ? [[name, info]] : [];
      }));
    },

    config() {
      return readConfig();
    },

    runs() {
      const specs = loadWorkflowSpecs(path.join(factoryDir, "workflows"));
      return allRunFiles()
        .flatMap(({ file, source }) => {
          try {
            return [{ run: readJson(file) as Run, source }];
          } catch {
            return [];
          }
        })
        .map(({ run, source }) => ({ run, source, report: runReport(run) }))
        .map(({ run, source, report }) => ({
          source,
          runId: run.runId,
          goal: run.goal,
          workflow: report.workflow.split("@")[0] ?? report.workflow,
          projectId: typeof run.input?.projectId === "string" ? run.input.projectId : null,
          ran: workflowsThatRan(specs, report.workflow.split("@")[0] ?? report.workflow, run.events.filter((e) => e.type === "node_started" && typeof e.node === "string").map((e) => String(e.node))),
          status: run.status,
          createdAt: run.events[0]?.at ?? null,
          costUsd: report.cost.costUsd,
          coverage: report.coverage.run,
          harness: run.config?.backend?.kind === "cli" ? (run.config.backend.cli ?? null) : (run.config?.backend?.kind ?? null),
          synthetic: report.synthetic,
          requestedModels: [...new Set(Object.values(run.config?.tiers ?? {}))],
          usedModels: [...new Set(run.ledger.filter((r) => r.kind === "llm" && r.model).map((r) => r.model ?? ""))],
        }))
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    },

    run(runId) {
      if (!RUN_ID.test(runId)) return null;
      const file = allRunFiles().find((f) => path.basename(f.file, ".json") === runId)?.file;
      if (!file || !fs.existsSync(file)) return null;
      const run = readJson(file) as Run;
      const { runId: id, goal, status, config, answers, ledger, events, pendingQuestion, pendingWorkItems } = run;
      return { run: { runId: id, goal, status, config, answers, ledger, events, pendingQuestion, pendingWorkItems }, report: viewerReport(run, loadWorkflowSpecs(path.join(factoryDir, "workflows"))), questions: readQuestions(path.dirname(path.dirname(file)), id) };
    },

    stale() {
      return scan(factoryDir);
    },

    pending() {
      return answerable(factory).map((run) => ({
        runId: run.runId,
        goal: run.goal,
        workflow: run.workflow ?? "",
        questionId: run.pendingQuestion?.id ?? "",
        text: run.pendingQuestion?.text ?? "",
        allowed: run.pendingQuestion?.allowed ?? [],
        multiple: run.pendingQuestion?.multiple === true,
        items: run.pendingQuestion?.items ?? [],
        default: run.pendingQuestion?.default ?? null,
      }));
    },

    answer(runId, questionId, answer) {
      const run = answerable(factory).find((r) => r.runId === runId);
      if (!factory || !run) throw new Error("this run does not wait for an answer from the viewer; answer it in the session that owns it");
      factory.answer(runId, questionId, answer);
      return this.pending();
    },

    async update() {
      const result = await updateMarketplace(hostExec, marketplaceDir());
      return { ...result, ...scan(factoryDir) };
    },

    projects() {
      const { statusWorkflow, mergeWorkflow } = projectsOf(readConfig());
      const registry = readRegistry();
      const runs = projectRuns();
      return {
        roots: registry.roots,
        statusWorkflow,
        statusWorkflowInstalled: loadedWorkflows().has(statusWorkflow),
        mergeWorkflow,
        mergeWorkflowInstalled: loadedWorkflows().has(mergeWorkflow),
        canAnalyze: Boolean(factory),
        projects: registry.projects.map((p) => {
          const own = runs.filter((r) => r.run.input?.projectId === p.id);
          const latest = latestStatus(own, statusWorkflow);
          const data = latest ? (readStatusFile(latest.run) as { summary?: string; counts?: Record<string, number> } | null) : null;
          return { ...p, exists: fs.existsSync(p.path), runs: own.length, analyzing: activeStatus(own, statusWorkflow)?.runId ?? null, status: latest ? { runId: latest.run.runId, createdAt: latest.createdAt, summary: data?.summary ?? null, counts: data?.counts ?? null } : null };
        }),
      };
    },

    projectStatus(id) {
      const latest = latestStatus(projectRuns().filter((r) => r.run.input?.projectId === id), projectsOf(readConfig()).statusWorkflow);
      if (!latest) return null;
      return { runId: latest.run.runId, status: latest.run.status, createdAt: latest.createdAt, data: readStatusFile(latest.run) };
    },

    async projectsAction(request) {
      if (request.action === "analyze") return analyze(request.id ?? "");
      if (request.action === "merge") return merge(request.id ?? "");
      return projectsAction({ ...request, action: request.action });
    },

    sync() {
      return startSyncRun();
    },

    syncStatus() {
      return syncStatus();
    },

    checkWorkflow(name) {
      const dir = process.env.FACTORY_WORKFLOWS_DIR ?? path.join(factoryDir, "workflows");
      const check = checkWorkflowFromYaml(dir, name);
      let counts: { nodes: number; edges: number } = { nodes: 0, edges: 0 };
      try {
        const spec = loadWorkflowSpecs(dir).find((candidate) => candidate.name === name);
        if (spec) counts = { nodes: spec.nodes.length, edges: spec.edges.length };
      } catch {
        // A sibling being edited keeps the size at 0; the check still reports what it found.
      }
      return { name, ok: check.ok, errors: check.errors, ...counts };
    },

    async runWorkflow(request) {
      if (!factory) throw new Error("this viewer cannot start runs; open the viewer of the factory server");
      if (!loadedWorkflows().has(request.workflow)) throw new Error(`workflow ${request.workflow} is not installed`);
      const started = await startViewerRun(request.workflow, request.goal, projectScopedInput(request.projectId, request.input), () => null);
      return { ...started, workflow: request.workflow, goal: request.goal };
    },

    models() {
      return modelsView();
    },

    async saveModels(body) {
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("the request body must be a JSON object");
      const tiers = (body as { tiers?: unknown }).tiers;
      const pinned = parseTierModelsEnv(process.env.FACTORY_TIER_MODELS);
      const blocked = tiers && typeof tiers === "object" && !Array.isArray(tiers) ? TIERS.filter((tier) => tier in tiers && pinned[tier] !== undefined) : [];
      if (blocked.length > 0) {
        throw new Error(`FACTORY_TIER_MODELS sets ${blocked.join(", ")} on this machine, so the page cannot change ${blocked.length === 1 ? "it" : "them"}. Change the variable in ~/.skill-factory/.env or the environment instead.`);
      }
      saveTierModels(tiers);
      return modelsView();
    },
  };

  /** The CLI a viewer-started run uses; without a configured status backend it is `opencode`, like the proposal. */
  function statusCli(): "opencode" | "claude" {
    return loadFactoryConfig().projects.statusBackend?.cli ?? "opencode";
  }

  async function modelsView(): Promise<TierModelsView> {
    const cli = statusCli();
    const tiers = tierModels(DEFAULT_TIER_MODELS);
    const cliModels = Object.fromEntries(TIERS.map((tier) => [tier, cliModelId(cli, tiers[tier])])) as Record<Tier, string>;
    const available = await listModels(cli);
    const missing = available ? TIERS.filter((tier) => !available.includes(cliModels[tier])) : [];
    const saved = readTierModels();
    const pinnedEnv = parseTierModelsEnv(process.env.FACTORY_TIER_MODELS);
    const envPinned = TIERS.filter((tier) => pinnedEnv[tier] !== undefined);
    return { cli, tiers, saved, configured: Object.keys(saved).length > 0, available, missing, cliModels, envPinned };
  }

  /**
   * The tiers a run of this workflow uses: the role tier the config resolves for every role the workflow declares
   * (factory.yaml wins over the workflow, as in engine.start), plus the supervisor role when the post-run agent runs.
   */
  function usedTiers(workflow: string): Tier[] {
    const config = loadFactoryConfig();
    const tiers = new Set<Tier>();
    for (const [role, declared] of Object.entries(loadedWorkflows().get(workflow)?.roles ?? {})) {
      tiers.add((config.roles[role] as Tier | undefined) ?? (declared as Tier));
    }
    if (config.supervisor) tiers.add((config.roles.supervisor as Tier | undefined) ?? "low");
    return [...tiers];
  }

  /** Refuses a run whose first model call would fail, with the reason and where to change the models. */
  async function assertModels(workflow: string): Promise<void> {
    const cli = statusCli();
    const available = await listModels(cli);
    if (!available) return;
    if (available.length === 0) {
      throw new Error(`The ${cli} CLI lists no models here, so the run would stop at its first model call. Sign in or add a provider, then check again.`);
    }
    const tiers = tierModels(DEFAULT_TIER_MODELS);
    const missing = usedTiers(workflow).filter((tier) => !available.includes(cliModelId(cli, tiers[tier])));
    if (missing.length === 0) return;
    const detail = missing.map((tier) => `${tier} uses ${cliModelId(cli, tiers[tier])}`).join(", ");
    throw new Error(`The ${cli} CLI does not list ${missing.length === 1 ? "the model of a tier this run uses" : "the models of tiers this run uses"}: ${detail}. The run would stop at its first model call. Set the tier models in the Models section of the Projects page.`);
  }

  async function analyze(id: string): Promise<StartedRun> {
    const scoped = projectScopedInput(id, {});
    return startProjectRun(id, projectsOf(readConfig()).statusWorkflow, `Status of project ${id}`, { marketplace: scoped.marketplace ?? marketplaceDir() });
  }

  async function merge(id: string): Promise<StartedRun> {
    const scoped = projectScopedInput(id, {});
    return startProjectRun(id, projectsOf(readConfig()).mergeWorkflow, `Merge marketplace updates into project ${id}`, { marketplace: scoped.marketplace ?? marketplaceDir() });
  }

  async function startProjectRun(id: string, workflow: string, goal: string, extra: RunInput): Promise<StartedRun> {
    if (!factory) throw new Error("this viewer cannot start runs; open the viewer of the factory server");
    if (!loadedWorkflows().has(workflow)) throw new Error(`workflow ${workflow} is not installed`);
    const input = projectScopedInput(id, extra);
    return startViewerRun(workflow, goal, input, () => activeStatus(projectRuns().filter((r) => r.run.input?.projectId === id), workflow));
  }

  /**
   * Starts the workflow sync the stale badge names: the run `factory_start` creates for `olko-workflow-sync`, over
   * the marketplace checkout and the factory workflows folder. A sync this process already runs is reused.
   */
  async function startSyncRun(): Promise<StartedRun> {
    if (!factory) throw new Error("this viewer cannot start runs; open the viewer of the factory server");
    if (!loadedWorkflows().has(SYNC_WORKFLOW)) throw new Error(`workflow ${SYNC_WORKFLOW} is not installed`);
    const input: RunInput = { marketplace: longPath(marketplaceDir()), workflowsDir: longPath(path.join(factoryDir, "workflows")) };
    return startViewerRun(SYNC_WORKFLOW, "Sync the factory workflows with the marketplace", input, () => activeStatus(ownedRuns(factory), SYNC_WORKFLOW));
  }

  /** The sync run this process already works on, so a page opened after the start still shows the button busy. */
  function syncStatus(): { runId: string; status: string } | null {
    if (!factory) return null;
    const active = activeStatus(ownedRuns(factory), SYNC_WORKFLOW);
    return active ? { runId: active.runId, status: active.status } : null;
  }

  /**
   * Starts a workflow on the configured status backend, or returns the run of that workflow already in progress.
   * The reuse check runs again after the model probe and once per workflow at a time, so a double click never
   * starts two runs.
   */
  async function startViewerRun(workflow: string, goal: string, input: RunInput, running: () => Run | null): Promise<StartedRun> {
    if (!factory) throw new Error("this viewer cannot start runs; open the viewer of the factory server");
    const active = running();
    if (active) return { runId: active.runId, status: active.status, reused: true };
    const pending = starting.get(workflow);
    if (pending) return pending;
    const start = (async (): Promise<StartedRun> => {
      const { statusBackend } = loadFactoryConfig().projects;
      if (!statusBackend && factory.backendKind === "delegate") throw new Error(`workflow ${workflow} needs a CLI backend: set projects.statusBackend in the factory config`);
      await assertModels(workflow);
      const appeared = running();
      if (appeared) return { runId: appeared.runId, status: appeared.status, reused: true };
      const { run } = factory.start(goal, undefined, { workflow, input });
      try {
        const started = factory.confirm(run.runId, statusBackend ? { backend: statusBackend } : {});
        return { runId: started.runId, status: started.status, reused: false };
      } catch (error) {
        factory.cancel(run.runId);
        throw error;
      }
    })();
    starting.set(workflow, start);
    try {
      return await start;
    } finally {
      starting.delete(workflow);
    }
  }

  /**
   * The runs this process runs, so it can report and answer them: the live ones it holds, and the files a run it
   * started left behind even before its owner was written to disk.
   */
  function ownedRuns(owner: Factory): { run: Run }[] {
    const live = [...owner.runs.values()].map((run) => ({ run }));
    const ids = new Set(live.map(({ run }) => run.runId));
    return [...live, ...storedRuns().filter(({ run }) => !ids.has(run.runId) && run.ownerPid === process.pid)];
  }

  function projectRuns(): { run: Run; createdAt: string | null }[] {
    return storedRuns()
      .filter(({ run }) => run.input?.projectId)
      .map(({ run }) => ({ run, createdAt: run.events[0]?.at ?? null }));
  }

  /** Every run file the viewer can read, from the given data dir and the registered data sources. */
  function storedRuns(): { run: Run }[] {
    return allRunFiles().flatMap(({ file }) => {
      try {
        return [{ run: readJson(file) as Run }];
      } catch {
        return [];
      }
    });
  }
}

function activeStatus(runs: { run: Run }[], workflow: string): Run | null {
  return runs.find((r) => r.run.workflow === workflow && IN_PROGRESS.has(r.run.status))?.run ?? null;
}

function latestStatus(runs: { run: Run; createdAt: string | null }[], workflow: string): { run: Run; createdAt: string | null } | null {
  return runs.filter((r) => r.run.workflow === workflow && r.run.status === "done").sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0] ?? null;
}

function readStatusFile(run: Run): unknown {
  const file = statusFileOf(run.state);
  if (!file) return null;
  try {
    return readJson(file);
  } catch {
    return null;
  }
}

function scan(factoryDir: string): MarketplaceScan {
  const marketplace = marketplaceDir();
  let head = "";
  try {
    head = execFileSync("git", ["-C", marketplace, "rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch {
    head = "";
  }
  const specs = loadWorkflowSpecs(path.join(factoryDir, "workflows"));
  return scanMarketplace({ specs, lock: readLock(), marketplace, head, exists: (name) => describeAgent(name) !== null });
}

/**
 * A state-changing request must come from the viewer page itself: the custom header forces a CORS preflight, and
 * the Origin, which browsers send on every cross-origin POST, must be one of the viewer's own hosts with its port.
 */
function isViewerAction(req: ApiRequest, action: string, allowedHosts: ReadonlySet<string>): boolean {
  if (req.headers?.["x-factory-action"] !== action) {
    return false;
  }
  const origin = String(req.headers?.origin ?? "");
  if (!origin) {
    return true;
  }
  try {
    const parsed = new URL(origin);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && allowedHosts.has(parsed.host.toLowerCase());
  } catch {
    return false;
  }
}

/** The viewer API; `allowedHosts` are the viewer's own `host:port` values, the only origins its actions accept. */
export function apiMiddleware(api: DataApi, allowedHosts: ReadonlySet<string>) {
  return async (req: ApiRequest, res: JsonResponse, next: () => unknown): Promise<unknown> => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const send = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (req.method === "POST" && url.pathname === "/api/update") {
      if (!isViewerAction(req, "update", allowedHosts)) return send(403, { error: "update needs the viewer's own request" });
      try {
        return send(200, await api.update());
      } catch (error) {
        return send(409, { error: errorMessage(error) });
      }
    }
    if (req.method === "POST" && url.pathname === "/api/sync") {
      if (!isViewerAction(req, "sync", allowedHosts)) return send(403, { error: "sync needs the viewer's own request" });
      try {
        return send(200, await api.sync());
      } catch (error) {
        return send(409, { error: errorMessage(error) });
      }
    }
    if (req.method === "POST" && url.pathname === "/api/projects") {
      if (!isViewerAction(req, "projects", allowedHosts)) return send(403, { error: "projects needs the viewer's own request" });
      try {
        return send(200, await api.projectsAction(parseProjectsAction(await readBody(req))));
      } catch (error) {
        return send(400, { error: errorMessage(error) });
      }
    }
    if (req.method === "POST" && url.pathname === "/api/models") {
      if (!isViewerAction(req, "models", allowedHosts)) return send(403, { error: "models needs the viewer's own request" });
      try {
        return send(200, await api.saveModels(await readBody(req)));
      } catch (error) {
        return send(400, { error: errorMessage(error) });
      }
    }
    if (req.method === "POST" && url.pathname === "/api/workflows/run") {
      if (!isViewerAction(req, "run-workflow", allowedHosts)) return send(403, { error: "starting a run needs the viewer's own request" });
      let request: ViewerRunRequest;
      try {
        request = parseWorkflowRun(await readBody(req));
      } catch (error) {
        return send(400, { error: errorMessage(error) });
      }
      try {
        return send(200, await api.runWorkflow(request));
      } catch (error) {
        return send(409, { error: errorMessage(error) });
      }
    }
    const answerMatch = url.pathname.match(/^\/api\/runs\/([^/]+)\/answer$/);
    if (req.method === "POST" && answerMatch?.[1] !== undefined) {
      if (!isViewerAction(req, "answer", allowedHosts)) return send(403, { error: "an answer needs the viewer's own request" });
      try {
        return send(200, api.answer(answerMatch[1], url.searchParams.get("question") ?? "", url.searchParams.get("answer") ?? ""));
      } catch (error) {
        return send(409, { error: errorMessage(error) });
      }
    }
    if (req.method !== "GET") return next();
    try {
      if (url.pathname === "/api/sync") return send(200, { sync: api.syncStatus() });
      if (url.pathname === "/api/stale") return send(200, api.stale());
      if (url.pathname === "/api/pending") return send(200, api.pending());
      if (url.pathname === "/api/workflows") return send(200, api.workflows());
      const checkMatch = url.pathname.match(/^\/api\/workflows\/([a-z][a-z0-9-]*)\/check$/);
      if (checkMatch?.[1] !== undefined) return send(200, api.checkWorkflow(checkMatch[1]));
      if (url.pathname === "/api/agents") return send(200, api.agents());
      if (url.pathname === "/api/config") return send(200, api.config());
      if (url.pathname === "/api/projects") return send(200, api.projects());
      if (url.pathname === "/api/models") {
        if (!isViewerAction(req, "models", allowedHosts)) return send(403, { error: "models needs the viewer's own request" });
        return send(200, await api.models());
      }
      const projectMatch = url.pathname.match(/^\/api\/projects\/([a-z0-9][a-z0-9-]*)\/status$/);
      if (projectMatch?.[1] !== undefined) {
        const status = api.projectStatus(projectMatch[1]);
        return status ? send(200, status) : send(404, { error: "no finished status run for this project" });
      }
      if (url.pathname === "/api/runs") {
        await api.ensureDemo();
        return send(200, api.runs());
      }
      const match = url.pathname.match(/^\/api\/runs\/([^/]+)$/);
      if (match?.[1] !== undefined) {
        const detail = api.run(match[1]);
        return detail ? send(200, detail) : send(404, { error: "run not found" });
      }
      return next();
    } catch (error) {
      console.error(`viewer API ${url.pathname} failed: ${errorMessage(error)}`);
      return send(500, { error: errorMessage(error) });
    }
  };
}
