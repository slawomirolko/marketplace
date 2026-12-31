import { a as expandWorkflowDir, w as require_dist } from "./workflows.mjs";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
// src/opencode-ledger.ts
var import_dist = require_dist();
var LEDGER_FILE = "opencode-steps.json";
var APPROVALS_FILE = "opencode-approvals.json";
var FACTORY_DIR = ".factory";
var defaultLedgerFile = (projectDir) => path.join(projectDir, FACTORY_DIR, LEDGER_FILE);
var defaultApprovalsFile = (projectDir) => path.join(projectDir, FACTORY_DIR, APPROVALS_FILE);
/** A missing file reads as an empty list; a file that is not JSON throws with its path. */
function readJson(file) {
	if (!fs.existsSync(file)) return null;
	try {
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch (error) {
		throw new Error(`${file} is not readable JSON: ${error instanceof Error ? error.message : String(error)}`);
	}
}
/** A file holds its list bare or under one key; an absent file is empty, a present file of another shape throws with its path. */
function listIn(value, key, file) {
	if (value === null) return [];
	if (Array.isArray(value)) return value;
	const nested = value && typeof value === "object" ? value[key] : void 0;
	if (Array.isArray(nested)) return nested;
	throw new Error(`${file} does not hold a ${key} list`);
}
function writeJson(file, value) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}
function ledgerEntries(ledger) {
	return listIn(readJson(ledger), "steps", ledger);
}
function approvalEntries(approvals) {
	return listIn(readJson(approvals), "approvals", approvals);
}
/** Writes or replaces the entry of one workflow step, so a re-recorded label keeps its place. */
function recordAuditStep({ ledger, workflow, step, audit, note }) {
	const entries = ledgerEntries(ledger);
	const entry = {
		workflow,
		step,
		fixedTokens: audit.fixedTokens,
		memoryTokens: audit.memoryTokens,
		onDemandTokens: audit.onDemandTokens,
		totalTokens: audit.total,
		blocks: audit.blocks.length,
		findings: audit.findings.length,
		recordedAt: (/* @__PURE__ */ new Date()).toISOString(),
		note: note ?? null
	};
	const index = entries.findIndex((candidate) => candidate.workflow === workflow && candidate.step === step);
	if (index >= 0) entries[index] = entry;
	else entries.push(entry);
	writeJson(ledger, { steps: entries });
	return entry;
}
function verdictOf(index, deltaTokens) {
	if (index === 0) return "first";
	if (deltaTokens < 0) return "improved";
	if (deltaTokens > 0) return "worse";
	return "unchanged";
}
/** The steps of one workflow in insertion order, each with its delta against the step before it. */
function readAuditLedger({ ledger, workflow }) {
	const steps = ledgerEntries(ledger).filter((entry) => entry.workflow === workflow);
	return steps.map((entry, index) => {
		const deltaTokens = index === 0 ? 0 : entry.totalTokens - steps[index - 1].totalTokens;
		return {
			...entry,
			deltaTokens,
			verdict: verdictOf(index, deltaTokens)
		};
	});
}
/** Appends one approved step; an approval that is already recorded is left as it is. */
function recordApproval({ approvals, workflow, step }) {
	const entries = approvalEntries(approvals);
	const recorded = entries.find((entry) => entry.workflow === workflow && entry.step === step);
	if (recorded) return recorded;
	const entry = {
		workflow,
		step,
		approvedAt: (/* @__PURE__ */ new Date()).toISOString()
	};
	writeJson(approvals, [...entries, entry]);
	return entry;
}
/** The approved step labels of one workflow. */
function readApprovalSteps({ approvals, workflow }) {
	return approvalEntries(approvals).filter((entry) => entry.workflow === workflow).map((entry) => entry.step);
}
// src/opencode-audit.ts
/** The repository's token estimate: one token per four characters, rounded up. */
var charToTokens = (chars) => Math.ceil(chars / 4);
var MEMORY_PLUGIN = "opencode-agent-memory";
var UNFROZEN_PLUGIN_VERSION = "0.2.0";
var MEMORY_SECTION_LIMIT = 2e3;
var MEMORY_BODY_LIMIT = 5e3;
var AGENTS_DIR = path.join(".opencode", "agents");
var SKILLS_DIR = path.join(".agents", "skills");
var MEMORY_DIR = path.join(".opencode", "memory");
var FRONTMATTER = /^---\n[\s\S]*?\n---\n?/;
var DEFAULT_WORKFLOWS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "workflows");
var fileText = (file) => fs.readFileSync(file, "utf8");
var isFile = (file) => fs.existsSync(file) && fs.statSync(file).isFile();
function relativeTo(projectDir, file) {
	return path.relative(projectDir, file).split(path.sep).join("/");
}
/** A marketplace artifact is an installed `olko-` skill or agent; every other file belongs to the project. */
function ownerOf(relative) {
	return relative.startsWith(".agents/skills/olko-") || relative.startsWith(".opencode/agents/olko-") ? "marketplace" : "project-local";
}
function topLevelMarkdown(directory, name) {
	const root = path.join(directory, name);
	if (!fs.existsSync(root)) return [];
	return fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith(".md")).map((entry) => path.join(root, entry.name)).sort();
}
function installedSkills(projectDir) {
	const root = path.join(projectDir, SKILLS_DIR);
	if (!fs.existsSync(root)) return [];
	return fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).flatMap((entry) => {
		const file = path.join(root, entry.name, "SKILL.md");
		return isFile(file) ? [{
			name: entry.name,
			file
		}] : [];
	}).sort((a, b) => a.name.localeCompare(b.name));
}
function memoryFiles(projectDir) {
	return topLevelMarkdown(projectDir, MEMORY_DIR);
}
var headerOf = (file) => fileText(file).replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---/)?.[1];
/** A line-based read of the top-level description for a header the YAML parser rejects. */
var descriptionOf = (header) => {
	const lines = header.split("\n");
	const start = lines.findIndex((line) => /^description\s*:/.test(line));
	if (start < 0) return "";
	const value = [lines[start].replace(/^description\s*:/, "")];
	for (const line of lines.slice(start + 1)) {
		if (!/^\s/.test(line)) break;
		value.push(line);
	}
	return value.join(" ").replace(/\s+/g, " ").trim();
};
/** Reads the frontmatter without failing on a malformed header: only the parsed keys, or the description. */
function frontmatter(file) {
	const header = headerOf(file);
	if (!header) return {};
	try {
		return (0, import_dist.parse)(header) ?? {};
	} catch {
		const description = descriptionOf(header);
		return description ? { description } : {};
	}
}
/** The loaded text of a markdown artifact: its frontmatter is metadata and never part of a prompt. */
function bodyOf(text) {
	return text.replace(/\r\n/g, "\n").replace(FRONTMATTER, "");
}
function skillDescription(file) {
	const description = frontmatter(file).description;
	return typeof description === "string" ? description.trim() : "";
}
function auditBlock(id, file, chars, layer, agents, onDemandChars, projectDir) {
	return {
		id,
		file,
		chars,
		tokens: charToTokens(chars),
		owner: ownerOf(relativeTo(projectDir, file)),
		layer,
		agents,
		onDemandChars
	};
}
var agentFile = (projectDir, agent) => path.join(projectDir, AGENTS_DIR, `${agent}.md`);
function pushUnique(list, value) {
	if (!list.includes(value)) list.push(value);
}
function workflowFile(workflowsDir, workflow) {
	const candidates = [`${workflow}.yaml`, `${workflow}.yml`].map((name) => path.join(workflowsDir, name));
	return candidates.find(isFile) ?? candidates[0];
}
/** The scope of the selected workflow, so a `group`, `subgraph` or `call` step contributes its llm nodes. */
function workflowScope(workflowsDir, workflow) {
	const expanded = expandWorkflowDir(workflowsDir).get(workflow);
	if (!expanded) throw new Error(`workflow ${workflow} is not in ${workflowsDir}`);
	const scope = {
		workflow,
		file: workflowFile(workflowsDir, workflow),
		agents: [],
		promoted: [],
		dynamic: []
	};
	for (const node of expanded.nodes) {
		if (node.agentsFrom) scope.dynamic.push(node.id);
		if (node.kind !== "llm") continue;
		for (const name of [
			node.skill,
			node.agent,
			...(node.agents ?? []).map((named) => named.agent)
		]) if (typeof name === "string") pushUnique(scope.agents, name);
		if (node.skill) pushUnique(scope.promoted, node.skill);
	}
	return scope;
}
/** The skills one installed agent loads: its whole catalogue unless `"*": deny` makes it load the allow list only. */
function skillLoad(file) {
	const skill = frontmatter(file).permission?.skill;
	if (skill === "deny") return {
		unlocked: false,
		allowed: []
	};
	if (skill !== null && typeof skill === "object" && !Array.isArray(skill)) {
		const entries = skill;
		if (entries["*"] === "deny") return {
			unlocked: false,
			allowed: Object.keys(entries).filter((name) => name !== "*" && entries[name] !== "deny")
		};
	}
	return {
		unlocked: true,
		allowed: []
	};
}
function projectRulesBlocks(projectDir) {
	const file = path.join(projectDir, "AGENTS.md");
	return isFile(file) ? [auditBlock("agents-md", file, fileText(file).length, "project-rules", [], 0, projectDir)] : [];
}
/** One catalogue block per skill the workflow agents load, with the agents that grant it and its body on demand. */
function catalogueBlocks(projectDir, scope) {
	const skills = installedSkills(projectDir);
	const loaders = /* @__PURE__ */ new Map();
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
	return [...loaders.entries()].sort((a, b) => a[0].localeCompare(b[0])).flatMap(([name, agents]) => {
		const skill = skills.find((candidate) => candidate.name === name);
		if (!skill) return [];
		return [auditBlock(`skill:${name}`, skill.file, skillDescription(skill.file).length, "skill-catalogue", agents.sort(), bodyOf(fileText(skill.file)).length, projectDir)];
	});
}
/** The prompt blocks: one per installed workflow agent and one per skill body a `skill:` step promotes. */
function agentPromptBlocks(projectDir, scope) {
	const blocks = [];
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
function memoryOwner(file) {
	const label = frontmatter(file).label;
	return typeof label === "string" && label.trim() ? label.trim() : path.basename(file, ".md");
}
function memoryBlocks(projectDir) {
	return memoryFiles(projectDir).map((file) => auditBlock(`memory:${memoryOwner(file)}`, file, fs.statSync(file).size, "memory", [], 0, projectDir)).sort((a, b) => a.id.localeCompare(b.id));
}
function pluginName(entry) {
	if (typeof entry === "string") return entry;
	const name = entry && typeof entry === "object" ? entry.package : void 0;
	return typeof name === "string" ? name : null;
}
function pluginVersion(name) {
	const at = name.lastIndexOf("@");
	return at > 0 ? {
		package: name.slice(0, at),
		version: name.slice(at + 1)
	} : {
		package: name,
		version: null
	};
}
/** `plugin` and `plugins` both hold a list of package names or `{ package, options }` entries. */
function memoryPluginOf(config) {
	return [config.plugin, config.plugins].flatMap((value) => Array.isArray(value) ? value : value === void 0 ? [] : [value]).map(pluginName).filter((name) => name !== null).find((name) => pluginVersion(name).package === MEMORY_PLUGIN) ?? null;
}
function mcpServerNames(config) {
	const mcp = config.mcp;
	if (!mcp || typeof mcp !== "object") return [];
	const nested = mcp.servers;
	return Object.keys(nested && typeof nested === "object" ? nested : mcp);
}
function readOpencodeConfig(file) {
	if (!isFile(file)) return {
		config: null,
		error: null
	};
	try {
		const raw = JSON.parse(fileText(file));
		return {
			config: {
				memoryPlugin: memoryPluginOf(raw),
				mcpServers: mcpServerNames(raw)
			},
			error: null
		};
	} catch (error) {
		return {
			config: null,
			error: error instanceof Error ? error.message : String(error)
		};
	}
}
/** The memory section of the root AGENTS.md: its length and whether another level-2 section follows it. */
function memorySection(text) {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	const start = lines.findIndex((line) => /^##\s+Memory\b/.test(line));
	if (start < 0) return null;
	let end = lines.length;
	for (let index = start + 1; index < lines.length; index += 1) if (/^##\s+/.test(lines[index])) {
		end = index;
		break;
	}
	return {
		chars: lines.slice(start, end).join("\n").length,
		last: end === lines.length
	};
}
function agentsMdFindings(projectDir) {
	const file = path.join(projectDir, "AGENTS.md");
	if (!isFile(file)) return [];
	const text = fileText(file);
	const findings = [{
		rule: "root-agents-md",
		file,
		detail: "The root AGENTS.md is loaded on every request: keep it stable, small and free of data that changes between runs.",
		severity: "info",
		estTokens: charToTokens(text.length)
	}];
	const memory = memorySection(text);
	if (memory && !memory.last) findings.push({
		rule: "memory-not-last",
		file,
		detail: `The memory block is not the last section; every section after it is invalidated on a memory write (${memory.chars} characters).`,
		severity: "warn",
		estTokens: charToTokens(memory.chars)
	});
	if (memory && memory.chars > MEMORY_SECTION_LIMIT) findings.push({
		rule: "memory-too-large",
		file,
		detail: `The memory block holds ${memory.chars} characters; keep the early prefix small and move history out of it.`,
		severity: "warn",
		estTokens: charToTokens(memory.chars)
	});
	return findings;
}
/** One finding per workflow agent whose permission loads the whole catalogue, counting the descriptions it loads. */
function catalogueFindings(projectDir, scope) {
	const skills = installedSkills(projectDir).filter((skill) => !scope.promoted.includes(skill.name));
	const catalogue = charToTokens(skills.reduce((sum, skill) => sum + skillDescription(skill.file).length, 0));
	const findings = [];
	for (const agent of scope.agents) {
		const file = agentFile(projectDir, agent);
		if (!isFile(file) || !skillLoad(file).unlocked) continue;
		findings.push({
			rule: "skill-catalogue-unlocked",
			file,
			detail: `permission.skill has no "*": deny, so the whole installed skill catalogue loads on every request (${skills.length} skill descriptions).`,
			severity: "warn",
			estTokens: catalogue
		});
	}
	return findings;
}
function agentFindings(projectDir, scope) {
	const findings = [];
	for (const agent of scope.agents) {
		if (scope.promoted.includes(agent)) continue;
		const file = agentFile(projectDir, agent);
		if (isFile(file)) continue;
		findings.push({
			rule: "agent-not-installed",
			file: scope.file,
			detail: `The workflow names agent ${agent}, but ${relativeTo(projectDir, file)} does not exist in the project.`,
			severity: "warn",
			estTokens: 0
		});
	}
	return findings;
}
function memoryLimit(file) {
	const limit = frontmatter(file).limit;
	const value = typeof limit === "number" ? limit : typeof limit === "string" ? Number(limit) : NaN;
	return Number.isFinite(value) && value > 0 ? value : MEMORY_BODY_LIMIT;
}
/** Memory findings follow the plugin: without it no memory file is injected, so none is reported. */
function memoryFindings(blocks, scope) {
	const findings = [];
	for (const block of blocks) {
		const body = bodyOf(fileText(block.file)).length;
		const limit = memoryLimit(block.file);
		if (body > limit) findings.push({
			rule: "memory-too-large",
			file: block.file,
			detail: `The memory file holds ${body} characters after its frontmatter, above the ${limit} the plugin loads; a large mutable block invalidates the cache on every write.`,
			severity: "warn",
			estTokens: charToTokens(body)
		});
		const owner = block.id.slice(7);
		if (!scope.agents.includes(owner)) findings.push({
			rule: "memory-outside-workflow",
			file: block.file,
			detail: `The memory block of ${owner} is injected on every request, but no step of ${scope.workflow} reaches that agent.`,
			severity: "warn",
			estTokens: block.tokens
		});
	}
	return findings;
}
function configFindings(file, config, error) {
	if (error !== null) return [{
		rule: "opencode-config-unreadable",
		file,
		detail: `opencode.json cannot be parsed: ${error}`,
		severity: "warn",
		estTokens: 0
	}];
	if (!config) return [];
	const findings = config.mcpServers.map((name) => ({
		rule: "mcp-server-frozen",
		file,
		detail: `MCP server "${name}" is declared: its tool schemas load before the first turn, so freeze the set and start it once.`,
		severity: "warn",
		estTokens: 0
	}));
	if (config.memoryPlugin !== null) {
		const version = pluginVersion(config.memoryPlugin).version;
		if (version === null || version === UNFROZEN_PLUGIN_VERSION) findings.push({
			rule: "memory-plugin-not-frozen",
			file,
			detail: `${config.memoryPlugin} renders the current date and last-modified time into the memory chunk, so that chunk and everything after it is never cached; pin ${MEMORY_PLUGIN}@0.3.1.`,
			severity: "warn",
			estTokens: 0
		});
	}
	return findings;
}
function unmeasuredFor(scope, memoryDeclared) {
	return [
		"The base system prompt of the model",
		"The tool schemas of the enabled tools",
		"The tool schemas of every enabled MCP server",
		"Where the provider breaks its prompt cache",
		...memoryDeclared ? ["The memory plugin preamble, its per-block wrapper, the line-number prefixes, the metadata and the global memory blocks in ~/.config/opencode/memory", "The memory plugin injection at system index 1, before the agent prompt"] : [],
		...scope.dynamic.map((id) => `The agents of the dynamic step ${id} (agentsFrom) are not measured`)
	];
}
function layerTokens(blocks, layers) {
	return blocks.filter((block) => layers.includes(block.layer)).reduce((sum, block) => sum + block.tokens, 0);
}
/**
* Measures what one request of the selected workflow loads: the project rules, the skills the workflow agents'
* permissions grant, the agent prompts and the bodies a `skill:` step promotes, and the memory blocks the declared
* plugin injects. A dynamic `agentsFrom` step is named in `unmeasured` instead of guessed.
*/
function auditOpenCode({ projectDir, workflow, workflowsDir }) {
	const resolved = path.resolve(projectDir);
	if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) throw new Error(`project folder ${resolved} does not exist`);
	const scope = workflowScope(workflowsDir, workflow);
	const configFile = path.join(resolved, "opencode.json");
	const { config, error } = readOpencodeConfig(configFile);
	const memoryDeclared = config?.memoryPlugin !== null && config !== null;
	const memory = memoryDeclared ? memoryBlocks(resolved) : [];
	const blocks = [
		...projectRulesBlocks(resolved),
		...catalogueBlocks(resolved, scope),
		...agentPromptBlocks(resolved, scope),
		...memory
	];
	const fixedTokens = layerTokens(blocks, [
		"project-rules",
		"skill-catalogue",
		"agent-prompt"
	]);
	const memoryTokens = layerTokens(blocks, ["memory"]);
	return {
		blocks,
		findings: [
			...agentsMdFindings(resolved),
			...catalogueFindings(resolved, scope),
			...agentFindings(resolved, scope),
			...configFindings(configFile, config, error),
			...memoryDeclared ? memoryFindings(memory, scope) : []
		],
		total: fixedTokens + memoryTokens,
		fixedTokens,
		memoryTokens,
		onDemandTokens: charToTokens(blocks.reduce((sum, block) => sum + block.onDemandChars, 0)),
		unmeasured: unmeasuredFor(scope, memoryDeclared)
	};
}
/** The saving between two audits: rounded percent, and improved only when the run saved tokens. */
function compareAudits(before, after) {
	const savedTokens = before.total - after.total;
	const savedPercent = before.total === 0 ? 0 : Math.round(savedTokens / before.total * 100);
	return {
		beforeTokens: before.total,
		afterTokens: after.total,
		savedTokens,
		savedPercent,
		improved: savedTokens > 0
	};
}
function flag(args, name) {
	const index = args.indexOf(`--${name}`);
	return index >= 0 ? args[index + 1] : void 0;
}
function recordStep(args, projectDir, workflow, audit) {
	const step = flag(args, "step");
	if (step === void 0) return;
	if (!args.includes("--approved")) throw new Error(`the step ${step} needs --approved: a recorded step is a change the user has seen and accepted`);
	const ledger = path.resolve(flag(args, "ledger") ?? defaultLedgerFile(projectDir));
	const note = flag(args, "note");
	recordAuditStep({
		ledger,
		workflow,
		step,
		audit,
		...note === void 0 ? {} : { note }
	});
	recordApproval({
		approvals: defaultApprovalsFile(projectDir),
		workflow,
		step
	});
}
function main(args) {
	const compareIndex = args.indexOf("--compare");
	if (compareIndex >= 0) {
		const beforeFile = args[compareIndex + 1];
		const afterFile = args[compareIndex + 2];
		if (!beforeFile || !afterFile) throw new Error("usage: opencode-audit.ts --compare <before.json> <after.json>");
		const before = JSON.parse(fs.readFileSync(beforeFile, "utf8"));
		const after = JSON.parse(fs.readFileSync(afterFile, "utf8"));
		console.log(JSON.stringify(compareAudits(before, after)));
		return;
	}
	const project = flag(args, "project");
	const workflow = flag(args, "workflow");
	if (!project || !workflow) throw new Error("usage: opencode-audit.ts --project <dir> --workflow <name> [--workflows-dir <dir>] [--step <label> --approved [--ledger <file>] [--note <text>]]");
	if (flag(args, "step") !== void 0 && !args.includes("--approved")) throw new Error(`the step ${flag(args, "step")} needs --approved: a recorded step is a change the user has seen and accepted`);
	const projectDir = path.resolve(project);
	const audit = auditOpenCode({
		projectDir,
		workflow,
		workflowsDir: path.resolve(flag(args, "workflows-dir") ?? DEFAULT_WORKFLOWS_DIR)
	});
	console.log(JSON.stringify(audit));
	recordStep(args, projectDir, workflow, audit);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) try {
	main(process.argv.slice(2));
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
}
export { defaultLedgerFile as a, recordApproval as c, defaultApprovalsFile as i, charToTokens as n, readApprovalSteps as o, compareAudits as r, readAuditLedger as s, auditOpenCode as t };
