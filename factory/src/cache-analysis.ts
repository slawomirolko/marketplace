import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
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
import { capturedRequest, mcpStartFailure, mirrorProject, openCodeBinary, startCaptureStub, writeStubProvider } from "./capture.ts";
import type { CapturedRequest, OpenCodeBinary } from "./capture.ts";
import { MEASUREMENT_STEPS } from "./measurement-steps.ts";
import { auditOpenCode, charToTokens } from "./opencode-audit.ts";
import { defaultApprovalsFile, readApprovalSteps } from "./opencode-ledger.ts";
import { expandWorkflowDir } from "./workflow-yaml.ts";
import { workflowsDir } from "./workflows.ts";
import { writeFileAtomic } from "./paths.ts";
import { errorMessage } from "./errors.ts";
import type { WorkflowSpec } from "./types.ts";

const STUB_MODEL = "stub/probe";
const STAGE_TIMEOUT_MS = 600_000;
const MEMORY_PACKAGE = "opencode-agent-memory";
const MEMORY_PIN = "0.3.1";
const CONSENT_KEEP = 20;

/** One container invocation of one stage: its name, its Docker arguments and where its mirror, state and log live. */
export interface StageSpec {
  name: string;
  args: string[];
  logFile: string;
  mirrorDir: string;
  stateDir: string;
  stage: string;
  runId: string;
  projectId: string;
}

/** What one stage measured: the system message the prefix costs, its tools and the raw request size. */
export interface StageMeasurement {
  systemChars: number;
  toolCount: number;
  requestBytes: number;
}

type RecoverWithIds = (projectId: string, liveRunIds: string[]) => string[] | Promise<string[]>;
type RecoverWithInput = (input: { projectId: string; live: readonly string[] }) => readonly string[] | Promise<readonly string[]>;

/**
 * What `startAnalysis` needs from Docker and OpenCode. Every capability is optional, so a test injects only the parts
 * it answers, while the default runner of this module implements all of them with `docker` and the capture stub.
 */
export interface AnalysisRunner {
  available?: () => boolean | Promise<boolean>;
  imageComponent?: () => string | Promise<string>;
  pull?: () => void | Promise<void>;
  ensureImage?: () => string | Promise<string>;
  fingerprint?: (projectDir: string, image?: string) => string | Promise<string>;
  runStage: (spec: StageSpec) => StageMeasurement | Promise<StageMeasurement>;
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

export interface DockerStageInput {
  projectId: string;
  runId: string;
  stage: string;
  runDir: string;
  cacheDir: string;
  opencodeBin: string;
  uid: number;
  gid: number;
  agent: string;
  model: string;
  mcpPaths: string[];
  port?: number;
  mcpServers?: number;
}

export interface DockerStage {
  name: string;
  args: string[];
  logFile: string;
  mirrorDir: string;
  stateDir: string;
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
  cancelled: boolean;
}

const liveRuns = new Map<string, LiveRun>();

const containerName = (projectId: string, runId: string, stage: string): string => `factory-analysis-${projectId}-${runId}-${stage}`;

const packageCache = (): string => path.join(os.homedir(), ".cache", "opencode");

const userId = (): number => (typeof process.getuid === "function" ? process.getuid() : 0);

const groupId = (): number => (typeof process.getgid === "function" ? process.getgid() : 0);

/** The nearest folder above an MCP command path that holds a `package.json` or a `.git`, or null when none does. */
function packageRoot(file: string): string | null {
  let dir = path.dirname(file);
  for (;;) {
    if (fs.existsSync(path.join(dir, "package.json")) || fs.existsSync(path.join(dir, ".git"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function mountRoots(files: readonly string[]): string[] {
  const roots = new Set<string>();
  for (const file of files) {
    if (!path.isAbsolute(file) || !fs.existsSync(file)) continue;
    const root = packageRoot(file);
    if (root) roots.add(root);
  }
  return [...roots].sort((left, right) => left.localeCompare(right));
}

const STAGE_SCRIPT = [
  'opencode serve --hostname 127.0.0.1 --port "$OPENCODE_STAGE_PORT" --print-logs >/state/server.log 2>&1 &',
  "pid=$!",
  "trap 'kill $pid 2>/dev/null || true' EXIT",
  'for i in $(seq 1 300); do grep -q "server listening" /state/server.log && break; sleep 0.1; done',
  'grep -q "server listening" /state/server.log || { cat /state/server.log >&2; exit 1; }',
  'opencode run --server "http://127.0.0.1:$OPENCODE_STAGE_PORT" --agent "$ANALYSIS_AGENT" --model "$ANALYSIS_MODEL" warmup >/state/warmup.log 2>&1 || { cat /state/warmup.log >&2; exit 1; }',
  'if [ "$ANALYSIS_MCP_SERVERS" -gt 0 ]; then',
  '  for i in $(seq 1 300); do',
  '    count=$(grep -c "mcp connected" /state/server.log || true)',
  '    [ "$count" -ge "$ANALYSIS_MCP_SERVERS" ] && break',
  '    sleep 0.1',
  '  done',
  '  count=$(grep -c "mcp connected" /state/server.log || true)',
  '  [ "$count" -ge "$ANALYSIS_MCP_SERVERS" ] || { cat /state/server.log >&2; exit 1; }',
  'fi',
  'opencode run --server "http://127.0.0.1:$OPENCODE_STAGE_PORT" --agent "$ANALYSIS_AGENT" --model "$ANALYSIS_MODEL" ping >/state/ping.log 2>&1 || { cat /state/ping.log >&2; exit 1; }',
].join("\n");

/** The Docker arguments of one stage, without running it: image, user, network, mounts, env, name, workdir, command. */
export function dockerStageArgs(input: DockerStageInput): DockerStage {
  const mirrorDir = path.join(input.runDir, input.stage);
  const stateDir = path.join(mirrorDir, "state");
  const name = containerName(input.projectId, input.runId, input.stage);
  const args = [
    "run",
    "--rm",
    "--name",
    name,
    "--network",
    "host",
    "--user",
    `${input.uid}:${input.gid}`,
    "-w",
    "/work",
    "-v",
    `${mirrorDir}:/work`,
    "-v",
    `${stateDir}:/state`,
    "-v",
    `${input.cacheDir}:/cache/opencode`,
    "-v",
    `${input.opencodeBin}:/usr/local/bin/opencode:ro`,
    ...mountRoots(input.mcpPaths).flatMap((root) => ["-v", `${root}:${root}:ro`]),
    "-e",
    "HOME=/state",
    "-e",
    "PWD=/work",
    "-e",
    "XDG_CONFIG_HOME=/state/config",
    "-e",
    "XDG_DATA_HOME=/state/data",
    "-e",
    "XDG_STATE_HOME=/state/state",
    "-e",
    "XDG_RUNTIME_DIR=/state/runtime",
    "-e",
    "XDG_CACHE_HOME=/cache",
    "-e",
    "OPENCODE_DISABLE_FILEWATCHER=true",
    "-e",
    "OPENCODE_FILEWATCHER_DISABLE=true",
    "-e",
    "OPENCODE_PASSWORD=analysis-stage",
    "-e",
    `OPENCODE_STAGE_PORT=${input.port ?? 4096}`,
    "-e",
    `ANALYSIS_MCP_SERVERS=${input.mcpServers ?? 0}`,
    "-e",
    `ANALYSIS_AGENT=${input.agent}`,
    "-e",
    `ANALYSIS_MODEL=${input.model}`,
    ANALYSIS_IMAGE,
    "sh",
    "-c",
    STAGE_SCRIPT,
  ];
  return { name, args, logFile: path.join(mirrorDir, "container.log"), mirrorDir, stateDir };
}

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

/** The MCP command paths a mirror declares, so their package roots are mounted into the stage container. */
function mcpPaths(mirrorDir: string): string[] {
  return mcpEntries(mirrorDir)
    .map(([, entry]) => (entry as { command?: unknown } | null)?.command)
    .filter((command): command is string[] => Array.isArray(command) && command.every((part) => typeof part === "string"))
    .flatMap((command) => command.filter((part) => path.isAbsolute(part)));
}

function mcpServerCount(mirrorDir: string): number {
  return mcpEntries(mirrorDir).length;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 4096;
      server.close(() => resolve(port));
    });
  });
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
  const steps = MEASUREMENT_STEPS.filter((step) => step.workflow === workflow && step.tool === "opencode");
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

function workflowAgent(workflow: string): string {
  const spec = expandWorkflowDir(workflowsDir()).get(workflow);
  const agent = spec ? firstStaticAgent(spec) : undefined;
  if (!agent) throw new Error(`workflow ${workflow} configures no static agent, so there is nothing to measure`);
  return agent;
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

async function stageSpec(state: LiveRun, stage: string, runDir: string, audit: StepAudit): Promise<{ spec: StageSpec; note: string | null }> {
  const mirrorDir = path.join(runDir, stage);
  fs.rmSync(mirrorDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(mirrorDir, "state"), { recursive: true });
  mirrorProject(state.projectDir, mirrorDir);
  const applied = stage === "baseline" ? null : applyStep(stage, mirrorDir, audit);
  const docker = dockerStageArgs({
    projectId: state.projectId,
    runId: state.runId,
    stage,
    runDir,
    cacheDir: packageCache(),
    opencodeBin: state.binary.path,
    uid: userId(),
    gid: groupId(),
    agent: state.agent,
    model: STUB_MODEL,
    mcpPaths: mcpPaths(mirrorDir),
    mcpServers: mcpServerCount(mirrorDir),
    port: await freePort(),
  });
  return { spec: { ...docker, stage, runId: state.runId, projectId: state.projectId }, note: applied?.note ?? null };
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

async function runStages(state: LiveRun): Promise<void> {
  const projectDir = state.projectDir;
  const runDir = path.join(projectDir, ".factory", "analysis", state.runId);
  let baselineTokens: number | null = null;
  let failure: string | null = null;
  try {
    const audit = stageAudit(projectDir, state.workflow);
    const approved = approvedSteps(projectDir, state.workflow);
    for (const planned of stagePlan(state.workflow)) {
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
      const logFile = path.join(runDir, planned.stage, "container.log");
      try {
        const { spec, note } = await stageSpec(state, planned.stage, runDir, audit);
        const measurement = await state.runner.runStage(spec);
        if (state.cancelled) return;
        const capturedTokens = charToTokens(measurement.systemChars);
        const deltaVsBaseline = planned.kind === "baseline" ? 0 : capturedTokens - (baselineTokens ?? capturedTokens);
        if (planned.kind === "baseline") baselineTokens = capturedTokens;
        updateStage(projectDir, state.runId, planned.stage, {
          status: "completed",
          capturedTokens,
          systemChars: measurement.systemChars,
          toolCount: measurement.toolCount,
          requestBytes: measurement.requestBytes,
          deltaVsBaseline,
          note,
          finishedAt: new Date().toISOString(),
        });
      } catch (error) {
        if (state.cancelled) return;
        failure = errorMessage(error);
        updateStage(projectDir, state.runId, planned.stage, { status: "failed", note: `${failure} (log ${logFile})`, finishedAt: new Date().toISOString() });
      } finally {
        state.stage = null;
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
  const state: LiveRun = { runId, projectId, projectDir, workflow: input.workflow, tool: input.tool, agent, binary, runner, stage: null, cancelled: false, fingerprint: resolved };
  liveRuns.set(runId, state);
  void runStages(state).catch(() => undefined);
  return runId;
}

/** Stops one run: removes its stage container, marks the run and its running stage `stopped` and drops the mirrors. */
export async function stopAnalysis(runId: string): Promise<void> {
  const state = liveRuns.get(runId);
  if (!state) return;
  state.cancelled = true;
  const running = state.stage;
  const finishedAt = new Date().toISOString();
  if (running) {
    const stages = [running];
    if (state.runner.stopRun) await state.runner.stopRun({ projectId: state.projectId, runId, stages });
    else await state.runner.remove?.(containerName(state.projectId, runId, running));
    updateStage(state.projectDir, runId, running, { status: "stopped", finishedAt, note: "stopped from the viewer" });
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

/** The Docker runner of this module: the pinned image, one container per stage and the capture stub of each stage. */
export function defaultAnalysisRunner(): AnalysisRunner {
  return {
    imageComponent: () => dockerImageComponent(),
    pull: () => {
      execFileSync("docker", ["pull", ANALYSIS_IMAGE], { stdio: "ignore", timeout: 600_000 });
    },
    runStage: runDockerStage,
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

/** Runs one container to its exit, streaming its stderr into the log file; `null` means the timeout killed it. */
function runContainer(name: string, args: string[], logFile: string, timeoutMs: number): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const log = fs.openSync(logFile, "w");
    const child = spawn("docker", args, { stdio: ["ignore", "ignore", log] });
    let done = false;
    const finish = (value: number | null, error?: unknown) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fs.closeSync(log);
      if (error) reject(error instanceof Error ? error : new Error(String(error)));
      else resolve(value);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      removeContainer(name);
      finish(null);
    }, timeoutMs);
    child.once("error", (error) => finish(null, error));
    child.once("exit", (code) => finish(code));
  });
}

/** Runs one stage in Docker against the capture stub and reads the request OpenCode really sent. */
async function runDockerStage(spec: StageSpec): Promise<StageMeasurement> {
  const stub = await startCaptureStub();
  try {
    writeStubProvider(spec.mirrorDir, stub.port);
    fs.mkdirSync(spec.stateDir, { recursive: true });
    const code = await runContainer(spec.name, spec.args, spec.logFile, STAGE_TIMEOUT_MS).catch((error: unknown) => {
      throw new Error(`the ${spec.stage} container could not start: ${errorMessage(error)} (log ${spec.logFile})`);
    });
    if (code !== 0) throw new Error(`the ${spec.stage} container did not finish cleanly (exit ${code ?? "killed"}) (log ${spec.logFile})`);
    const failure = mcpStartFailure(fs.readFileSync(spec.logFile, "utf8"));
    if (failure) throw new Error(`a configured MCP server failed to start: ${failure} (log ${spec.logFile})`);
    const capture: CapturedRequest | null = capturedRequest(stub.requests);
    if (!capture) throw new Error(`the ${spec.stage} stage captured no completion request (log ${spec.logFile})`);
    return capture;
  } finally {
    await stub.close();
  }
}
