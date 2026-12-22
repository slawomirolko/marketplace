import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

export type AuditOwner = "marketplace" | "project-local";

export interface AuditBlock {
  id: string;
  file: string;
  chars: number;
  tokens: number;
  owner: AuditOwner;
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

const MEMORY_SIZE_LIMIT = 2000;
const DEFAULT_WORKFLOWS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "workflows");

interface WorkflowAgent {
  agent: string;
  skill: boolean;
}

function fileText(file: string): string {
  return fs.readFileSync(file, "utf8");
}

function relativeTo(projectDir: string, file: string): string {
  return path.relative(projectDir, file).split(path.sep).join("/");
}

/** A marketplace artifact is an installed `olko-` skill or agent; every other file belongs to the project. */
function ownerOf(relative: string): AuditOwner {
  return relative.startsWith(".agents/skills/olko-") || relative.startsWith(".opencode/agents/olko-") ? "marketplace" : "project-local";
}

function memoryFiles(projectDir: string): string[] {
  const root = path.join(projectDir, ".opencode", "memory");
  if (!fs.existsSync(root)) return [];
  const visit = (directory: string): string[] =>
    fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const file = path.join(directory, entry.name);
      return entry.isDirectory() ? visit(file) : [file];
    });
  return visit(root);
}

function agentFiles(projectDir: string): string[] {
  const root = path.join(projectDir, ".opencode", "agents");
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).filter((name) => name.endsWith(".md")).map((name) => path.join(root, name));
}

function skillFiles(projectDir: string): string[] {
  const root = path.join(projectDir, ".agents", "skills");
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).flatMap((name) => {
    const file = path.join(root, name, "SKILL.md");
    return fs.existsSync(file) ? [file] : [];
  });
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

function skillDescription(file: string): string {
  const description = frontmatter(file).description;
  return typeof description === "string" ? description.trim() : "";
}

/** The workflow agents an installed project loads for the selected workflow. */
function workflowAgents(workflowsDir: string, workflow: string): { file: string; agents: WorkflowAgent[] } {
  const candidates = [path.join(workflowsDir, `${workflow}.yaml`), path.join(workflowsDir, `${workflow}.yml`)];
  const file = candidates.find((candidate) => fs.existsSync(candidate));
  if (!file) throw new Error(`workflow ${workflow} is not in ${workflowsDir}`);
  const spec = parseYaml(fileText(file)) as { nodes?: { kind?: string; agent?: unknown; skill?: unknown; agents?: { agent?: unknown }[] }[] };
  const agents: WorkflowAgent[] = [];
  for (const node of spec.nodes ?? []) {
    if (node.kind !== "llm") continue;
    if (typeof node.skill === "string") {
      agents.push({ agent: node.skill, skill: true });
      continue;
    }
    if (typeof node.agent === "string") agents.push({ agent: node.agent, skill: false });
    for (const named of node.agents ?? []) if (typeof named.agent === "string") agents.push({ agent: named.agent, skill: false });
  }
  return { file, agents };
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

function blocksOf(projectDir: string): AuditBlock[] {
  const roots: { id: string; file: string }[] = [
    { id: "agents-md", file: path.join(projectDir, "AGENTS.md") },
    { id: "opencode-json", file: path.join(projectDir, "opencode.json") },
    ...memoryFiles(projectDir).map((file) => ({ id: `memory:${relativeTo(projectDir, file)}`, file })),
    ...agentFiles(projectDir).map((file) => ({ id: `agent:${path.basename(file, ".md")}`, file })),
    ...skillFiles(projectDir).map((file) => ({ id: `skill:${path.basename(path.dirname(file))}`, file })),
  ];
  return roots
    .filter(({ file }) => fs.existsSync(file) && fs.statSync(file).isFile())
    .map(({ id, file }) => {
      const chars = fileText(file).length;
      return { id, file, chars, tokens: charToTokens(chars), owner: ownerOf(relativeTo(projectDir, file)) };
    })
    .sort((a, b) => a.file.localeCompare(b.file));
}

function catalogueTokens(skills: string[]): number {
  return charToTokens(skills.map((file) => skillDescription(file).length).reduce((sum, length) => sum + length, 0));
}

function findingsOf(projectDir: string, workflowFile: string, agents: WorkflowAgent[]): AuditFinding[] {
  const findings: AuditFinding[] = [];
  const skills = skillFiles(projectDir);
  const catalogue = catalogueTokens(skills);

  const agentsMd = path.join(projectDir, "AGENTS.md");
  if (fs.existsSync(agentsMd)) {
    const text = fileText(agentsMd);
    findings.push({
      rule: "root-agents-md",
      file: agentsMd,
      detail: "The root AGENTS.md is loaded on every request: keep it stable, small and free of data that changes between runs.",
      severity: "info",
      estTokens: charToTokens(text.length),
    });
    const memory = memorySection(text);
    if (memory && !memory.last) {
      findings.push({
        rule: "memory-not-last",
        file: agentsMd,
        detail: `The memory block is not the last section; every section after it is invalidated on a memory write (${memory.chars} characters).`,
        severity: "warn",
        estTokens: charToTokens(memory.chars),
      });
    }
    if (memory && memory.chars > MEMORY_SIZE_LIMIT) {
      findings.push({
        rule: "memory-too-large",
        file: agentsMd,
        detail: `The memory block holds ${memory.chars} characters; keep the early prefix small and move history out of it.`,
        severity: "warn",
        estTokens: charToTokens(memory.chars),
      });
    }
  }

  for (const file of memoryFiles(projectDir)) {
    const chars = fileText(file).length;
    if (chars <= MEMORY_SIZE_LIMIT) continue;
    findings.push({
      rule: "memory-too-large",
      file,
      detail: `The memory file holds ${chars} characters; a large mutable memory block invalidates the cache on every write.`,
      severity: "warn",
      estTokens: charToTokens(chars),
    });
  }

  const opencode = path.join(projectDir, "opencode.json");
  if (fs.existsSync(opencode)) {
    try {
      const config = JSON.parse(fileText(opencode)) as { mcp?: Record<string, unknown> };
      for (const name of Object.keys(config.mcp ?? {})) {
        findings.push({
          rule: "mcp-server-frozen",
          file: opencode,
          detail: `MCP server "${name}" is declared: its tool schemas load before the first turn, so freeze the set and start it once.`,
          severity: "warn",
          estTokens: 0,
        });
      }
    } catch (error) {
      findings.push({
        rule: "opencode-config-unreadable",
        file: opencode,
        detail: `opencode.json cannot be parsed: ${error instanceof Error ? error.message : String(error)}`,
        severity: "warn",
        estTokens: 0,
      });
    }
  }

  const promoted = new Set(agents.filter((entry) => entry.skill).map((entry) => entry.agent));
  for (const file of agentFiles(projectDir)) {
    const name = path.basename(file, ".md");
    if (promoted.has(name)) continue;
    const permission = frontmatter(file).permission as { skill?: unknown } | undefined;
    const skill = permission?.skill;
    const denied = skill === "deny" || (skill !== null && typeof skill === "object" && (skill as Record<string, unknown>)["*"] === "deny");
    if (denied) continue;
    findings.push({
      rule: "skill-catalogue-unlocked",
      file,
      detail: `permission.skill has no "*": deny, so the whole installed skill catalogue loads on every request (${skills.length} skill descriptions).`,
      severity: "warn",
      estTokens: catalogue,
    });
  }

  for (const entry of agents) {
    if (entry.skill) continue;
    const installed = path.join(projectDir, ".opencode", "agents", `${entry.agent}.md`);
    if (fs.existsSync(installed)) continue;
    findings.push({
      rule: "agent-not-installed",
      file: workflowFile,
      detail: `The workflow names agent ${entry.agent}, but ${relativeTo(projectDir, installed)} does not exist in the project.`,
      severity: "warn",
      estTokens: 0,
    });
  }

  return findings;
}

/**
 * Measures what OpenCode loads on every request of one project for one workflow: the root files, the agent files,
 * the installed skill descriptions and the memory block. `owner` follows the path, so an `olko-` artifact stays a
 * marketplace file and every other file is project-local.
 */
export function auditOpenCode({ projectDir, workflow, workflowsDir }: { projectDir: string; workflow: string; workflowsDir: string }): Audit {
  const resolved = path.resolve(projectDir);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) throw new Error(`project folder ${resolved} does not exist`);
  const { file, agents } = workflowAgents(workflowsDir, workflow);
  const blocks = blocksOf(resolved);
  return {
    blocks,
    findings: findingsOf(resolved, file, agents),
    total: blocks.reduce((sum, block) => sum + block.tokens, 0),
    unmeasured: ["The base system prompt of the model", "The tool schemas of the enabled tools"],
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
  if (!project || !workflow) throw new Error("usage: opencode-audit.ts --project <dir> --workflow <name> [--workflows-dir <dir>]");
  const audit = auditOpenCode({ projectDir: project, workflow, workflowsDir: path.resolve(flag(args, "workflows-dir") ?? DEFAULT_WORKFLOWS_DIR) });
  console.log(JSON.stringify(audit));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
