import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { expandWorkflowDir } from "./workflow-yaml.ts";
import { defaultApprovalsFile, defaultLedgerFile, recordApproval, recordAuditStep } from "./opencode-ledger.ts";

export type AuditOwner = "marketplace" | "project-local";

export type AuditLayer = "project-rules" | "skill-catalogue" | "agent-prompt" | "memory";

export interface AuditBlock {
  id: string;
  file: string;
  chars: number;
  tokens: number;
  owner: AuditOwner;
  layer: AuditLayer;
  agents: string[];
  onDemandChars: number;
}

export interface AuditFinding {
  rule: string;
  file: string;
  detail: string;
  severity: string;
  estTokens: number;
}

export interface Audit {
  blocks: AuditBlock[];
  findings: AuditFinding[];
  total: number;
  fixedTokens: number;
  memoryTokens: number;
  onDemandTokens: number;
  unmeasured: string[];
}

export interface Comparison {
  beforeTokens: number;
  afterTokens: number;
  savedTokens: number;
  savedPercent: number;
  improved: boolean;
}

/** The repository's token estimate: one token per four characters, rounded up. */
export const charToTokens = (chars: number): number => Math.ceil(chars / 4);

const MEMORY_PLUGIN = "opencode-agent-memory";
const UNFROZEN_PLUGIN_VERSION = "0.2.0";
const MEMORY_SECTION_LIMIT = 2000;
const MEMORY_BODY_LIMIT = 5000;
const AGENTS_DIR = path.join(".opencode", "agents");
const SKILLS_DIR = path.join(".agents", "skills");
const MEMORY_DIR = path.join(".opencode", "memory");
const FRONTMATTER = /^---\n[\s\S]*?\n---\n?/;
const DEFAULT_WORKFLOWS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "workflows");

/** What the selected workflow reaches: its agent names, the skill bodies a step promotes and its dynamic steps. */
interface WorkflowScope {
  workflow: string;
  file: string;
  agents: string[];
  promoted: string[];
  dynamic: string[];
}

interface InstalledArtifact {
  name: string;
  file: string;
}

interface OpencodeConfig {
  memoryPlugin: string | null;
  mcpServers: string[];
}

const fileText = (file: string): string => fs.readFileSync(file, "utf8");

const isFile = (file: string): boolean => fs.existsSync(file) && fs.statSync(file).isFile();

function relativeTo(projectDir: string, file: string): string {
  return path.relative(projectDir, file).split(path.sep).join("/");
}

/** A marketplace artifact is an installed `olko-` skill or agent; every other file belongs to the project. */
function ownerOf(relative: string): AuditOwner {
  return relative.startsWith(".agents/skills/olko-") || relative.startsWith(".opencode/agents/olko-") ? "marketplace" : "project-local";
}

function topLevelMarkdown(directory: string, name: string): string[] {
  const root = path.join(directory, name);
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => path.join(root, entry.name))
    .sort();
}

function installedSkills(projectDir: string): InstalledArtifact[] {
  const root = path.join(projectDir, SKILLS_DIR);
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const file = path.join(root, entry.name, "SKILL.md");
      return isFile(file) ? [{ name: entry.name, file }] : [];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function memoryFiles(projectDir: string): string[] {
  return topLevelMarkdown(projectDir, MEMORY_DIR);
}

const headerOf = (file: string): string | undefined => fileText(file).replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---/)?.[1];

/** A line-based read of the top-level description for a header the YAML parser rejects. */
const descriptionOf = (header: string): string => {
  const lines = header.split("\n");
  const start = lines.findIndex((line) => /^description\s*:/.test(line));
  if (start < 0) return "";
  const value = [lines[start]!.replace(/^description\s*:/, "")];
  for (const line of lines.slice(start + 1)) {
    if (!/^\s/.test(line)) break;
    value.push(line);
  }
  return value.join(" ").replace(/\s+/g, " ").trim();
};

/** Reads the frontmatter without failing on a malformed header: only the parsed keys, or the description. */
function frontmatter(file: string): Record<string, unknown> {
  const header = headerOf(file);
  if (!header) return {};
  try {
    return (parseYaml(header) as Record<string, unknown> | null) ?? {};
  } catch {
    const description = descriptionOf(header);
    return description ? { description } : {};
  }
}

/** The loaded text of a markdown artifact: its frontmatter is metadata and never part of a prompt. */
function bodyOf(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(FRONTMATTER, "");
}

function skillDescription(file: string): string {
  const description = frontmatter(file).description;
  return typeof description === "string" ? description.trim() : "";
}

function auditBlock(id: string, file: string, chars: number, layer: AuditLayer, agents: string[], onDemandChars: number, projectDir: string): AuditBlock {
  return { id, file, chars, tokens: charToTokens(chars), owner: ownerOf(relativeTo(projectDir, file)), layer, agents, onDemandChars };
}

const agentFile = (projectDir: string, agent: string): string => path.join(projectDir, AGENTS_DIR, `${agent}.md`);

function pushUnique(list: string[], value: string): void {
  if (!list.includes(value)) list.push(value);
}

function workflowFile(workflowsDir: string, workflow: string): string {
  const candidates = [`${workflow}.yaml`, `${workflow}.yml`].map((name) => path.join(workflowsDir, name));
  return candidates.find(isFile) ?? candidates[0]!;
}

/** The scope of the selected workflow, so a `group`, `subgraph` or `call` step contributes its llm nodes. */
function workflowScope(workflowsDir: string, workflow: string): WorkflowScope {
  const expanded = expandWorkflowDir(workflowsDir).get(workflow);
  if (!expanded) throw new Error(`workflow ${workflow} is not in ${workflowsDir}`);
  const scope: WorkflowScope = { workflow, file: workflowFile(workflowsDir, workflow), agents: [], promoted: [], dynamic: [] };
  for (const node of expanded.nodes) {
    if (node.agentsFrom) scope.dynamic.push(node.id);
    if (node.kind !== "llm") continue;
    for (const name of [node.skill, node.agent, ...(node.agents ?? []).map((named) => named.agent)]) {
      if (typeof name === "string") pushUnique(scope.agents, name);
    }
    if (node.skill) pushUnique(scope.promoted, node.skill);
  }
  return scope;
}

/** The skills one installed agent loads: its whole catalogue unless `"*": deny` makes it load the allow list only. */
function skillLoad(file: string): { unlocked: boolean; allowed: string[] } {
  const permission = frontmatter(file).permission as { skill?: unknown } | undefined;
  const skill = permission?.skill;
  if (skill === "deny") return { unlocked: false, allowed: [] };
  if (skill !== null && typeof skill === "object" && !Array.isArray(skill)) {
    const entries = skill as Record<string, unknown>;
    if (entries["*"] === "deny") return { unlocked: false, allowed: Object.keys(entries).filter((name) => name !== "*" && entries[name] !== "deny") };
  }
  return { unlocked: true, allowed: [] };
}

function projectRulesBlocks(projectDir: string): AuditBlock[] {
  const file = path.join(projectDir, "AGENTS.md");
  return isFile(file) ? [auditBlock("agents-md", file, fileText(file).length, "project-rules", [], 0, projectDir)] : [];
}

/** One catalogue block per skill the workflow agents load, with the agents that grant it and its body on demand. */
function catalogueBlocks(projectDir: string, scope: WorkflowScope): AuditBlock[] {
  const skills = installedSkills(projectDir);
  const loaders = new Map<string, string[]>();
  for (const agent of scope.agents) {
    const file = agentFile(projectDir, agent);
    if (!isFile(file)) continue;
    const load = skillLoad(file);
    for (const skill of skills) {
      if (scope.promoted.includes(skill.name)) continue;
      if (!load.unlocked && !load.allowed.includes(skill.name)) continue;
      const names = loaders.get(skill.name) ?? [];
      pushUnique(names, agent);
      loaders.set(skill.name, names);
    }
  }
  return [...loaders.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .flatMap(([name, agents]) => {
      const skill = skills.find((candidate) => candidate.name === name);
      if (!skill) return [];
      return [auditBlock(`skill:${name}`, skill.file, skillDescription(skill.file).length, "skill-catalogue", agents.sort(), bodyOf(fileText(skill.file)).length, projectDir)];
    });
}

/** The prompt blocks: one per installed workflow agent and one per skill body a `skill:` step promotes. */
function agentPromptBlocks(projectDir: string, scope: WorkflowScope): AuditBlock[] {
  const blocks: AuditBlock[] = [];
  for (const agent of scope.agents) {
    if (scope.promoted.includes(agent)) continue;
    const file = agentFile(projectDir, agent);
    if (isFile(file)) blocks.push(auditBlock(`agent:${agent}`, file, bodyOf(fileText(file)).length, "agent-prompt", [agent], 0, projectDir));
  }
  for (const name of scope.promoted) {
    const file = path.join(projectDir, SKILLS_DIR, name, "SKILL.md");
    if (isFile(file)) blocks.push(auditBlock(`skill:${name}`, file, bodyOf(fileText(file)).length, "agent-prompt", [name], 0, projectDir));
  }
  return blocks.sort((a, b) => a.id.localeCompare(b.id));
}

function memoryOwner(file: string): string {
  const label = frontmatter(file).label;
  return typeof label === "string" && label.trim() ? label.trim() : path.basename(file, ".md");
}

function memoryBlocks(projectDir: string): AuditBlock[] {
  return memoryFiles(projectDir)
    .map((file) => auditBlock(`memory:${memoryOwner(file)}`, file, fs.statSync(file).size, "memory", [], 0, projectDir))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function pluginName(entry: unknown): string | null {
  if (typeof entry === "string") return entry;
  const name = entry && typeof entry === "object" ? (entry as { package?: unknown }).package : undefined;
  return typeof name === "string" ? name : null;
}

function pluginVersion(name: string): { package: string; version: string | null } {
  const at = name.lastIndexOf("@");
  return at > 0 ? { package: name.slice(0, at), version: name.slice(at + 1) } : { package: name, version: null };
}

/** `plugin` and `plugins` both hold a list of package names or `{ package, options }` entries. */
function memoryPluginOf(config: Record<string, unknown>): string | null {
  const entries = [config.plugin, config.plugins]
    .flatMap((value) => (Array.isArray(value) ? value : value === undefined ? [] : [value]))
    .map(pluginName)
    .filter((name): name is string => name !== null);
  return entries.find((name) => pluginVersion(name).package === MEMORY_PLUGIN) ?? null;
}

function mcpServerNames(config: Record<string, unknown>): string[] {
  const mcp = config.mcp;
  if (!mcp || typeof mcp !== "object") return [];
  const nested = (mcp as Record<string, unknown>).servers;
  return Object.keys(nested && typeof nested === "object" ? nested : mcp);
}

function readOpencodeConfig(file: string): { config: OpencodeConfig | null; error: string | null } {
  if (!isFile(file)) return { config: null, error: null };
  try {
    const raw = JSON.parse(fileText(file)) as Record<string, unknown>;
    return { config: { memoryPlugin: memoryPluginOf(raw), mcpServers: mcpServerNames(raw) }, error: null };
  } catch (error) {
    return { config: null, error: error instanceof Error ? error.message : String(error) };
  }
}

/** The memory section of the root AGENTS.md: its length and whether another level-2 section follows it. */
function memorySection(text: string): { chars: number; last: boolean } | null {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((line) => /^##\s+Memory\b/.test(line));
  if (start < 0) return null;
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^##\s+/.test(lines[index]!)) {
      end = index;
      break;
    }
  }
  const chars = lines.slice(start, end).join("\n").length;
  return { chars, last: end === lines.length };
}

function agentsMdFindings(projectDir: string): AuditFinding[] {
  const file = path.join(projectDir, "AGENTS.md");
  if (!isFile(file)) return [];
  const text = fileText(file);
  const findings: AuditFinding[] = [
    {
      rule: "root-agents-md",
      file,
      detail: "The root AGENTS.md is loaded on every request: keep it stable, small and free of data that changes between runs.",
      severity: "info",
      estTokens: charToTokens(text.length),
    },
  ];
  const memory = memorySection(text);
  if (memory && !memory.last) {
    findings.push({
      rule: "memory-not-last",
      file,
      detail: `The memory block is not the last section; every section after it is invalidated on a memory write (${memory.chars} characters).`,
      severity: "warn",
      estTokens: charToTokens(memory.chars),
    });
  }
  if (memory && memory.chars > MEMORY_SECTION_LIMIT) {
    findings.push({
      rule: "memory-too-large",
      file,
      detail: `The memory block holds ${memory.chars} characters; keep the early prefix small and move history out of it.`,
      severity: "warn",
      estTokens: charToTokens(memory.chars),
    });
  }
  return findings;
}

/** One finding per workflow agent whose permission loads the whole catalogue, counting the descriptions it loads. */
function catalogueFindings(projectDir: string, scope: WorkflowScope): AuditFinding[] {
  const skills = installedSkills(projectDir).filter((skill) => !scope.promoted.includes(skill.name));
  const catalogue = charToTokens(skills.reduce((sum, skill) => sum + skillDescription(skill.file).length, 0));
  const findings: AuditFinding[] = [];
  for (const agent of scope.agents) {
    const file = agentFile(projectDir, agent);
    if (!isFile(file) || !skillLoad(file).unlocked) continue;
    findings.push({
      rule: "skill-catalogue-unlocked",
      file,
      detail: `permission.skill has no "*": deny, so the whole installed skill catalogue loads on every request (${skills.length} skill descriptions).`,
      severity: "warn",
      estTokens: catalogue,
    });
  }
  return findings;
}

function agentFindings(projectDir: string, scope: WorkflowScope): AuditFinding[] {
  const findings: AuditFinding[] = [];
  for (const agent of scope.agents) {
    if (scope.promoted.includes(agent)) continue;
    const file = agentFile(projectDir, agent);
    if (isFile(file)) continue;
    findings.push({
      rule: "agent-not-installed",
      file: scope.file,
      detail: `The workflow names agent ${agent}, but ${relativeTo(projectDir, file)} does not exist in the project.`,
      severity: "warn",
      estTokens: 0,
    });
  }
  return findings;
}

function memoryLimit(file: string): number {
  const limit = frontmatter(file).limit;
  const value = typeof limit === "number" ? limit : typeof limit === "string" ? Number(limit) : Number.NaN;
  return Number.isFinite(value) && value > 0 ? value : MEMORY_BODY_LIMIT;
}

/** Memory findings follow the plugin: without it no memory file is injected, so none is reported. */
function memoryFindings(blocks: AuditBlock[], scope: WorkflowScope): AuditFinding[] {
  const findings: AuditFinding[] = [];
  for (const block of blocks) {
    const body = bodyOf(fileText(block.file)).length;
    const limit = memoryLimit(block.file);
    if (body > limit) {
      findings.push({
        rule: "memory-too-large",
        file: block.file,
        detail: `The memory file holds ${body} characters after its frontmatter, above the ${limit} the plugin loads; a large mutable block invalidates the cache on every write.`,
        severity: "warn",
        estTokens: charToTokens(body),
      });
    }
    const owner = block.id.slice("memory:".length);
    if (!scope.agents.includes(owner)) {
      findings.push({
        rule: "memory-outside-workflow",
        file: block.file,
        detail: `The memory block of ${owner} is injected on every request, but no step of ${scope.workflow} reaches that agent.`,
        severity: "warn",
        estTokens: block.tokens,
      });
    }
  }
  return findings;
}

function configFindings(file: string, config: OpencodeConfig | null, error: string | null): AuditFinding[] {
  if (error !== null) {
    return [{ rule: "opencode-config-unreadable", file, detail: `opencode.json cannot be parsed: ${error}`, severity: "warn", estTokens: 0 }];
  }
  if (!config) return [];
  const findings = config.mcpServers.map((name) => ({
    rule: "mcp-server-frozen",
    file,
    detail: `MCP server "${name}" is declared: its tool schemas load before the first turn, so freeze the set and start it once.`,
    severity: "warn",
    estTokens: 0,
  }));
  if (config.memoryPlugin !== null) {
    const version = pluginVersion(config.memoryPlugin).version;
    if (version === null || version === UNFROZEN_PLUGIN_VERSION) {
      findings.push({
        rule: "memory-plugin-not-frozen",
        file,
        detail: `${config.memoryPlugin} renders the current date and last-modified time into the memory chunk, so that chunk and everything after it is never cached; pin ${MEMORY_PLUGIN}@0.3.1.`,
        severity: "warn",
        estTokens: 0,
      });
    }
  }
  return findings;
}

function unmeasuredFor(scope: WorkflowScope, memoryDeclared: boolean): string[] {
  return [
    "The base system prompt of the model",
    "The tool schemas of the enabled tools",
    "The tool schemas of every enabled MCP server",
    "Where the provider breaks its prompt cache",
    ...(memoryDeclared
      ? [
          "The memory plugin preamble, its per-block wrapper, the line-number prefixes, the metadata and the global memory blocks in ~/.config/opencode/memory",
          "The memory plugin injection at system index 1, before the agent prompt",
        ]
      : []),
    ...scope.dynamic.map((id) => `The agents of the dynamic step ${id} (agentsFrom) are not measured`),
  ];
}

function layerTokens(blocks: AuditBlock[], layers: AuditLayer[]): number {
  return blocks.filter((block) => layers.includes(block.layer)).reduce((sum, block) => sum + block.tokens, 0);
}

/**
 * Measures what one request of the selected workflow loads: the project rules, the skills the workflow agents'
 * permissions grant, the agent prompts and the bodies a `skill:` step promotes, and the memory blocks the declared
 * plugin injects. A dynamic `agentsFrom` step is named in `unmeasured` instead of guessed.
 */
export function auditOpenCode({ projectDir, workflow, workflowsDir }: { projectDir: string; workflow: string; workflowsDir: string }): Audit {
  const resolved = path.resolve(projectDir);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) throw new Error(`project folder ${resolved} does not exist`);
  const scope = workflowScope(workflowsDir, workflow);
  const configFile = path.join(resolved, "opencode.json");
  const { config, error } = readOpencodeConfig(configFile);
  const memoryDeclared = config?.memoryPlugin !== null && config !== null;
  const memory = memoryDeclared ? memoryBlocks(resolved) : [];
  const blocks = [...projectRulesBlocks(resolved), ...catalogueBlocks(resolved, scope), ...agentPromptBlocks(resolved, scope), ...memory];
  const fixedTokens = layerTokens(blocks, ["project-rules", "skill-catalogue", "agent-prompt"]);
  const memoryTokens = layerTokens(blocks, ["memory"]);
  return {
    blocks,
    findings: [...agentsMdFindings(resolved), ...catalogueFindings(resolved, scope), ...agentFindings(resolved, scope), ...configFindings(configFile, config, error), ...(memoryDeclared ? memoryFindings(memory, scope) : [])],
    total: fixedTokens + memoryTokens,
    fixedTokens,
    memoryTokens,
    onDemandTokens: charToTokens(blocks.reduce((sum, block) => sum + block.onDemandChars, 0)),
    unmeasured: unmeasuredFor(scope, memoryDeclared),
  };
}

/** The saving between two audits: rounded percent, and improved only when the run saved tokens. */
export function compareAudits(before: Audit, after: Audit): Comparison {
  const savedTokens = before.total - after.total;
  const savedPercent = before.total === 0 ? 0 : Math.round((savedTokens / before.total) * 100);
  return { beforeTokens: before.total, afterTokens: after.total, savedTokens, savedPercent, improved: savedTokens > 0 };
}

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
}

function recordStep(args: string[], projectDir: string, workflow: string, audit: Audit): void {
  const step = flag(args, "step");
  if (step === undefined) return;
  if (!args.includes("--approved")) throw new Error(`the step ${step} needs --approved: a recorded step is a change the user has seen and accepted`);
  const ledger = path.resolve(flag(args, "ledger") ?? defaultLedgerFile(projectDir));
  const note = flag(args, "note");
  recordAuditStep({ ledger, workflow, step, audit, ...(note === undefined ? {} : { note }) });
  recordApproval({ approvals: defaultApprovalsFile(projectDir), workflow, step });
}

function main(args: string[]): void {
  const compareIndex = args.indexOf("--compare");
  if (compareIndex >= 0) {
    const beforeFile = args[compareIndex + 1];
    const afterFile = args[compareIndex + 2];
    if (!beforeFile || !afterFile) throw new Error("usage: opencode-audit.ts --compare <before.json> <after.json>");
    const before = JSON.parse(fs.readFileSync(beforeFile, "utf8")) as Audit;
    const after = JSON.parse(fs.readFileSync(afterFile, "utf8")) as Audit;
    console.log(JSON.stringify(compareAudits(before, after)));
    return;
  }
  const project = flag(args, "project");
  const workflow = flag(args, "workflow");
  if (!project || !workflow) throw new Error("usage: opencode-audit.ts --project <dir> --workflow <name> [--workflows-dir <dir>] [--step <label> --approved [--ledger <file>] [--note <text>]]");
  if (flag(args, "step") !== undefined && !args.includes("--approved")) throw new Error(`the step ${flag(args, "step")} needs --approved: a recorded step is a change the user has seen and accepted`);
  const projectDir = path.resolve(project);
  const audit = auditOpenCode({ projectDir, workflow, workflowsDir: path.resolve(flag(args, "workflows-dir") ?? DEFAULT_WORKFLOWS_DIR) });
  console.log(JSON.stringify(audit));
  recordStep(args, projectDir, workflow, audit);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
