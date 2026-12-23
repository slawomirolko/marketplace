import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import {
  ANALYSIS_IMAGE,
  appendStage,
  dockerImageComponent,
  environmentFingerprint,
  finishRun,
  history,
  recordRun,
  updateStage,
} from "./analysis-history.ts";
import type { StageEvidence, StageRow } from "./analysis-history.ts";
import { mirrorProject, openCodeBinary } from "./capture.ts";
import type { OpenCodeBinary } from "./capture.ts";
import { measurementStepsFor } from "./measurement-steps.ts";
import { auditOpenCode, charToTokens } from "./opencode-audit.ts";
import { defaultApprovalsFile, readApprovalSteps } from "./opencode-ledger.ts";
import { runSandboxWorkflow } from "./sandbox-runner.ts";
import type { SandboxScenario } from "./sandbox-runner.ts";
import { expandWorkflowDir } from "./workflow-yaml.ts";
import { workflowsDir } from "./workflows.ts";
import { writeFileAtomic } from "./paths.ts";
import { errorMessage } from "./errors.ts";
import type { WorkflowSpec } from "./types.ts";

const STAGE_TIMEOUT_MS = 600_000;
const MEMORY_PACKAGE = "opencode-agent-memory";
const MEMORY_PIN = "0.3.1";
const CONSENT_KEEP = 20;

/** One stage of a run: its name, the disposable mirror it seeds from, its scenario and where its log lives. */
export interface StageSpec {
  name: string;
  logFile: string;
  mirrorDir: string;
  stateDir: string;
  stage: string;
  runId: string;
  projectId: string;
  scenario: SandboxScenario;
}

/** What one stage measured: the summed requests of the real workflow run, its evidence and the raw request size. */
export interface StageMeasurement {
  systemChars: number;
  toolCount: number;
  requestBytes: number;
  tokens?: number;
  requests?: number;
  workflowStatus?: string;
  checksPassed?: boolean;
  evidence?: StageEvidence;
}

type RecoverWithIds = (projectId: string, liveRunIds: string[]) => string[] | Promise<string[]>;
type RecoverWithInput = (input: { projectId: string; live: readonly string[] }) => readonly string[] | Promise<readonly string[]>;

/**
 * What `startAnalysis` needs from Docker and OpenCode. Every capability is optional, so a test injects only the parts
 * it answers, while the default runner of this module runs each stage's workflow in a disposable Docker sandbox.
 */
export interface AnalysisRunner {
  available?: () => boolean | Promise<boolean>;
  imageComponent?: () => string | Promise<string>;
  pull?: () => void | Promise<void>;
  ensureImage?: () => string | Promise<string>;
  fingerprint?: (projectDir: string, image?: string) => string | Promise<string>;
  runStage: (spec: StageSpec) => StageMeasurement | Promise<StageMeasurement>;
  /** When true, every runnable stage of one run gets its own disposable sandbox at the same time. */
  parallelStages?: boolean;
  remove?: (name: string) => void | Promise<void>;
  stopRun?: (input: { projectId: string; runId: string; stages: readonly string[] }) => void | Promise<void>;
  recover?: RecoverWithIds | RecoverWithInput;
}

export interface StartAnalysisInput {
  projectDir: string;
  workflow: string;
  tool: "opencode" | "codex";
  consent: string;
  projectId?: string;
}

/** The audit fields `applyStep` reads: the granted skill of every workflow agent. */
export interface StepAudit {
  blocks: readonly { id: string; layer?: string; agents?: readonly string[] }[];
}

interface LiveRun {
  runId: string;
  projectId: string;
  projectDir: string;
  workflow: string;
  tool: string;
  agent: string;
  binary: OpenCodeBinary;
  runner: AnalysisRunner;
  fingerprint: string;
  stage: string | null;
  activeStages: Set<string>;
  cancelled: boolean;
}

const liveRuns = new Map<string, LiveRun>();

const containerName = (projectId: string, runId: string, stage: string): string => `factory-analysis-${projectId}-${runId}-${stage}`;

/** The MCP servers a mirror declares, in both `mcp.<name>` and `mcp.servers.<name>` shapes. */
function mcpEntries(mirrorDir: string): [string, unknown][] {
  const file = path.join(mirrorDir, "opencode.json");
  if (!fs.existsSync(file)) return [];
  let config: Record<string, unknown>;
  try {
    config = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return [];
  }
  const mcp = config.mcp;
  if (!mcp || typeof mcp !== "object" || Array.isArray(mcp)) return [];
  const entries = new Map<string, unknown>(Object.entries(mcp as Record<string, unknown>));
  const servers = entries.get("servers");
  entries.delete("servers");
  if (servers && typeof servers === "object" && !Array.isArray(servers)) {
    for (const entry of Object.entries(servers as Record<string, unknown>)) entries.set(entry[0], entry[1]);
  }
  return [...entries.entries()];
}

function memoryEntry(entry: unknown): unknown {
  const name = typeof entry === "string" ? entry : (entry as { package?: unknown } | null)?.package;
  if (typeof name !== "string" || !name.startsWith(MEMORY_PACKAGE)) return entry;
  return `${MEMORY_PACKAGE}@${MEMORY_PIN}`;
}

function pinMemoryPlugin(mirrorDir: string): { note: string } {
  const file = path.join(mirrorDir, "opencode.json");
  if (!fs.existsSync(file)) return { note: "the mirror has no opencode.json, so no memory plugin is pinned." };
  const config = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  const plugins = config.plugins;
  if (Array.isArray(plugins)) config.plugins = plugins.map(memoryEntry);
  const plugin = config.plugin;
  if (Array.isArray(plugin)) config.plugin = plugin.map(memoryEntry);
  else if (typeof plugin === "string") config.plugin = memoryEntry(plugin);
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  return { note: `pinned ${MEMORY_PACKAGE} to ${MEMORY_PIN} in the mirror opencode.json.` };
}

function removeMcp(mirrorDir: string): { note: string } {
  const file = path.join(mirrorDir, "opencode.json");
  if (!fs.existsSync(file)) return { note: "the mirror has no opencode.json, so no MCP server is declared." };
  const config = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  delete config.mcp;
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  return { note: "removed mcp from the mirror opencode.json; its plugins and stub provider stay." };
}

function skillCatalogue(audit: StepAudit): Map<string, string[]> {
  const granted = new Map<string, string[]>();
  for (const block of audit.blocks) {
    if (block.layer !== "skill-catalogue") continue;
    const skill = block.id.replace(/^skill:/, "");
    for (const agent of block.agents ?? []) granted.set(agent, [...(granted.get(agent) ?? []), skill]);
  }
  return granted;
}

function workflowAgents(audit: StepAudit): string[] {
  const agents = new Set<string>();
  for (const block of audit.blocks) {
    if (block.layer === "memory") continue;
    for (const agent of block.agents ?? []) agents.add(agent);
  }
  return [...agents].sort();
}

function splitHeader(text: string): { fields: Record<string, unknown>; body: string } | null {
  const normalized = text.replace(/\r\n/g, "\n");
  const header = normalized.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!header) return null;
  try {
    const parsed = parseYaml(header[1] ?? "") as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return { fields: parsed as Record<string, unknown>, body: normalized.slice(header[0].length) };
  } catch {
    return null;
  }
}

function writeHeader(file: string, fields: Record<string, unknown>, body: string): void {
  fs.writeFileSync(file, `---\n${stringifyYaml(fields)}---\n${body}`);
}

function rewriteAgentPermissions(
  mirrorDir: string,
  audit: StepAudit,
  rewrite: (permission: Record<string, unknown>, body: string) => boolean,
): { changed: string[]; note: string } {
  const dir = path.join(mirrorDir, ".opencode", "agents");
  if (!fs.existsSync(dir)) return { changed: [], note: "the mirror has no agent folder, so no agent permission is rewritten." };
  const changed: string[] = [];
  for (const agent of workflowAgents(audit)) {
    const file = path.join(dir, `${agent}.md`);
    if (!fs.existsSync(file)) continue;
    const parsed = splitHeader(fs.readFileSync(file, "utf8"));
    if (!parsed) continue;
    const permission = parsed.fields.permission && typeof parsed.fields.permission === "object" && !Array.isArray(parsed.fields.permission)
      ? { ...(parsed.fields.permission as Record<string, unknown>) }
      : {};
    if (!rewrite(permission, parsed.body)) continue;
    parsed.fields.permission = permission;
    writeHeader(file, parsed.fields, parsed.body);
    changed.push(`${agent}.md`);
  }
  return { changed, note: "" };
}

function rewriteAgentSkills(file: string, skills: readonly string[]): void {
  const parsed = splitHeader(fs.readFileSync(file, "utf8"));
  if (!parsed) return;
  const permission = parsed.fields.permission && typeof parsed.fields.permission === "object" && !Array.isArray(parsed.fields.permission)
    ? { ...(parsed.fields.permission as Record<string, unknown>) }
    : {};
  permission.skill = Object.fromEntries([["*", "deny"], ...skills.map((skill) => [skill, "allow"])]);
  parsed.fields.permission = permission;
  writeHeader(file, parsed.fields, parsed.body);
}

function compactDescription(description: string): string {
  const normalized = description.replace(/\s+/g, " ").trim();
  const first = normalized.match(/^(.+?[.!?])(?:\s|$)/)?.[1]?.trim() ?? normalized;
  return first.length > 0 && first.length < normalized.length ? first : normalized;
}

function compactSkillDescriptions(mirrorDir: string, audit: StepAudit): { changed: string[]; note: string } {
  const changed: string[] = [];
  for (const block of audit.blocks) {
    if (block.layer !== "skill-catalogue") continue;
    const name = block.id.replace(/^skill:/, "");
    const file = path.join(mirrorDir, ".agents", "skills", name, "SKILL.md");
    if (!fs.existsSync(file)) continue;
    const parsed = splitHeader(fs.readFileSync(file, "utf8"));
    if (!parsed || typeof parsed.fields.description !== "string") continue;
    const compact = compactDescription(parsed.fields.description);
    if (compact === parsed.fields.description || compact.length >= parsed.fields.description.length) continue;
    parsed.fields.description = compact;
    writeHeader(file, parsed.fields, parsed.body);
    changed.push(name);
  }
  return { changed, note: "" };
}

function denySkillCatalogue(mirrorDir: string, audit: StepAudit): { note: string } {
  const dir = path.join(mirrorDir, ".opencode", "agents");
  if (!fs.existsSync(dir)) return { note: "the mirror has no agent folder, so no skill permission is rewritten." };
  const granted = skillCatalogue(audit);
  const rewritten = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => {
      rewriteAgentSkills(path.join(dir, name), granted.get(path.basename(name, ".md")) ?? []);
      return name;
    });
  const compacted = compactSkillDescriptions(mirrorDir, audit);
  const compactNote = compacted.changed.length > 0 ? ` Shortened the granted skill descriptions of ${compacted.changed.join(", ")}.` : "";
  return { note: `rewrote permission.skill in ${rewritten.join(", ")} with "*": deny and the granted skills.${compactNote}` };
}

function usesBuiltinTools(body: string): boolean {
  return /\b(?:session_rename|session_move|worktree_create|worktree_list|worktree_remove|list_mcp_resources|read_mcp_resource|opencode_models)\b/.test(body) || body.includes("tools.opencode.");
}

function scopeBuiltinTools(mirrorDir: string, audit: StepAudit): { note: string } {
  const result = rewriteAgentPermissions(mirrorDir, audit, (permission, body) => {
    if (usesBuiltinTools(body)) return false;
    if (permission["opencode_*"] === "deny") return false;
    permission["opencode_*"] = "deny";
    return true;
  });
  if (result.changed.length === 0) return { note: "no workflow agent permission was rewritten for the built-in OpenCode tools." };
  return { note: `denied the unused opencode_* built-in tools in ${result.changed.join(", ")}.` };
}

function scopeMcpTools(mirrorDir: string, audit: StepAudit): { note: string } {
  const servers = mcpEntries(mirrorDir).map(([name]) => name);
  if (servers.length === 0) return { note: "the mirror declares no MCP server, so no MCP tool permission is rewritten." };
  const touched = new Set<string>();
  const result = rewriteAgentPermissions(mirrorDir, audit, (permission, body) => {
    let changed = false;
    for (const server of servers) {
      if (body.includes(`${server}_`) || body.includes(`tools.${server}.`)) continue;
      const key = `${server}_*`;
      if (permission[key] === "deny") continue;
      permission[key] = "deny";
      touched.add(key);
      changed = true;
    }
    return changed;
  });
  if (result.changed.length === 0) return { note: "no workflow agent permission was rewritten for the MCP tools." };
  return { note: `denied the unreferenced MCP tools (${[...touched].sort().join(", ")}) in ${result.changed.join(", ")}.` };
}

function scopeMemory(mirrorDir: string, audit: StepAudit): { note: string } {
  const pinned = pinMemoryPlugin(mirrorDir);
  const agents = new Set(workflowAgents(audit));
  const memoryDir = path.join(mirrorDir, ".opencode", "memory");
  const removed: string[] = [];
  if (fs.existsSync(memoryDir)) {
    for (const name of fs.readdirSync(memoryDir).filter((entry) => entry.endsWith(".md")).sort()) {
      const file = path.join(memoryDir, name);
      const parsed = splitHeader(fs.readFileSync(file, "utf8"));
      const label = typeof parsed?.fields.label === "string" && parsed.fields.label.trim() ? parsed.fields.label.trim() : path.basename(name, ".md");
      if (label === "project" || agents.has(label)) continue;
      fs.rmSync(file);
      removed.push(name);
    }
  }
  return {
    note: `${pinned.note} Removed ${removed.length} memory blocks outside the workflow (${removed.join(", ") || "none"}).`,
  };
}

/** The one change of a measured step, applied to a stage mirror only. */
export function applyStep(stepId: string, mirrorDir: string, audit: StepAudit): { note: string } {
  switch (stepId) {
    case "m1-scope":
      return scopeBuiltinTools(mirrorDir, audit);
    case "m2-skills":
      return denySkillCatalogue(mirrorDir, audit);
    case "m3-mcp":
      return removeMcp(mirrorDir);
    case "m4-memory":
      return scopeMemory(mirrorDir, audit);
    case "m5-optimizer":
      return scopeMcpTools(mirrorDir, audit);
    default:
      return { note: `${stepId} has no mirror change.` };
  }
}


/** The steps the baseline is compared against: `baseline` first, then one stage per catalogued step of the workflow. */
function stagePlan(workflow: string): { stage: string; kind: "baseline" | "prefix" }[] {
  const steps = measurementStepsFor(workflow).filter((step) => step.tool === "opencode");
  return [{ stage: "baseline", kind: "baseline" }, ...steps.map((step) => ({ stage: step.id, kind: "prefix" as const }))];
}

function firstStaticAgent(spec: WorkflowSpec): string | undefined {
  for (const node of spec.nodes) {
    if (node.kind !== "llm") continue;
    if (typeof node.agent === "string") return node.agent;
    const named = node.agents?.find((entry) => typeof entry.agent === "string")?.agent;
    if (typeof named === "string") return named;
  }
  return undefined;
}

/** The label recorded with the run: the workflow's first static agent when it names one, else the workflow itself. */
function workflowAgent(workflow: string): string {
  const spec = expandWorkflowDir(workflowsDir()).get(workflow);
  if (!spec) throw new Error(`workflow ${workflow} is not installed in ${workflowsDir()}`);
  return firstStaticAgent(spec) ?? workflow;
}

export function consentFile(projectDir: string): string {
  return path.join(path.resolve(projectDir), ".factory", "analysis-consent.json");
}

/** The fingerprints the operator consented to, newest last. */
export function readConsent(projectDir: string): string[] {
  const file = consentFile(projectDir);
  if (!fs.existsSync(file)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    const list = Array.isArray(parsed) ? parsed : (parsed as { fingerprints?: unknown } | null)?.fingerprints;
    return Array.isArray(list) ? list.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

/** Records the resolved fingerprint as consented; the consent file is only written here. */
export function recordConsent(projectDir: string, fingerprint: string): string[] {
  const fingerprints = [...new Set([...readConsent(projectDir), fingerprint])].slice(-CONSENT_KEEP);
  writeFileAtomic(consentFile(projectDir), `${JSON.stringify({ fingerprints }, null, 2)}\n`);
  return fingerprints;
}

function approvedSteps(projectDir: string, workflow: string): Set<string> {
  const approvals = defaultApprovalsFile(projectDir);
  if (!fs.existsSync(approvals)) return new Set();
  return new Set(readApprovalSteps({ approvals, workflow }));
}

async function imageComponentOf(runner: AnalysisRunner): Promise<string> {
  if (runner.available && !(await runner.available())) throw new Error("Docker is not available, so no analysis can run: install Docker or start its daemon.");
  if (!runner.imageComponent) return "image: absent";
  const image = await runner.imageComponent();
  if (image === "docker: absent") throw new Error("Docker is not available, so no analysis can run: install Docker or start its daemon.");
  return image;
}

async function currentFingerprintOf(runner: AnalysisRunner, projectDir: string, image: string): Promise<string> {
  return runner.fingerprint ? runner.fingerprint(projectDir) : environmentFingerprint(projectDir, () => image);
}

async function resolvedFingerprintOf(runner: AnalysisRunner, projectDir: string, image: string): Promise<string> {
  return runner.fingerprint ? runner.fingerprint(projectDir, image) : environmentFingerprint(projectDir, () => image);
}

async function ensureImageOf(runner: AnalysisRunner, image: string): Promise<string> {
  if (runner.ensureImage) {
    const ensured = await runner.ensureImage();
    return typeof ensured === "string" && ensured.length > 0 ? ensured : image;
  }
  if (image !== "image: absent") return image;
  await runner.pull?.();
  const pulled = runner.imageComponent ? await runner.imageComponent() : image;
  if (pulled === "image: absent" || pulled === "docker: absent") throw new Error(`the pinned image ${ANALYSIS_IMAGE} is neither present nor pullable, so no analysis can run.`);
  return pulled;
}

const FIXTURE_GOAL = "In this disposable Hello World sandbox fixture, create hello.txt containing exactly Hello World, verify it, then commit the change and open a pull request.";

/** The fixture files every stage of one run shares, with one random nonce so the fixture is disposable and unique. */
function fixtureFiles(token: string): Record<string, string> {
  return {
    "README.md": `# Disposable Hello World fixture ${token}\n\nThis folder is a fresh copy for one measured workflow run.\n`,
    "package.json": `${JSON.stringify({ name: `sandbox-fixture-${token}`, private: true, scripts: { test: "node -e \"const fs=require('node:fs');if(fs.readFileSync('hello.txt','utf8')!=='Hello World\\n')process.exit(1)\"" } }, null, 2)}\n`,
  };
}

function agentCanWrite(mirrorDir: string, agent: string): boolean {
  const file = path.join(mirrorDir, ".opencode", "agents", `${agent}.md`);
  if (!fs.existsSync(file)) return true;
  const parsed = splitHeader(fs.readFileSync(file, "utf8"));
  if (!parsed) return true;
  const permission = parsed.fields.permission;
  if (!permission || typeof permission !== "object" || Array.isArray(permission)) return true;
  const record = permission as Record<string, unknown>;
  if (record.edit === undefined && record.write === undefined && record.bash === undefined) return true;
  const allowed = (value: unknown): boolean => {
    if (value === undefined) return false;
    if (typeof value === "string") return value !== "deny";
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return false;
    const broad = (value as Record<string, unknown>)["*"];
    if (broad !== undefined) return broad !== "deny";
    return entries.some(([, entry]) => entry === "allow");
  };
  return allowed(record.edit) || allowed(record.write) || allowed(record.bash);
}

function sandboxChecks(workflow: string, mirrorDir: string): SandboxScenario["checks"] {
  const spec = expandWorkflowDir(workflowsDir()).get(workflow);
  const nodes = spec?.nodes ?? [];
  const agents = [...new Set(nodes.flatMap((node) => [...(node.agent ? [node.agent] : []), ...(node.agents ?? []).map((entry) => entry.agent).filter((name): name is string => typeof name === "string")]))];
  const writes = agents.length === 0 || agents.some((agent) => agentCanWrite(mirrorDir, agent));
  if (!writes) return [];
  const text = nodes.map((node) => `${node.description ?? ""}\n${node.prompt ?? ""}`).join("\n");
  const delivers = /\bgh\s+pr\s+create\b|\bgit\s+(?:commit|push)\b|\bconventional commit\b/i.test(text);
  if (delivers) {
    return [
      { kind: "file", path: "hello.txt", equals: "Hello World\n" },
      { kind: "gitCommit", messageContains: "Add Hello World" },
      { kind: "pullRequest", titleContains: "Add Hello World" },
    ];
  }
  return agents.length === 0 ? [{ kind: "file", path: "hello.txt", equals: "Hello World\n" }] : [];
}

function sandboxScenario(runId: string, stage: string, workflow: string, mirrorDir: string, files: Record<string, string>): SandboxScenario {
  return {
    id: `${runId}-${stage}`,
    workflow,
    goal: FIXTURE_GOAL,
    fixture: { assetsFrom: mirrorDir, files },
    answers: {},
    model: { driver: "hello-world" },
    gateway: { repository: "sandbox/project" },
    checks: sandboxChecks(workflow, mirrorDir),
    timeoutMs: STAGE_TIMEOUT_MS,
  };
}

async function stageSpec(state: LiveRun, stage: string, runDir: string, audit: StepAudit, files: Record<string, string>): Promise<{ spec: StageSpec; note: string | null }> {
  const mirrorDir = path.join(runDir, stage);
  fs.rmSync(mirrorDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(mirrorDir, "state"), { recursive: true });
  mirrorProject(state.projectDir, mirrorDir);
  const applied = stage === "baseline" ? null : applyStep(stage, mirrorDir, audit);
  const spec: StageSpec = {
    name: containerName(state.projectId, state.runId, stage),
    logFile: path.join(mirrorDir, "container.log"),
    mirrorDir,
    stateDir: path.join(mirrorDir, "state"),
    stage,
    runId: state.runId,
    projectId: state.projectId,
    scenario: sandboxScenario(state.runId, stage, state.workflow, mirrorDir, files),
  };
  return { spec, note: applied?.note ?? null };
}

function stageAudit(projectDir: string, workflow: string): StepAudit {
  return auditOpenCode({ projectDir, workflow, workflowsDir: workflowsDir() });
}

function finishFailure(state: LiveRun, error: string): void {
  finishRun(state.projectDir, state.runId, { status: "failed", finishedAt: new Date().toISOString(), error });
}

function removeRunDir(state: LiveRun): void {
  if (process.env.FACTORY_ANALYSIS_KEEP === "1") return;
  fs.rmSync(path.join(state.projectDir, ".factory", "analysis", state.runId), { recursive: true, force: true });
}

/** Runs one stage's real workflow in a disposable sandbox and turns its captured agent requests into one measurement. */
async function runSandboxStage(spec: StageSpec): Promise<StageMeasurement> {
  const stateRoot = path.join(path.dirname(spec.mirrorDir), `.sandbox-${spec.stage}`);
  const result = await runSandboxWorkflow({
    stateRoot,
    scenario: spec.scenario,
    logFile: spec.logFile,
    containerName: spec.name,
    timeoutMs: STAGE_TIMEOUT_MS,
    keepWorkspace: process.env.FACTORY_ANALYSIS_KEEP === "1",
  });
  if (!result.ok) {
    throw new Error(`${spec.stage} sandbox workflow did not finish: ${result.error ?? `status ${result.workflowStatus ?? "unknown"}`} (log ${spec.logFile})`);
  }
  const failedChecks = result.checks.filter((check) => !check.ok);
  if (failedChecks.length > 0) {
    const detail = failedChecks.map((check) => check.detail).join("; ");
    throw new Error(`${spec.stage} sandbox workflow task checks failed: ${detail} (log ${spec.logFile})`);
  }
  const metrics = result.gateway.agentModel;
  if (metrics.requests === 0) {
    throw new Error(`the ${spec.stage} sandbox workflow captured no agent request (log ${spec.logFile})`);
  }
  const evidence: StageEvidence = {
    workflowStatus: result.workflowStatus,
    requests: metrics.requests,
    modelRequests: result.modelRequests.length,
    checksPassed: result.passed,
    changes: result.changes.files,
    checks: result.checks.map((check) => ({ ok: check.ok, detail: check.detail })),
    gitActions: result.gateway.gitActions,
    pullRequests: result.gateway.pullRequests.map((pr) => ({ number: pr.number, title: pr.title, url: pr.url })),
    denied: result.gateway.denied,
    ...(result.answersUsed ? { answers: result.answersUsed } : {}),
  };
  return {
    systemChars: metrics.systemChars,
    toolCount: metrics.toolCount,
    requestBytes: metrics.requestBytes,
    tokens: charToTokens(metrics.systemChars),
    requests: metrics.requests,
    workflowStatus: result.workflowStatus,
    checksPassed: result.passed,
    evidence,
  };
}

function completedStagePatch(measurement: StageMeasurement, deltaVsBaseline: number, note: string | null): Partial<StageRow> {
  return {
    status: "completed",
    capturedTokens: measurement.tokens ?? charToTokens(measurement.systemChars),
    systemChars: measurement.systemChars,
    toolCount: measurement.toolCount,
    requestBytes: measurement.requestBytes,
    deltaVsBaseline,
    note,
    finishedAt: new Date().toISOString(),
    ...(measurement.requests !== undefined ? { requests: measurement.requests } : {}),
    ...(measurement.workflowStatus !== undefined ? { workflowStatus: measurement.workflowStatus } : {}),
    ...(measurement.checksPassed !== undefined ? { checksPassed: measurement.checksPassed } : {}),
    ...(measurement.evidence !== undefined ? { evidence: measurement.evidence } : {}),
  };
}

async function runStages(state: LiveRun): Promise<void> {
  const projectDir = state.projectDir;
  const runDir = path.join(projectDir, ".factory", "analysis", state.runId);
  const files = fixtureFiles(crypto.randomBytes(6).toString("hex"));
  let baselineTokens: number | null = null;
  let failure: string | null = null;
  try {
    const audit = stageAudit(projectDir, state.workflow);
    const approved = approvedSteps(projectDir, state.workflow);
    const plannedStages = stagePlan(state.workflow);
    if (state.runner.parallelStages) {
      const runnable: typeof plannedStages = [];
      for (const planned of plannedStages) {
        if (planned.kind === "prefix" && !approved.has(planned.stage)) {
          appendStage(projectDir, { runId: state.runId, stage: planned.stage, status: "unapproved", note: `${planned.stage} has no recorded approval; apply the step first.` });
          continue;
        }
        appendStage(projectDir, { runId: state.runId, stage: planned.stage, status: "running" });
        runnable.push(planned);
        state.activeStages.add(planned.stage);
      }
      state.stage = runnable[0]?.stage ?? null;
      const outcomes = await Promise.all(
        runnable.map(async (planned) => {
          const logFile = path.join(runDir, planned.stage, "container.log");
          try {
            const { spec, note } = await stageSpec(state, planned.stage, runDir, audit, files);
            const measurement = await state.runner.runStage(spec);
            return { planned, logFile, measurement, note };
          } catch (error) {
            return { planned, logFile, error: errorMessage(error) };
          }
        }),
      );
      if (state.cancelled) return;
      for (const outcome of outcomes) {
        state.activeStages.delete(outcome.planned.stage);
      }
      const baseline = outcomes.find((outcome) => outcome.planned.kind === "baseline" && "measurement" in outcome);
      if (baseline && "measurement" in baseline && baseline.measurement) baselineTokens = baseline.measurement.tokens ?? charToTokens(baseline.measurement.systemChars);
      for (const outcome of outcomes) {
        if ("error" in outcome) {
          const message = outcome.error ?? "stage failed";
          failure ??= message;
          updateStage(projectDir, state.runId, outcome.planned.stage, { status: "failed", note: `${message} (log ${outcome.logFile})`, finishedAt: new Date().toISOString() });
          continue;
        }
        const tokens = outcome.measurement.tokens ?? charToTokens(outcome.measurement.systemChars);
        const delta = outcome.planned.kind === "baseline" ? 0 : tokens - (baselineTokens ?? tokens);
        updateStage(projectDir, state.runId, outcome.planned.stage, completedStagePatch(outcome.measurement, delta, outcome.note));
      }
      state.stage = null;
    } else {
      for (const planned of plannedStages) {
        if (state.cancelled) return;
        if (failure) {
          appendStage(projectDir, { runId: state.runId, stage: planned.stage, status: "unapproved", note: `not run: ${failure}` });
          continue;
        }
        if (planned.kind === "prefix" && !approved.has(planned.stage)) {
          appendStage(projectDir, { runId: state.runId, stage: planned.stage, status: "unapproved", note: `${planned.stage} has no recorded approval; apply the step first.` });
          continue;
        }
        appendStage(projectDir, { runId: state.runId, stage: planned.stage, status: "running" });
        state.stage = planned.stage;
        state.activeStages.add(planned.stage);
        const logFile = path.join(runDir, planned.stage, "container.log");
        try {
          const { spec, note } = await stageSpec(state, planned.stage, runDir, audit, files);
          const measurement = await state.runner.runStage(spec);
          if (state.cancelled) return;
          const capturedTokens = measurement.tokens ?? charToTokens(measurement.systemChars);
          const deltaVsBaseline = planned.kind === "baseline" ? 0 : capturedTokens - (baselineTokens ?? capturedTokens);
          if (planned.kind === "baseline") baselineTokens = capturedTokens;
          updateStage(projectDir, state.runId, planned.stage, completedStagePatch(measurement, deltaVsBaseline, note));
        } catch (error) {
          if (state.cancelled) return;
          failure = errorMessage(error);
          updateStage(projectDir, state.runId, planned.stage, { status: "failed", note: `${failure} (log ${logFile})`, finishedAt: new Date().toISOString() });
        } finally {
          state.activeStages.delete(planned.stage);
          state.stage = null;
        }
      }
    }
    if (state.cancelled) return;
    if (failure) finishFailure(state, failure);
    else
      finishRun(projectDir, state.runId, {
        status: "completed",
        finishedAt: new Date().toISOString(),
        ...(baselineTokens === null ? {} : { baselineTokens }),
        fingerprint: state.fingerprint,
      });
  } catch (error) {
    if (state.cancelled) return;
    finishFailure(state, errorMessage(error));
  } finally {
    if (state.cancelled) return;
    state.activeStages.clear();
    removeRunDir(state);
    liveRuns.delete(state.runId);
  }
}

/**
 * Starts one analysis run of a workflow: it verifies the consent fingerprint, ensures the pinned image, records the
 * resolved consent and launches the baseline and the approved prefix steps in the background. Returns the run id.
 */
export async function startAnalysis(input: StartAnalysisInput, runner: AnalysisRunner = defaultAnalysisRunner()): Promise<string> {
  const projectDir = path.resolve(input.projectDir);
  if (!fs.existsSync(projectDir) || !fs.statSync(projectDir).isDirectory()) throw new Error(`project folder ${projectDir} does not exist`);
  if (input.tool !== "opencode") throw new Error(`the analysis measures OpenCode: there is no ${input.tool} capture runner yet`);
  const agent = workflowAgent(input.workflow);
  const image = await imageComponentOf(runner);
  const binary = openCodeBinary();
  if (!binary.executable) throw new Error(`the OpenCode binary ${binary.path} is missing or not executable: set OPENCODE_BIN or install OpenCode.`);
  const current = await currentFingerprintOf(runner, projectDir, image);
  if (input.consent !== current) {
    throw new Error(`the consent fingerprint ${input.consent || "(none)"} does not match the current fingerprint ${current}: consent to the current environment first.`);
  }
  const resolvedImage = await ensureImageOf(runner, image);
  const resolved = await resolvedFingerprintOf(runner, projectDir, resolvedImage);
  recordConsent(projectDir, resolved);
  const runId = `analysis-${crypto.randomBytes(4).toString("hex")}`;
  const projectId = input.projectId?.trim() || path.basename(projectDir);
  recordRun(projectDir, { id: runId, projectId, workflow: input.workflow, tool: input.tool, agent, status: "running", startedAt: new Date().toISOString(), fingerprint: resolved });
  const state: LiveRun = { runId, projectId, projectDir, workflow: input.workflow, tool: input.tool, agent, binary, runner, stage: null, activeStages: new Set(), cancelled: false, fingerprint: resolved };
  liveRuns.set(runId, state);
  void runStages(state).catch(() => undefined);
  return runId;
}

/** Stops one run: removes its stage container, marks the run and its running stage `stopped` and drops the mirrors. */
export async function stopAnalysis(runId: string): Promise<void> {
  const state = liveRuns.get(runId);
  if (!state) return;
  state.cancelled = true;
  const running = state.activeStages.size > 0 ? [...state.activeStages] : state.stage ? [state.stage] : [];
  const finishedAt = new Date().toISOString();
  if (running.length > 0) {
    const stages = [...running];
    if (state.runner.stopRun) await state.runner.stopRun({ projectId: state.projectId, runId, stages });
    else {
      for (const stage of stages) {
        await state.runner.remove?.(containerName(state.projectId, runId, stage));
      }
    }
    for (const stage of stages) {
      updateStage(state.projectDir, runId, stage, { status: "stopped", finishedAt, note: "stopped from the viewer" });
    }
  }
  finishRun(state.projectDir, runId, { status: "stopped", finishedAt });
  fs.rmSync(path.join(state.projectDir, ".factory", "analysis", runId), { recursive: true, force: true });
  liveRuns.delete(runId);
}

/** The runs this process still measures, so the viewer routes report them as live. */
export interface LiveAnalysis {
  runId: string;
  projectId: string;
  projectDir: string;
  workflow: string;
  tool: string;
  status: "running";
}

export function liveAnalysisRun(runId: string): LiveAnalysis | undefined {
  const state = liveRuns.get(runId);
  return state ? { runId: state.runId, projectId: state.projectId, projectDir: state.projectDir, workflow: state.workflow, tool: state.tool, status: "running" } : undefined;
}

export function liveRunFor(projectId: string, workflow: string): LiveAnalysis | undefined {
  const state = [...liveRuns.values()].find((candidate) => candidate.projectId === projectId && candidate.workflow === workflow);
  return state ? liveAnalysisRun(state.runId) : undefined;
}

function liveRunIds(projectDir: string): string[] {
  const root = path.resolve(projectDir);
  return [...liveRuns.values()].filter((candidate) => candidate.projectDir === root).map((candidate) => candidate.runId);
}

function recoverWith(runner: AnalysisRunner, projectId: string, live: readonly string[]): Promise<readonly string[]> | readonly string[] {
  const recover = runner.recover;
  if (!recover) return [];
  return recover.length >= 2
    ? (recover as RecoverWithIds)(projectId, [...live])
    : (recover as RecoverWithInput)({ projectId, live });
}

/** Marks every `running` row of another viewer process `stopped`, so a crash never leaves a live row behind. */
function markLeftoverStopped(projectDir: string, projectId: string, live: readonly string[]): void {
  const { runs, stages } = history(projectDir);
  const finishedAt = new Date().toISOString();
  for (const run of runs) {
    if (run.status !== "running" || live.includes(run.id)) continue;
    if (run.projectId && run.projectId !== projectId) continue;
    finishRun(projectDir, run.id, { status: "stopped", finishedAt });
    for (const stage of stages) {
      if (stage.runId !== run.id || (stage.status !== "running" && stage.status !== "unknown")) continue;
      updateStage(projectDir, run.id, stage.stage, { status: "stopped", finishedAt, note: "viewer restarted" });
    }
  }
}

const ownContainerRun = /^analysis-[0-9a-f]+-(?:baseline|m\d+-[a-z]+)$/;

/** The run id of a container of this project, or null for another project's container of a longer project id. */
function ownRunOf(name: string, prefix: string): string | null {
  if (!name.startsWith(prefix)) return null;
  const runId = name.slice(prefix.length);
  return ownContainerRun.test(runId) ? runId : null;
}

function removeLeftoverContainers(projectId: string, liveRunIds: readonly string[]): string[] {
  const prefix = `factory-analysis-${projectId}-`;
  let listing = "";
  try {
    listing = execFileSync("docker", ["ps", "-a", "--filter", `name=${prefix}`, "--format", "{{.ID}} {{.Names}}"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30_000 });
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const line of listing.split(/\r?\n/)) {
    const [id, name] = line.trim().split(/\s+/, 2);
    if (!id) continue;
    const runId = ownRunOf(name ?? "", prefix);
    if (!runId || liveRunIds.includes(runId)) continue;
    try {
      execFileSync("docker", ["rm", "-f", id], { stdio: "ignore", timeout: 30_000 });
      removed.push(id);
    } catch {
      continue;
    }
  }
  return removed;
}

/**
 * The recovery the viewer runs on startup or on first use: it removes every `factory-analysis-<projectId>-*`
 * container of a crashed run, skipping the ids still live in this process, then marks their rows stopped.
 */
export async function recoverAnalysis(input: { projectDir: string; projectId: string }, runner?: AnalysisRunner): Promise<{ removed: string[] }> {
  const live = liveRunIds(input.projectDir);
  const removed = runner ? await recoverWith(runner, input.projectId, live) : removeLeftoverContainers(input.projectId, live);
  markLeftoverStopped(input.projectDir, input.projectId, live);
  return { removed: [...removed] };
}

/** The Docker runner of this module: the pinned base image and one disposable sandbox workflow per stage. */
export function defaultAnalysisRunner(): AnalysisRunner {
  return {
    imageComponent: () => dockerImageComponent(),
    pull: () => {
      execFileSync("docker", ["pull", ANALYSIS_IMAGE], { stdio: "ignore", timeout: 600_000 });
    },
    runStage: runSandboxStage,
    parallelStages: true,
    remove: (name) => removeContainer(name),
    recover: (projectId: string, liveRunIds: string[]) => removeLeftoverContainers(projectId, liveRunIds),
  };
}

/** Force-removes one container by name, ignoring a container the exit already reaped or a Docker that fails. */
function removeContainer(name: string): void {
  try {
    execFileSync("docker", ["rm", "-f", name], { stdio: "ignore", timeout: 30_000 });
  } catch {
    return;
  }
}
