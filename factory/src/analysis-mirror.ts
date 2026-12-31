import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import type { StepAudit } from "./cache-analysis-types.ts";

const MEMORY_PACKAGE = "opencode-agent-memory";
const MEMORY_PIN = "0.3.1";

export const mcpEntries = (mirrorDir: string): [string, unknown][] => {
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
};

const skillCatalogue = (audit: StepAudit): Map<string, string[]> => {
  const granted = new Map<string, string[]>();
  for (const block of audit.blocks) {
    if (block.layer !== "skill-catalogue") continue;
    const skill = block.id.replace(/^skill:/, "");
    for (const agent of block.agents ?? []) granted.set(agent, [...(granted.get(agent) ?? []), skill]);
  }
  return granted;
};

const workflowAgents = (audit: StepAudit): string[] => {
  const agents = new Set<string>();
  for (const block of audit.blocks) {
    if (block.layer === "memory") continue;
    for (const agent of block.agents ?? []) agents.add(agent);
  }
  return [...agents].sort();
};

export const splitHeader = (text: string): { fields: Record<string, unknown>; body: string } | null => {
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
};

const writeHeader = (file: string, fields: Record<string, unknown>, body: string): void => {
  fs.writeFileSync(file, `---\n${stringifyYaml(fields)}---\n${body}`);
};

const rewriteAgentPermissions = (
  mirrorDir: string,
  audit: StepAudit,
  rewrite: (permission: Record<string, unknown>, body: string) => boolean,
): { changed: string[]; note: string } => {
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
};

const rewriteAgentSkills = (file: string, skills: readonly string[]): void => {
  const parsed = splitHeader(fs.readFileSync(file, "utf8"));
  if (!parsed) return;
  const permission = parsed.fields.permission && typeof parsed.fields.permission === "object" && !Array.isArray(parsed.fields.permission)
    ? { ...(parsed.fields.permission as Record<string, unknown>) }
    : {};
  permission.skill = Object.fromEntries([["*", "deny"], ...skills.map((skill) => [skill, "allow"])]);
  parsed.fields.permission = permission;
  writeHeader(file, parsed.fields, parsed.body);
};

const compactDescription = (description: string): string => {
  const normalized = description.replace(/\s+/g, " ").trim();
  const first = normalized.match(/^(.+?[.!?])(?:\s|$)/)?.[1]?.trim() ?? normalized;
  return first.length > 0 && first.length < normalized.length ? first : normalized;
};

const compactSkillDescriptions = (mirrorDir: string, audit: StepAudit): { changed: string[]; note: string } => {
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
};

const denySkillCatalogue = (mirrorDir: string, audit: StepAudit): { note: string } => {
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
};

const usesBuiltinTools = (body: string): boolean =>
  /\b(?:session_rename|session_move|worktree_create|worktree_list|worktree_remove|list_mcp_resources|read_mcp_resource|opencode_models)\b/.test(body) || body.includes("tools.opencode.");

const scopeBuiltinTools = (mirrorDir: string, audit: StepAudit): { note: string } => {
  const result = rewriteAgentPermissions(mirrorDir, audit, (permission, body) => {
    if (usesBuiltinTools(body)) return false;
    if (permission["opencode_*"] === "deny") return false;
    permission["opencode_*"] = "deny";
    return true;
  });
  if (result.changed.length === 0) return { note: "no workflow agent permission was rewritten for the built-in OpenCode tools." };
  return { note: `denied the unused opencode_* built-in tools in ${result.changed.join(", ")}.` };
};

const scopeMcpTools = (mirrorDir: string, audit: StepAudit): { note: string } => {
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
};

const memoryEntry = (entry: unknown): unknown => {
  const name = typeof entry === "string" ? entry : (entry as { package?: unknown } | null)?.package;
  if (typeof name !== "string" || !name.startsWith(MEMORY_PACKAGE)) return entry;
  return `${MEMORY_PACKAGE}@${MEMORY_PIN}`;
};

const pinMemoryPlugin = (mirrorDir: string): { note: string } => {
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
};

const removeMcp = (mirrorDir: string): { note: string } => {
  const file = path.join(mirrorDir, "opencode.json");
  if (!fs.existsSync(file)) return { note: "the mirror has no opencode.json, so no MCP server is declared." };
  const config = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  delete config.mcp;
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  return { note: "removed mcp from the mirror opencode.json; its plugins and stub provider stay." };
};

const scopeMemory = (mirrorDir: string, audit: StepAudit): { note: string } => {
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
};

export const applyStep = (stepId: string, mirrorDir: string, audit: StepAudit): { note: string } => {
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
};
