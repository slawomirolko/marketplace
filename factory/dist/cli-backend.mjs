import { St as writeFileAtomic, T as mustache, d as evaluateWhen, f as readPath, ft as FACTORY_DIR, gt as loadHomeEnv, ht as homeDataDir, m as withEach, n as workflowLabel, r as workflowOf, t as loadedWorkflows, w as require_dist, x as validate } from "./workflows.mjs";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
// src/home-env.ts
/**
* Device settings from the factory home's .env. Every entry module imports this module first:
* ES modules run in import order, so modules that read process.env when they load see these values.
*/
var homeEnv = {
	file: path.join(homeDataDir(), ".env"),
	loaded: loadHomeEnv()
};
/** One line for the start-up log: setting names only, never their values. */
function homeEnvNote() {
	return homeEnv.loaded.length ? `factory settings from ${homeEnv.file}: ${homeEnv.loaded.join(", ")}` : null;
}
// src/config.ts
var import_dist = require_dist();
var DEFAULT_MEMORY_LAYER = "olko-memory-layer";
var DEFAULT_PROJECTS = {
	markers: [
		".agents/skill-config.md",
		".agents/skills",
		".opencode/agents",
		".claude/skills",
		".claude/agents"
	],
	maxDepth: 3,
	statusWorkflow: "olko-project-status",
	mergeWorkflow: "olko-marketplace-merge"
};
/** Project discovery settings from a parsed config file, with defaults. */
function projectsOf(raw) {
	return {
		...DEFAULT_PROJECTS,
		...raw?.projects ?? {}
	};
}
/** FACTORY_STATUS_CLI names the CLI backend of the status workflow on this device; it replaces projects.statusBackend. */
function withStatusCli(projects, cli = process.env.FACTORY_STATUS_CLI) {
	if (!cli) return projects;
	if (cli !== "claude" && cli !== "opencode") throw new Error("FACTORY_STATUS_CLI must be claude or opencode");
	return {
		...projects,
		statusBackend: {
			kind: "cli",
			cli
		}
	};
}
/** The marketplace skill that gives an agent persistent memory, from a parsed config file. */
function memoryLayerOf(raw) {
	return raw?.memoryLayer ?? "olko-memory-layer";
}
function configFile() {
	return process.env.FACTORY_CONFIG ?? path.join(FACTORY_DIR, "config", "factory.yaml");
}
function loadFactoryConfig(file = configFile()) {
	const raw = (0, import_dist.parse)(fs.readFileSync(file, "utf8"));
	const result = validate("factory-config", raw);
	if (!result.valid) throw new Error(`${file}: ${result.errors.join("; ")}`);
	return {
		roles: raw.roles,
		budget: {
			maxCostUsd: raw.budget.maxCostUsd,
			infoRatio: raw.budget.infoRatio ?? .5,
			pauseRatio: raw.budget.pauseRatio ?? .8
		},
		switches: raw.switches ?? {},
		memoryLayer: memoryLayerOf(raw),
		projects: withStatusCli(projectsOf(raw)),
		watches: (raw.watches ?? []).map((watch) => ({
			...watch,
			stableChecks: watch.stableChecks ?? 2,
			skipWhen: watch.skipWhen ?? []
		})),
		...raw.supervisor ? { supervisor: raw.supervisor } : {}
	};
}
// src/errors.ts
/** The message of a thrown value, which need not be an Error. */
function errorMessage(error) {
	return error instanceof Error ? error.message : String(error);
}
// src/models.ts
/** The model ids the factory knows by name: the short aliases a harness accepts and the default tier models. */
var HAIKU_MODEL = "claude-haiku-5-5";
var SONNET_MODEL = "claude-sonnet-5-5";
var OPUS_MODEL = "claude-opus-5-5";
/** The short model names and the full model id each one stands for. */
var MODEL_ALIASES = {
	haiku: HAIKU_MODEL,
	sonnet: SONNET_MODEL,
	opus: OPUS_MODEL
};
/** The proposed model of every tier for a real backend; the user can change each one at confirmation. */
var DEFAULT_TIER_MODELS = {
	low: HAIKU_MODEL,
	medium: HAIKU_MODEL,
	high: HAIKU_MODEL
};
/** The model names of the fake backend, one per tier. */
var FAKE_TIER_MODELS = {
	low: "fake-low",
	medium: "fake-medium",
	high: "fake-high"
};
// src/prices.ts
/** USD per million tokens, from https://platform.claude.com/docs/en/about-claude/pricing (read 2026-11-10); opencode/deepseek-v4.1-flash-free is OpenCode's free model (cost 0). */
var PER_MTOK = {
	[HAIKU_MODEL]: {
		input: .1,
		output: .5,
		cacheRead: .01,
		longContext: {
			overTokens: 1e5,
			input: .5,
			output: 2.5,
			cacheRead: .05
		}
	},
	[SONNET_MODEL]: {
		input: 2,
		output: 10,
		cacheRead: .1
	},
	[OPUS_MODEL]: {
		input: 4,
		output: 20,
		cacheRead: .2
	},
	"opencode/deepseek-v4.1-flash-free": {
		input: 0,
		output: 0,
		cacheRead: 0
	}
};
var CACHE_WRITE_5M = 1.25;
var CACHE_WRITE_1H = 2;
function canonicalModel(model) {
	if (!model) return null;
	const bare = String(model).replace(/^anthropic\//, "");
	return MODEL_ALIASES[bare] ?? bare;
}
function priceUsage(model, tokens, cacheWriteTtlKnown) {
	const canonical = canonicalModel(model);
	const base = canonical === null ? void 0 : PER_MTOK[canonical];
	if (!base) return {
		costUsd: null,
		costSource: "unknown"
	};
	if (tokens.input == null || tokens.output == null) return {
		costUsd: null,
		costSource: "unknown"
	};
	const promptTokens = tokens.input + (tokens.cacheRead ?? 0) + (tokens.cacheWrite5m ?? 0) + (tokens.cacheWrite1h ?? 0);
	const price = base.longContext && promptTokens > base.longContext.overTokens ? base.longContext : base;
	const cost = tokens.input * price.input + tokens.output * price.output + (tokens.cacheRead ?? 0) * price.cacheRead + (tokens.cacheWrite5m ?? 0) * price.input * CACHE_WRITE_5M + (tokens.cacheWrite1h ?? 0) * price.input * CACHE_WRITE_1H;
	const hasUntimedWrites = !cacheWriteTtlKnown && (tokens.cacheWrite5m ?? 0) > 0;
	return {
		costUsd: cost / 1e6,
		costSource: hasUntimedWrites ? "estimated" : "measured"
	};
}
// src/ledger-entries.ts
/** Prices per million tokens for the fake backend only: fixed test numbers that make fake runs cost something, not real model prices. */
var FAKE_PRICE_PER_MTOK = {
	low: {
		input: .8,
		output: 4
	},
	medium: {
		input: 3,
		output: 15
	},
	high: {
		input: 15,
		output: 75
	}
};
/** A fake model turn: token counts that grow with the turn and the agent, priced with the fake prices. */
function fakeModelTurn(tier, turn, agentIndex = 0) {
	const inputTokens = 3e3 + turn * 1500 + agentIndex * 700;
	const outputTokens = 300 + turn * 50;
	const price = FAKE_PRICE_PER_MTOK[tier];
	return {
		inputTokens,
		outputTokens,
		costUsd: (inputTokens * price.input + outputTokens * price.output) / 1e6
	};
}
/** The ledger entry of a delegate agent's reply, priced from the usage the client reported. */
function delegateEntry(work, output, usage) {
	const inputTokens = Number.isInteger(usage.inputTokens) ? usage.inputTokens : void 0;
	const outputTokens = Number.isInteger(usage.outputTokens) ? usage.outputTokens : void 0;
	const hasSplit = inputTokens !== void 0 && outputTokens !== void 0;
	const tokens = {
		input: hasSplit ? inputTokens : null,
		output: hasSplit ? outputTokens : null,
		cacheRead: usage.cacheReadTokens ?? 0,
		cacheWrite5m: usage.cacheWriteTokens ?? 0,
		cacheWrite1h: 0
	};
	const priced = hasSplit ? priceUsage(usage.model ?? work.model, tokens, false) : { costUsd: null };
	return {
		nodePath: work.nodePath,
		agentId: work.agentId,
		kind: "llm",
		tier: work.tier,
		model: usage.model ?? work.model,
		backend: "delegate",
		turn: 1,
		inputTokens: tokens.input,
		outputTokens: tokens.output,
		cacheReadTokens: tokens.cacheRead,
		cacheWrite5mTokens: tokens.cacheWrite5m,
		cacheWrite1hTokens: 0,
		totalTokens: usage.totalTokens ?? null,
		childSessionId: usage.childSessionId ?? null,
		costUsd: priced.costUsd,
		costSource: hasSplit ? "reported" : "unknown",
		outputPreview: String(output ?? "").slice(0, 200),
		agentName: work.agentName ?? null
	};
}
/** One ledger entry per model a CLI agent used, priced from the CLI's token counts. */
function cliEntries(result, context) {
	return (result.usageByModel ?? []).map((usage) => {
		const priced = priceUsage(usage.model, usage.tokens, usage.cacheWriteTtlKnown);
		return {
			nodePath: context.nodePath,
			agentId: context.agentId,
			kind: "llm",
			tier: context.tier,
			model: usage.model,
			requestedModel: context.requestedModel,
			backend: `cli:${context.cli}`,
			turn: 1,
			harnessTurns: result.turns,
			inputTokens: usage.tokens.input,
			outputTokens: usage.tokens.output,
			cacheReadTokens: usage.tokens.cacheRead,
			cacheWrite5mTokens: usage.tokens.cacheWrite5m,
			cacheWrite1hTokens: usage.tokens.cacheWrite1h,
			costUsd: priced.costUsd,
			costSource: priced.costSource,
			harnessCostUsd: usage.harnessCostUsd,
			durationMs: result.durationMs,
			outputPreview: String(result.text ?? "").slice(0, 200),
			output: context.keepOutput ? result.text ?? null : null,
			agentName: context.agentName
		};
	});
}
// src/marketplace-agents.ts
/** The alphabet of agent and skill names; a name is also a file name and a CLI argument. */
var AGENT_NAME = /^[a-z0-9-]+$/;
function marketplaceDir() {
	return process.env.FACTORY_MARKETPLACE_DIR ?? path.join(FACTORY_DIR, "..");
}
function readFrontmatter(file) {
	const match = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
	if (!match?.[1] || match[2] === void 0) throw new Error(`${file}: no frontmatter`);
	return {
		front: (0, import_dist.parse)(match[1]),
		raw: match[1],
		body: match[2].trim()
	};
}
function findSkill(name) {
	const root = path.join(marketplaceDir(), "skills");
	if (!fs.existsSync(root)) return void 0;
	for (const category of fs.readdirSync(root)) {
		const file = path.join(root, category, name, "SKILL.md");
		if (fs.existsSync(file)) return file;
	}
	const plugins = path.join(marketplaceDir(), "plugins");
	if (!fs.existsSync(plugins)) return void 0;
	return fs.readdirSync(plugins).map((p) => path.join(plugins, p, "skills", name, "SKILL.md")).find((f) => fs.existsSync(f));
}
function findPluginAgent(name) {
	const plugins = path.join(marketplaceDir(), "plugins");
	if (!fs.existsSync(plugins)) return void 0;
	return fs.readdirSync(plugins).map((p) => path.join(plugins, p, "agents", `${name}.md`)).find((f) => fs.existsSync(f));
}
function findPluginSkill(ref, pluginRoot) {
	const [plugin, skill] = ref.includes(":") ? ref.split(":", 2) : [path.basename(pluginRoot), ref];
	const file = path.join(marketplaceDir(), "plugins", plugin, "skills", skill, "SKILL.md");
	return fs.existsSync(file) ? file : findSkill(skill);
}
function withPluginRoot(text, pluginRoot) {
	return pluginRoot ? text.split("${CLAUDE_PLUGIN_ROOT}").join(pluginRoot) : text;
}
function declaredSkills(name, front) {
	const allowed = Object.entries(front.permission?.skill ?? {}).filter(([skill, rule]) => skill !== "*" && rule === "allow").map(([skill]) => skill);
	const manifest = path.join(marketplaceDir(), "agents", "opencode", "index.json");
	const listed = fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, "utf8")).agents.find((a) => a.name === name)?.skills ?? [] : [];
	return [.../* @__PURE__ */ new Set([...allowed, ...listed])];
}
function skillsSection(skills, missing, pluginRoot) {
	const root = pluginRoot ? `\n\nCLAUDE_PLUGIN_ROOT is ${pluginRoot}; use that path wherever a skill or these instructions write \${CLAUDE_PLUGIN_ROOT}.` : "";
	if (!skills.length && !missing.length) return root;
	const lines = skills.map((s) => `- ${s.name}: ${s.file}`);
	const absent = missing.length ? `\nNot in the marketplace, so not available in this run: ${missing.join(", ")}.` : "";
	return `${root}\n\nSkills: when these instructions load a skill or say a skill is preloaded, read its SKILL.md from the marketplace path below and follow it, not through the Skill tool and not from an installed copy. Files a skill names are next to its SKILL.md.\n${lines.join("\n")}${absent}`;
}
/** The skills found in the marketplace for the given names, and the names that were not found. */
function resolveSkills(names, find) {
	const skills = names.flatMap((name) => {
		const found = find(name);
		return found ? [{
			name,
			file: found
		}] : [];
	});
	return {
		skills,
		missing: names.filter((name) => !skills.some((skill) => skill.name === name))
	};
}
function readMarketplaceAgent(name) {
	if (!AGENT_NAME.test(name)) throw new Error(`invalid agent name ${name}`);
	const file = path.join(marketplaceDir(), "agents", "opencode", `${name}.md`);
	if (fs.existsSync(file)) {
		const { front, raw, body } = readFrontmatter(file);
		const { skills, missing } = resolveSkills(declaredSkills(name, front), findSkill);
		return {
			name,
			description: front.description ?? name,
			prompt: body + skillsSection(skills, missing),
			file,
			frontmatter: raw,
			skills,
			dirs: skills.map((s) => path.dirname(s.file))
		};
	}
	const pluginFile = findPluginAgent(name);
	if (pluginFile) {
		const pluginRoot = path.dirname(path.dirname(pluginFile));
		const { front, raw, body } = readFrontmatter(pluginFile);
		const { skills, missing } = resolveSkills(front.skills ?? [], (ref) => findPluginSkill(ref, pluginRoot));
		return {
			name,
			description: front.description ?? name,
			prompt: withPluginRoot(body, pluginRoot) + skillsSection(skills, missing, pluginRoot),
			file: pluginFile,
			frontmatter: raw,
			skills,
			dirs: [pluginRoot, ...skills.map((s) => path.dirname(s.file))],
			pluginRoot
		};
	}
	const skillFile = findSkill(name);
	if (!skillFile) throw new Error(`agent or skill ${name} is not in the marketplace (${file})`);
	const skillDir = path.dirname(skillFile);
	const pluginRoot = path.basename(path.dirname(path.dirname(path.dirname(skillDir)))) === "plugins" ? path.dirname(path.dirname(skillDir)) : void 0;
	const { front, body } = readFrontmatter(skillFile);
	const prompt = `Follow the skill ${name} below for the task in the user message. The skill directory is ${skillDir}; read the files it names from there.\n\n${withPluginRoot(body, pluginRoot)}${skillsSection([], [], pluginRoot)}`;
	return {
		name,
		description: front.description ?? name,
		prompt,
		file: skillFile,
		frontmatter: "",
		skills: [],
		dirs: pluginRoot ? [pluginRoot, skillDir] : [skillDir],
		skillDir,
		...pluginRoot ? { pluginRoot } : {}
	};
}
/** The permission that lets an agent ask the user itself: OpenCode `question: allow` or a Claude Code `AskUserQuestion` tool. */
function askPermission(frontmatter) {
	if (!frontmatter) return null;
	const front = (0, import_dist.parse)(frontmatter);
	if (front.permission?.question === "allow") return "question: allow";
	return (Array.isArray(front.tools) ? front.tools.map(String) : String(front.tools ?? "").split(",").map((t) => t.trim())).includes("AskUserQuestion") ? "AskUserQuestion tool" : null;
}
function skillDescription(file) {
	try {
		return String(readFrontmatter(file).front.description ?? "").replace(/\s+/g, " ").trim();
	} catch {
		return "";
	}
}
function skillScripts(skill, skillFile) {
	const dir = path.join(path.dirname(skillFile), "scripts");
	if (!fs.existsSync(dir)) return [];
	return fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile() && !/\.tests?\.[a-z0-9]+$/i.test(entry.name)).map((entry) => ({
		skill,
		name: entry.name,
		path: path.join(dir, entry.name)
	})).sort((a, b) => a.name.localeCompare(b.name));
}
function describeAgent(name, memoryLayer = DEFAULT_MEMORY_LAYER) {
	let agent;
	try {
		agent = readMarketplaceAgent(name);
	} catch {
		return null;
	}
	const root = marketplaceDir();
	const rel = (f) => path.relative(root, f).split(path.sep).join("/");
	const kind = agent.skillDir ? "skill" : agent.pluginRoot ? "plugin-agent" : "agent";
	const declared = kind === "skill" ? [] : agent.skills;
	const scripts = kind === "skill" ? skillScripts(name, agent.file) : declared.flatMap((s) => skillScripts(s.name, s.file));
	const fromPrompt = agent.prompt.match(/Not in the marketplace, so not available in this run: ([^\n]+)\./)?.[1]?.split(", ") ?? [];
	return {
		name,
		kind,
		description: String(agent.description).replace(/\s+/g, " ").trim(),
		file: rel(agent.file),
		skills: declared.map((s) => ({
			name: s.name,
			description: skillDescription(s.file),
			file: rel(s.file)
		})),
		scripts: scripts.map((s) => ({
			skill: s.skill,
			name: s.name,
			file: rel(s.path)
		})),
		missing: fromPrompt,
		asks: askPermission(agent.frontmatter),
		memoryLayer: kind !== "skill" && [...declared.map((s) => s.name), ...fromPrompt].includes(memoryLayer)
	};
}
/** The neutral definition of an agent: the given definition after a name check, or the marketplace agent of that name. */
function agentDefinition(agent) {
	if (typeof agent !== "string") {
		if (!AGENT_NAME.test(agent.name)) throw new Error(`invalid agent name ${agent.name}`);
		return agent;
	}
	return readMarketplaceAgent(agent);
}
// src/model-settings.ts
/** Every tier the factory maps to a model. */
var TIERS = [
	"low",
	"medium",
	"high"
];
/** The device settings file, next to the project registry in the factory home, never in a repository. */
function modelsFile() {
	return process.env.FACTORY_MODELS_FILE ?? path.join(homeDataDir(), "models.json");
}
var MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:@/+-]*$/;
/** The known tiers with a model id, ignoring anything else; a bad id is dropped for a read and refused for a write. */
function pickModels(raw, strict) {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const kept = {};
	for (const tier of TIERS) {
		const value = raw[tier];
		if (typeof value !== "string" || !value.trim()) continue;
		const model = value.trim();
		if (!MODEL_ID.test(model)) {
			if (strict) throw new Error(`${tier} is not a model id: ${JSON.stringify(model)}`);
			continue;
		}
		kept[tier] = model;
	}
	return kept;
}
/** `low=provider/model,high=provider/model`: a device setting for a machine whose CLI lists other models. */
function parseTierModelsEnv(value) {
	if (!value) return {};
	const raw = {};
	for (const part of value.split(",").map((item) => item.trim()).filter(Boolean)) {
		const at = part.indexOf("=");
		if (at <= 0) continue;
		raw[part.slice(0, at).trim()] = part.slice(at + 1).trim();
	}
	return pickModels(raw, false);
}
/** The tiers set for this device: `models.json` in the factory home, overridden by `FACTORY_TIER_MODELS`. Never throws: a broken file must not stop a run. */
function readTierModels(file = modelsFile()) {
	const fromEnv = parseTierModelsEnv(process.env.FACTORY_TIER_MODELS);
	try {
		return {
			...pickModels(JSON.parse(fs.readFileSync(file, "utf8"))?.tiers, false),
			...fromEnv
		};
	} catch {
		return fromEnv;
	}
}
/** Stores the tiers of this device and returns what was kept; an unknown tier or a bad model id is refused. */
function saveTierModels(tiers, file = modelsFile()) {
	if (!tiers || typeof tiers !== "object" || Array.isArray(tiers)) throw new Error("tiers must be an object with low, medium and high");
	const kept = pickModels(tiers, true);
	writeFileAtomic(file, `${JSON.stringify({
		schemaVersion: 1,
		tiers: kept
	}, null, 2)}\n`);
	return kept;
}
/** The model of every tier: the given defaults with the device settings on top. */
function tierModels(base = DEFAULT_TIER_MODELS, file = modelsFile()) {
	return {
		...base,
		...readTierModels(file)
	};
}
// src/questions.ts
var SCHEMA = `
create table if not exists questions (
  run_id text not null,
  question_id text not null,
  node text,
  asked_by text,
  text text not null,
  allowed text,
  asked_at text not null,
  answer text,
  answered_at text,
  primary key (run_id, question_id)
)`;
function storedAskedBy(askedBy) {
	if (askedBy.length === 0) return null;
	return askedBy.length === 1 ? askedBy[0] : JSON.stringify(askedBy);
}
function readAskedBy(stored) {
	if (stored === null) return [];
	return stored.startsWith("[") ? JSON.parse(stored) : [stored];
}
function questionsFile(dataDir) {
	return path.join(dataDir, "questions.sqlite");
}
function withStore(dataDir, use) {
	const db = new DatabaseSync(questionsFile(dataDir));
	try {
		db.exec("pragma busy_timeout = 5000; pragma journal_mode = wal;");
		db.exec(SCHEMA);
		return use(db);
	} finally {
		db.close();
	}
}
/** Stores a question when it is asked; asking it again after a restart keeps the first record. */
function recordQuestion(dataDir, question) {
	withStore(dataDir, (db) => {
		db.prepare("insert or ignore into questions (run_id, question_id, node, asked_by, text, allowed, asked_at) values (?, ?, ?, ?, ?, ?, ?)").run(question.runId, question.questionId, question.node, storedAskedBy(question.askedBy), question.text, question.allowed ? JSON.stringify(question.allowed) : null, question.askedAt);
	});
}
function recordAnswer(dataDir, runId, questionId, answer, answeredAt) {
	withStore(dataDir, (db) => {
		db.prepare("update questions set answer = ?, answered_at = ? where run_id = ? and question_id = ? and answer is null").run(answer, answeredAt, runId, questionId);
	});
}
function readQuestions(dataDir, runId) {
	const file = questionsFile(dataDir);
	if (!fs.existsSync(file)) return [];
	const db = new DatabaseSync(file, { readOnly: true });
	try {
		db.exec("pragma busy_timeout = 5000;");
		return db.prepare("select * from questions where run_id = ? order by asked_at, rowid").all(runId).map((r) => ({
			runId: r.run_id,
			questionId: r.question_id,
			node: r.node,
			askedBy: readAskedBy(r.asked_by),
			text: r.text,
			allowed: r.allowed ? JSON.parse(r.allowed) : null,
			askedAt: r.asked_at,
			answer: r.answer,
			answeredAt: r.answered_at
		}));
	} finally {
		db.close();
	}
}
// src/run-config.ts
/** The confirmed configuration of a run; a run has none before factory_confirm. */
function configOf(run) {
	if (!run.config) throw new Error(`run ${run.runId} is not confirmed`);
	return run.config;
}
// src/run-summary.ts
var SUPERVISOR_PATH = "@supervisor";
var NODE_END = /* @__PURE__ */ new Set([
	"node_completed",
	"node_skipped",
	"node_failed"
]);
var RUN_END = /* @__PURE__ */ new Set([
	"run_completed",
	"run_failed",
	"run_cancelled",
	"budget_exceeded"
]);
function ms(at) {
	return Date.parse(at);
}
function round$1(value, digits = 6) {
	const factor = 10 ** digits;
	return Math.round(value * factor) / factor;
}
function text(value) {
	return typeof value === "string" ? value : value === void 0 || value === null ? "" : JSON.stringify(value);
}
function backendLabel(run) {
	const backend = run.config?.backend;
	if (!backend) return null;
	return backend.kind === "cli" && backend.cli ? `cli:${backend.cli}` : backend.kind;
}
function kindOf(records) {
	const kinds = new Set(records.map((r) => r.kind));
	if (kinds.size === 0) return "none";
	if (kinds.size > 1) return "mixed";
	return records[0]?.kind ?? "none";
}
function single(values) {
	const set = new Set(values.filter((v) => typeof v === "string"));
	if (set.size === 0) return null;
	return set.size === 1 ? [...set][0] ?? null : "mixed";
}
function nodeWallTimes(events) {
	const open = /* @__PURE__ */ new Map();
	const wall = /* @__PURE__ */ new Map();
	for (const event of events) {
		const node = typeof event.node === "string" ? event.node : void 0;
		if (!node) continue;
		if (event.type === "node_started") open.set(node, ms(event.at));
		if (NODE_END.has(event.type) && open.has(node)) {
			wall.set(node, (wall.get(node) ?? 0) + Math.max(0, ms(event.at) - (open.get(node) ?? 0)));
			open.delete(node);
		}
	}
	return wall;
}
function questionWaits(events) {
	const asked = [];
	const answered = /* @__PURE__ */ new Map();
	for (const event of events) {
		if (event.type === "needs_input" && typeof event.questionId === "string") asked.push({
			questionId: event.questionId,
			node: typeof event.node === "string" ? event.node : null,
			at: ms(event.at)
		});
		if (event.type === "run_resumed" && typeof event.questionId === "string") answered.set(event.questionId, ms(event.at));
	}
	return asked.map((q) => {
		const at = answered.get(q.questionId);
		return {
			questionId: q.questionId,
			node: q.node,
			waitMs: at === void 0 ? null : Math.max(0, at - q.at)
		};
	});
}
function clientWaits(events) {
	const offered = /* @__PURE__ */ new Map();
	const waits = [];
	for (const event of events) {
		const key = `${text(event.node)}|${text(event.agentId)}`;
		if (event.type === "work_offered") offered.set(key, ms(event.at));
		if (event.type === "agent_completed" && event.backend === "delegate" && offered.has(key)) {
			waits.push({
				node: text(event.node),
				agentId: typeof event.agentId === "string" ? event.agentId : null,
				waitMs: Math.max(0, ms(event.at) - (offered.get(key) ?? 0))
			});
			offered.delete(key);
		}
	}
	return waits;
}
function summarizeRun(run) {
	const ledger = run.ledger.filter((r) => r.nodePath !== SUPERVISOR_PATH);
	const events = run.events.filter((e) => e.node !== "@supervisor" && !e.type.startsWith("supervisor_"));
	const costUsd = ledger.reduce((s, r) => s + (r.costUsd ?? 0), 0);
	const tokens = ledger.reduce((s, r) => s + (r.inputTokens ?? 0) + (r.outputTokens ?? 0) + (r.inputTokens == null ? r.totalTokens ?? 0 : 0), 0);
	const cacheTokens = ledger.reduce((s, r) => s + (r.cacheReadTokens ?? 0) + (r.cacheWrite5mTokens ?? 0) + (r.cacheWrite1hTokens ?? 0), 0);
	const wallByNode = nodeWallTimes(events);
	const startedAt = events[0] ? ms(events[0].at) : 0;
	const endEvent = [...events].reverse().find((e) => RUN_END.has(e.type)) ?? events.at(-1);
	const wallMs = endEvent ? Math.max(0, ms(endEvent.at) - startedAt) : 0;
	const nodeTime = [...wallByNode.values()].reduce((s, v) => s + v, 0);
	const visitsByNode = /* @__PURE__ */ new Map();
	for (const event of events) if (event.type === "node_started" && typeof event.node === "string") visitsByNode.set(event.node, (visitsByNode.get(event.node) ?? 0) + 1);
	const failuresByNode = /* @__PURE__ */ new Map();
	const failures = [];
	for (const event of events) {
		if (![
			"agent_failed",
			"node_failed",
			"run_failed"
		].includes(event.type)) continue;
		const node = typeof event.node === "string" ? event.node : null;
		failures.push({
			node,
			agentId: typeof event.agentId === "string" ? event.agentId : null,
			error: text(event.error).slice(0, 500)
		});
		if (node) failuresByNode.set(node, (failuresByNode.get(node) ?? 0) + 1);
	}
	const nodes = [.../* @__PURE__ */ new Set([...ledger.map((r) => r.nodePath), ...visitsByNode.keys()])].map((node) => {
		const records = ledger.filter((r) => r.nodePath === node);
		const cost = records.reduce((s, r) => s + (r.costUsd ?? 0), 0);
		const input = records.reduce((s, r) => s + (r.inputTokens ?? 0), 0);
		const output = records.reduce((s, r) => s + (r.outputTokens ?? 0), 0);
		const wall = wallByNode.get(node) ?? records.reduce((s, r) => s + (r.durationMs ?? 0), 0);
		return {
			node,
			kind: kindOf(records),
			tier: single(records.map((r) => r.tier)),
			model: single(records.map((r) => r.model)),
			visits: visitsByNode.get(node) ?? 0,
			calls: records.length,
			agents: [...new Set(records.map((r) => r.agentId).filter((a) => typeof a === "string"))],
			costUsd: round$1(cost),
			costShare: costUsd > 0 ? round$1(cost / costUsd, 3) : 0,
			tokens: input + output,
			inputTokens: input,
			outputTokens: output,
			wallMs: wall,
			timeShare: nodeTime > 0 ? round$1(wall / nodeTime, 3) : 0,
			failures: failuresByNode.get(node) ?? 0
		};
	}).sort((a, b) => b.costUsd - a.costUsd || b.wallMs - a.wallMs || a.node.localeCompare(b.node));
	const questions = questionWaits(events);
	const budgetUsd = run.config?.budget.maxCostUsd ?? run.proposal?.budget.maxCostUsd ?? null;
	const slowest = [...nodes].sort((a, b) => b.wallMs - a.wallMs)[0];
	const longest = [...questions].filter((q) => q.waitMs !== null).sort((a, b) => (b.waitMs ?? 0) - (a.waitMs ?? 0))[0];
	return {
		run: {
			runId: run.runId,
			workflow: run.workflow ?? "hello",
			goal: run.goal,
			status: run.status,
			backend: backendLabel(run),
			tierModels: { ...run.config?.tiers ?? {} },
			budgetUsd
		},
		totals: {
			costUsd: round$1(costUsd),
			budgetRatio: budgetUsd ? round$1(costUsd / budgetUsd, 3) : null,
			tokens,
			cacheTokens,
			llmSteps: ledger.filter((r) => r.kind === "llm").length,
			scriptSteps: ledger.filter((r) => r.kind === "script").length,
			unknownCostSteps: ledger.filter((r) => r.kind === "llm" && r.costSource === "unknown").length,
			wallMs,
			agentMs: ledger.reduce((s, r) => s + (r.durationMs ?? 0), 0)
		},
		nodes,
		loops: nodes.filter((n) => n.visits > 1).map((n) => ({
			node: n.node,
			visits: n.visits
		})),
		failures,
		questions,
		clientWaits: clientWaits(events),
		skipped: events.filter((e) => e.type === "node_skipped").map((e) => ({
			node: text(e.node),
			reason: text(e.reason)
		})),
		budget: events.filter((e) => e.type === "budget_threshold" || e.type === "budget_exceeded").map((e) => ({
			level: e.type === "budget_exceeded" ? "exceeded" : text(e.level),
			ratio: Number(e.ratio ?? 0)
		})),
		top: {
			costNode: nodes[0] && nodes[0].costUsd > 0 ? nodes[0].node : null,
			timeNode: slowest && slowest.wallMs > 0 ? slowest.node : null,
			longestQuestion: longest?.questionId ?? null
		}
	};
}
/** Reads the last '<prefix> | <verdict> | <bottleneck> | <idea>' line of an agent's output; the format comes from the configured verdictLine. */
function parseSupervisorLine(output, format) {
	const line = output.trim().split(/\r?\n/).reverse().find((candidate) => startsVerdictLine(candidate, format.prefix));
	if (!line) return null;
	const [, verdict = "", bottleneck = "", ...idea] = line.replace(/`/g, "").split("|").map((part) => part.trim());
	if (!format.verdicts.includes(verdict)) return null;
	return {
		verdict,
		bottleneck,
		idea: idea.join(" | ")
	};
}
/** A line that starts with the prefix, optionally after a backtick, and then a '|'. */
function startsVerdictLine(line, prefix) {
	const head = line.trimStart().replace(/^`/, "");
	return head.startsWith(prefix) && head.slice(prefix.length).trimStart().startsWith("|");
}
// src/run-report.ts
function round(value) {
	return Math.round(value * 1e6) / 1e6;
}
/** The cost, tokens and steps of a run so far. */
function runTotals(run) {
	return {
		costUsd: run.ledger.reduce((sum, record) => sum + (record.costUsd ?? 0), 0),
		tokens: run.ledger.reduce((sum, record) => sum + (record.inputTokens ?? 0) + (record.outputTokens ?? 0) + (record.inputTokens == null ? record.totalTokens ?? 0 : 0), 0),
		steps: run.steps
	};
}
/** The cost footer of a run: totals against the budget, cost per node and the warnings. */
function costFooter(run) {
	const totals = runTotals(run);
	const maxCostUsd = run.config?.budget.maxCostUsd ?? run.proposal.budget.maxCostUsd;
	const perNode = {};
	for (const record of run.ledger) perNode[record.nodePath] = round((perNode[record.nodePath] ?? 0) + (record.costUsd ?? 0));
	return {
		costUsd: round(totals.costUsd),
		budgetUsd: maxCostUsd,
		budgetRatio: round(totals.costUsd / maxCostUsd),
		tokens: totals.tokens,
		steps: totals.steps,
		perNode,
		source: costSourceSummary(run.ledger),
		warnings: footerWarnings(run)
	};
}
/** The cost report of a run by node, agent, tier and model. It only reads the run, so the viewer uses it without a factory. */
function runReport(run) {
	const sums = {
		byNode: {},
		byTier: {},
		byModel: {},
		byCostSource: {},
		coverage: {
			run: {
				llmSteps: 0,
				unknownSteps: 0
			},
			byTier: {},
			byModel: {}
		},
		harnessCostUsd: 0,
		cacheTokens: 0
	};
	for (const record of run.ledger) addLedgerRecord(sums, record);
	for (const [nodePath, entry] of Object.entries(sums.byNode)) finalizeNodeCosts(run, nodePath, entry);
	for (const costs of [sums.byTier, sums.byModel]) for (const [key, value] of Object.entries(costs)) costs[key] = round(value);
	return {
		runId: run.runId,
		status: run.status,
		workflow: workflowLabel(run),
		backend: run.config?.backend,
		tierModels: run.config?.tiers,
		synthetic: (run.config ?? run.proposal).backend?.kind === "fake",
		byNode: sums.byNode,
		byTier: sums.byTier,
		byModel: sums.byModel,
		byCostSource: sums.byCostSource,
		coverage: sums.coverage,
		cacheTokens: sums.cacheTokens,
		harnessCostUsd: round(sums.harnessCostUsd),
		result: [...run.ledger].reverse().find((record) => typeof record.output === "string" && record.nodePath !== "@supervisor")?.output ?? null,
		cost: costFooter(run),
		...run.supervisor ? { supervisor: supervisorView(run.supervisor) } : {}
	};
}
/** The run as text: one line per ledger turn under its node, then the question and budget events. */
function runTrace(run) {
	const lines = [`run ${run.runId} [${run.status}] ${workflowLabel(run)}  $${round(runTotals(run).costUsd)}`];
	let lastNode = null;
	for (const record of run.ledger) {
		if (record.nodePath !== lastNode) {
			lines.push(`  ${record.nodePath} (${record.tier ?? "script"})`);
			lastNode = record.nodePath;
		}
		lines.push(`    turn ${record.turn}: in=${record.inputTokens} out=${record.outputTokens} $${record.costUsd == null ? "?" : round(record.costUsd)} ${record.costSource}`);
	}
	for (const event of run.events.filter((candidate) => [
		"needs_input",
		"run_resumed",
		"budget_threshold"
	].includes(candidate.type))) lines.push(`  event ${event.type} ${event.node ?? event.questionId ?? event.level ?? ""}`);
	return lines.join("\n");
}
/** The cost of the supervisor's ledger records, or null when it has none. */
function supervisorCost(run) {
	const records = run.ledger.filter((record) => record.nodePath === SUPERVISOR_PATH);
	return records.length ? round(records.reduce((sum, record) => sum + (record.costUsd ?? 0), 0)) : null;
}
/**
* The cost of every subgraph, call, map and group the viewer draws for a run of `root`, keyed by its graph key.
* A subgraph, call or map sums every node under its own path. A group draws its workflow in its parent's path,
* so it sums the nodes it draws. Workflows already open higher up are not walked again, as in the viewer graph.
*/
function subgraphCosts(specs, root, byNode) {
	const byName = new Map(specs.map((spec) => [spec.name, spec]));
	const costs = {};
	const walk = (name, prefix, stack) => {
		const drawnKeys = [];
		for (const node of byName.get(name)?.nodes ?? []) {
			const key = `${prefix}/${node.id}`;
			const inner = node.workflow;
			if (!NESTING_KINDS.has(node.kind) || inner === void 0 || !byName.has(inner) || stack.includes(inner)) {
				drawnKeys.push(key);
				continue;
			}
			const isGroup = node.kind === "group";
			const innerKeys = walk(inner, isGroup ? prefix : key, [...stack, inner]);
			const inside = isGroup ? innerKeys : [key];
			const cost = costInside(byNode, inside);
			if (cost) costs[key] = cost;
			drawnKeys.push(...inside);
		}
		return drawnKeys;
	};
	if (byName.has(root)) walk(root, root, [root]);
	return costs;
}
/** The budget thresholds a run has hit and the required steps it ran with their switch off. */
function footerWarnings(run) {
	const thresholds = run.thresholdsHit.map((level) => `budget threshold: ${level}`);
	const switchedOff = (run.events ?? []).filter((event) => event.type === "node_completed" && String(event.result ?? "").includes("required step switched off")).map((event) => `required step switched off: ${String(event.node)}`);
	return [...thresholds, ...switchedOff];
}
var NESTING_KINDS = /* @__PURE__ */ new Set([
	"subgraph",
	"map",
	"call",
	"group"
]);
/** The summed cost of the nodes at or below any of `keys`, or null when none of them has a cost. */
function costInside(byNode, keys) {
	const parts = Object.entries(byNode).filter(([nodePath]) => keys.some((key) => nodePath === key || nodePath.startsWith(`${key}/`))).map(([, cost]) => cost);
	if (parts.length === 0) return null;
	return {
		costUsd: round(parts.reduce((sum, cost) => sum + cost.costUsd, 0)),
		tokens: parts.reduce((sum, cost) => sum + cost.tokens, 0),
		cacheTokens: parts.reduce((sum, cost) => sum + (cost.cacheTokens ?? 0), 0),
		steps: parts.reduce((sum, cost) => sum + cost.steps, 0),
		llmSteps: parts.reduce((sum, cost) => sum + (cost.llmSteps ?? 0), 0),
		unknownSteps: parts.reduce((sum, cost) => sum + (cost.unknownSteps ?? 0), 0),
		costSource: singleOrMixed(new Set(parts.map((cost) => cost.costSource)))
	};
}
function addLedgerRecord(sums, record) {
	const cache = (record.cacheReadTokens ?? 0) + (record.cacheWrite5mTokens ?? 0) + (record.cacheWrite1hTokens ?? 0);
	sums.cacheTokens += cache;
	const nodeEntry = sums.byNode[record.nodePath] ??= {
		steps: 0,
		llmSteps: 0,
		unknownSteps: 0,
		tokens: 0,
		cacheTokens: 0,
		costUsd: 0,
		tier: record.tier,
		model: record.model ?? null,
		byAgent: {},
		costSource: ""
	};
	const agentKey = record.agentId ?? record.nodePath.split("/").at(-1) ?? record.nodePath;
	const agentEntry = nodeEntry.byAgent[agentKey] ??= {
		steps: 0,
		llmSteps: 0,
		unknownSteps: 0,
		tokens: 0,
		cacheTokens: 0,
		costUsd: 0,
		tier: record.tier,
		model: record.model ?? null,
		agentName: record.agentName ?? null,
		costSource: "",
		sources: []
	};
	for (const entry of [nodeEntry, agentEntry]) {
		entry.cacheTokens += cache;
		entry.steps += 1;
		entry.tokens += (record.inputTokens ?? 0) + (record.outputTokens ?? 0);
		entry.costUsd += record.costUsd ?? 0;
	}
	agentEntry.sources?.push(record.costSource);
	const tierKey = record.tier ?? "script";
	bump(sums.byTier, tierKey, record.costUsd ?? 0);
	if (record.kind === "llm") {
		const modelKey = record.model ?? "unknown";
		bump(sums.byModel, modelKey, record.costUsd ?? 0);
		bump(sums.byCostSource, record.costSource, 1);
		const targets = [
			sums.coverage.run,
			sums.coverage.byTier[tierKey] ??= {
				llmSteps: 0,
				unknownSteps: 0
			},
			sums.coverage.byModel[modelKey] ??= {
				llmSteps: 0,
				unknownSteps: 0
			},
			nodeEntry,
			agentEntry
		];
		for (const target of targets) {
			target.llmSteps += 1;
			if (record.costSource === "unknown") target.unknownSteps += 1;
		}
	}
	sums.harnessCostUsd += record.harnessCostUsd ?? 0;
}
/** Rounds a node's costs, marks a node whose agents ran on different tiers as mixed and settles each cost source. */
function finalizeNodeCosts(run, nodePath, entry) {
	entry.costUsd = round(entry.costUsd);
	if (new Set(Object.values(entry.byAgent).map((agent) => agent.tier)).size > 1) Object.assign(entry, {
		tier: "mixed",
		model: "mixed"
	});
	for (const agentEntry of Object.values(entry.byAgent)) finalizeAgentCosts(agentEntry);
	entry.costSource = singleOrMixed(new Set(run.ledger.filter((record) => record.nodePath === nodePath).map((record) => record.costSource)));
}
function finalizeAgentCosts(agentEntry) {
	agentEntry.costUsd = round(agentEntry.costUsd);
	agentEntry.costSource = singleOrMixed(new Set(agentEntry.sources));
	delete agentEntry.sources;
}
function bump(sums, key, amount) {
	sums[key] = (sums[key] ?? 0) + amount;
}
function supervisorView(record) {
	const { work: _work, ...view } = record;
	return view;
}
function singleOrMixed(sources) {
	const [first] = sources;
	return sources.size === 1 && first !== void 0 ? first : "mixed";
}
function costSourceSummary(ledger) {
	const sources = new Set(ledger.filter((record) => record.kind === "llm").map((record) => record.costSource));
	if (sources.size === 0) return "none";
	return singleOrMixed(sources);
}
// src/supervisor.ts
var SUPERVISOR_ID = "supervisor";
/** The post-run supervisor of a factory: it starts when a run ends, runs on the run's backend and records its verdict on the run. */
var RunSupervisor = class {
	/** The CLI supervisor jobs still running, by run id. */
	supervising = /* @__PURE__ */ new Map();
	host;
	constructor(host) {
		this.host = host;
	}
	start(run) {
		const record = run.supervisor;
		if (!record) return;
		const config = configOf(run);
		const tier = config.roles.supervisor ?? "low";
		const model = config.tiers[tier];
		const summary = summarizeRun(run);
		Object.assign(record, {
			status: "running",
			tier,
			model,
			startedAt: (/* @__PURE__ */ new Date()).toISOString(),
			summary,
			error: null
		});
		this.host.event(run, "supervisor_started", {
			node: SUPERVISOR_PATH,
			tier,
			model
		});
		try {
			const settings = supervisorSettings();
			switch (config.backend.kind) {
				case "fake":
					this.superviseFake(run, record, summary, settings);
					return;
				case "delegate":
					this.superviseDelegate(run, record, summary, settings);
					return;
				default: this.superviseCli(run, record, summary, settings);
			}
		} catch (error) {
			this.fail(run, error);
		}
	}
	/** Takes the client's reply to the supervisor work; a second reply after the supervisor is done is a duplicate. */
	submit(run, output, usage) {
		const record = run.supervisor;
		const work = record?.work;
		if (record?.status !== "waiting_for_client" || !work) {
			if (record?.status === "done") return {
				run,
				duplicate: true
			};
			throw new Error(`no pending work for node ${SUPERVISOR_PATH}`);
		}
		run.steps += 1;
		this.host.appendLedger(run, {
			...delegateEntry(work, output, usage),
			agentName: record.agent
		});
		record.work = null;
		this.finish(run, output, loadFactoryConfig().supervisor?.verdictLine);
		this.host.checkpoint(run);
		return {
			run,
			duplicate: false
		};
	}
	superviseFake(run, record, summary, settings) {
		const tier = record.tier;
		run.steps += 1;
		this.host.appendLedger(run, {
			nodePath: SUPERVISOR_PATH,
			agentId: SUPERVISOR_ID,
			kind: "llm",
			tier,
			model: record.model,
			backend: "fake",
			turn: 1,
			...fakeModelTurn(tier, 1),
			costSource: "measured",
			agentName: record.agent
		});
		this.finish(run, fakeSupervisorText(summary, settings.verdictLine), settings.verdictLine);
	}
	superviseDelegate(run, record, summary, settings) {
		const definition = readMarketplaceAgent(record.agent);
		const prompt = supervisorPrompt(settings, summary);
		const tier = record.tier;
		record.status = "waiting_for_client";
		record.work = {
			nodePath: SUPERVISOR_PATH,
			agentId: SUPERVISOR_ID,
			tier,
			model: record.model,
			prompt,
			agentName: definition.name,
			agentDescription: definition.description,
			agentInstructions: definition.prompt,
			tools: ["read"],
			dirs: definition.dirs
		};
		this.host.event(run, "work_offered", {
			node: SUPERVISOR_PATH,
			agentId: SUPERVISOR_ID,
			tier
		});
	}
	superviseCli(run, record, summary, settings) {
		const definition = readMarketplaceAgent(record.agent);
		const prompt = supervisorPrompt(settings, summary);
		const job = this.runCli(run, prompt, definition.dirs, settings.verdictLine).finally(() => this.supervising.delete(run.runId));
		this.supervising.set(run.runId, job);
	}
	async runCli(run, prompt, dirs, verdictLine) {
		const record = run.supervisor;
		const cli = configOf(run).backend.cli;
		try {
			const executor = cli ? this.host.executors[cli] : void 0;
			if (!cli || !executor) throw new Error(`no executor for cli backend '${cli}' in this factory process`);
			const result = await executor({
				model: record.model,
				prompt,
				agent: record.agent,
				tools: ["read"],
				dirs
			});
			run.steps += 1;
			if (!result.ok) throw new Error(result.error ?? "the supervisor agent failed");
			for (const entry of cliEntries(result, {
				nodePath: SUPERVISOR_PATH,
				agentId: SUPERVISOR_ID,
				agentName: record.agent,
				tier: record.tier,
				requestedModel: record.model,
				cli,
				keepOutput: false
			})) this.host.appendLedger(run, entry);
			this.finish(run, result.text ?? "", verdictLine);
		} catch (error) {
			this.fail(run, error);
		}
		this.host.checkpoint(run);
	}
	finish(run, output, verdictLine) {
		const record = run.supervisor;
		const parsed = verdictLine ? parseSupervisorLine(output, verdictLine) : null;
		Object.assign(record, {
			status: "done",
			finishedAt: (/* @__PURE__ */ new Date()).toISOString(),
			output,
			verdict: parsed?.verdict ?? null,
			bottleneck: parsed?.bottleneck ?? null,
			idea: parsed?.idea ?? null,
			costUsd: supervisorCost(run)
		});
		this.host.event(run, "supervisor_completed", {
			node: SUPERVISOR_PATH,
			verdict: record.verdict,
			costUsd: record.costUsd
		});
	}
	fail(run, error) {
		const record = run.supervisor;
		Object.assign(record, {
			status: "failed",
			finishedAt: (/* @__PURE__ */ new Date()).toISOString(),
			error: errorMessage(error),
			work: null,
			costUsd: supervisorCost(run)
		});
		this.host.event(run, "supervisor_failed", {
			node: SUPERVISOR_PATH,
			error: record.error
		});
	}
};
/** The post-run agent settings from config/factory.yaml; a run gets a supervisor only when they exist. */
function supervisorSettings() {
	const settings = loadFactoryConfig().supervisor;
	if (!settings) throw new Error("config/factory.yaml has no supervisor section");
	return settings;
}
/** The configured prompt template rendered over the run summary. */
function supervisorPrompt(settings, summary) {
	return mustache.render(settings.prompt, { summaryJson: JSON.stringify(summary, null, 2) }, {}, { escape: (value) => String(value) });
}
/** The fake model's supervisor output: fixed facts and a verdict line in the configured format with the first verdict. */
function fakeSupervisorText(summary, verdictLine) {
	const bottleneck = summary.top.costNode ?? "none";
	return [
		`FACTS: ${summary.run.workflow} ${summary.run.status}, $${summary.totals.costUsd} of $${summary.run.budgetUsd ?? "?"}, ${summary.totals.llmSteps} llm steps, ${summary.loops.length} loops, ${summary.failures.length} failures.`,
		`BOTTLENECK: ${bottleneck}.`,
		"IDEAS: none (fake model).",
		`${verdictLine.prefix} | ${verdictLine.verdicts[0]} | ${bottleneck} | none`
	].join("\n");
}
// src/engine.ts
var PARALLEL_AGENTS = 10;
/** The question a run asks when its cost reaches the pause ratio of its budget. */
var BUDGET_PAUSE_QUESTION = "q-budget-pause";
var ENDED = /* @__PURE__ */ new Set([
	"done",
	"stopped",
	"cancelled",
	"failed"
]);
/** The folders an agent with its own permissions may leave its workspace for: set only for an isolated step that lists its own directories. */
function limitDirs(node, listed, dirs) {
	return node.isolate && listed.length > 0 ? { limitDirs: dirs } : {};
}
function workspace(run) {
	return run.workspace ?? run.input?.project ?? run.input?.cwd ?? process.env.FACTORY_WORKSPACE ?? process.cwd();
}
/** Sets a slash path (`["pr", "merge"]`) in a read copy, copying each object it passes so the stored state stays untouched. */
function assignPath(target, [head, ...rest], value) {
	if (!head) return;
	if (rest.length === 0) {
		target[head] = value;
		return;
	}
	const current = target[head];
	const next = typeof current === "object" && current !== null ? { ...current } : {};
	target[head] = next;
	assignPath(next, rest, value);
}
function defaultConfig(kind, cli) {
	const file = loadFactoryConfig();
	const tiers = { ...kind === "fake" ? FAKE_TIER_MODELS : tierModels(DEFAULT_TIER_MODELS) };
	const backend = kind === "cli" ? {
		kind: "cli",
		cli
	} : { kind };
	return {
		roles: file.roles,
		tiers,
		backend,
		budget: file.budget
	};
}
function processAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error.code === "EPERM";
	}
}
function ownedByOtherProcess(run) {
	return run.ownerPid !== void 0 && run.ownerPid !== process.pid && processAlive(run.ownerPid);
}
function parseBackend(value) {
	const backend = value ?? "delegate";
	if (backend !== "fake" && backend !== "delegate" && backend !== "cli") throw new Error("FACTORY_BACKEND must be fake, delegate or cli");
	return backend;
}
function parseCli(value) {
	if (value !== "claude" && value !== "opencode") throw new Error("FACTORY_CLI must be claude or opencode");
	return value;
}
var TURN_DELAY_MS = Number(process.env.FACTORY_TURN_DELAY_MS ?? 40);
/** A rendered call input: a JSON array or object is parsed, every other value stays a string. */
function callInput(rendered) {
	const text = rendered.trim();
	if (text.startsWith("[") || text.startsWith("{")) try {
		return JSON.parse(text);
	} catch {
		return rendered;
	}
	return rendered;
}
var Factory = class {
	dataDir;
	executors;
	/** The backend the factory was created with, kept so every run reads the tier models of this device again. */
	backendKind;
	backendCli;
	runs = /* @__PURE__ */ new Map();
	idempotency = /* @__PURE__ */ new Map();
	timers = /* @__PURE__ */ new Map();
	busy = /* @__PURE__ */ new Set();
	waiters = /* @__PURE__ */ new Map();
	supervisor = new RunSupervisor(this);
	constructor(dataDir, { executors = {}, backend = "delegate", cli } = {}) {
		this.dataDir = dataDir;
		this.executors = executors;
		if (backend === "cli" && !(cli && executors[cli])) throw new Error("the cli backend needs a cli name and its executor");
		this.backendKind = backend;
		this.backendCli = cli;
		fs.mkdirSync(path.join(dataDir, "runs"), { recursive: true });
		this.restore();
	}
	/** The CLI supervisor jobs still running, by run id. */
	get supervising() {
		return this.supervisor.supervising;
	}
	restore() {
		const dir = path.join(this.dataDir, "runs");
		for (const file of fs.readdirSync(dir).filter((name) => name.endsWith(".json"))) {
			const run = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
			this.runs.set(run.runId, run);
			if (run.idempotencyKey) this.idempotency.set(run.idempotencyKey, run.runId);
			const previousOwnerPid = run.ownerPid ?? null;
			if (run.status === "running" && !ownedByOtherProcess(run)) {
				this.event(run, "run_recovered", { previousOwnerPid });
				this.checkpoint(run);
				this.schedule(run);
			}
			if (run.status === "waiting_for_user" && !ownedByOtherProcess(run)) {
				run.ownerPid = process.pid;
				this.checkpoint(run);
			}
			if (run.supervisor?.status === "running" && !ownedByOtherProcess(run)) {
				run.supervisor.status = "pending";
				this.event(run, "run_recovered", {
					node: SUPERVISOR_PATH,
					previousOwnerPid
				});
				this.checkpoint(run);
			}
		}
	}
	checkpoint(run) {
		if (ENDED.has(run.status) && run.supervisor?.status === "pending") this.supervisor.start(run);
		writeFileAtomic(path.join(this.dataDir, "runs", `${run.runId}.json`), JSON.stringify(run, null, 2));
		if (run.status !== "running") this.notify(run);
	}
	notify(run) {
		const waiting = this.waiters.get(run.runId);
		if (!waiting) return;
		this.waiters.delete(run.runId);
		for (const resolve of waiting) resolve(run);
	}
	waitForChange(runId, timeoutMs) {
		const run = this.get(runId);
		if (run.status !== "running") return Promise.resolve({
			run,
			timedOut: false
		});
		return new Promise((resolve) => {
			const done = (changed) => {
				clearTimeout(timer);
				resolve({
					run: changed,
					timedOut: false
				});
			};
			const timer = setTimeout(() => {
				this.waiters.get(runId)?.delete(done);
				resolve({
					run,
					timedOut: true
				});
			}, timeoutMs);
			let waiting = this.waiters.get(runId);
			if (!waiting) {
				waiting = /* @__PURE__ */ new Set();
				this.waiters.set(runId, waiting);
			}
			waiting.add(done);
		});
	}
	appendLedger(run, record) {
		const entry = {
			runId: run.runId,
			workflow: workflowLabel(run),
			at: (/* @__PURE__ */ new Date()).toISOString(),
			...record
		};
		run.ledger.push(entry);
		fs.appendFileSync(path.join(this.dataDir, "ledger.jsonl"), JSON.stringify(entry) + "\n");
		this.event(run, "ledger_record", {
			node: record.nodePath,
			costUsd: record.costUsd,
			costSource: record.costSource
		});
	}
	/** Puts a question to the user: the run waits for it, and the question store keeps its text for the viewer. */
	askUser(run, question, askedBy) {
		run.status = "waiting_for_user";
		run.pendingQuestion = question;
		recordQuestion(this.dataDir, {
			runId: run.runId,
			questionId: question.id,
			node: question.node ?? null,
			askedBy,
			text: question.text,
			allowed: question.allowed ?? null,
			askedAt: (/* @__PURE__ */ new Date()).toISOString()
		});
	}
	event(run, type, data = {}) {
		run.events.push({
			at: (/* @__PURE__ */ new Date()).toISOString(),
			type,
			...data
		});
	}
	get(runId) {
		const run = this.runs.get(runId);
		if (!run) throw new Error(`unknown runId ${runId}`);
		return run;
	}
	start(goal, idempotencyKey, { workflow = "hello", input = {} } = {}) {
		const definition = loadedWorkflows().get(workflow);
		if (!definition) throw new Error(`unknown workflow ${workflow}`);
		const existing = idempotencyKey ? this.idempotency.get(idempotencyKey) : void 0;
		if (existing) return {
			run: this.get(existing),
			reused: true
		};
		const defaults = structuredClone(defaultConfig(this.backendKind, this.backendCli));
		const run = {
			runId: `r-${crypto.randomUUID().slice(0, 8)}`,
			idempotencyKey: idempotencyKey ?? null,
			goal,
			workflow,
			input: {
				...input,
				switches: {
					...loadFactoryConfig().switches,
					...input.switches ?? {}
				}
			},
			state: {},
			nodeAgents: {},
			status: "needs_confirmation",
			proposal: {
				...defaults,
				roles: Object.fromEntries(Object.entries(definition.roles ?? {}).map(([role, tier]) => [role, defaults.roles[role] ?? tier]))
			},
			config: null,
			cursor: definition.nodes.findIndex((candidate) => candidate.id === definition.entry),
			visits: { [definition.entry]: 1 },
			nodeTurn: 0,
			steps: 0,
			pendingQuestion: null,
			pendingWork: null,
			answers: {},
			ledger: [],
			events: [],
			thresholdsHit: []
		};
		this.runs.set(run.runId, run);
		if (idempotencyKey) this.idempotency.set(idempotencyKey, run.runId);
		this.event(run, "run_created", { goal });
		this.checkpoint(run);
		return {
			run,
			reused: false
		};
	}
	confirm(runId, overrides = {}) {
		const run = this.get(runId);
		if (run.status !== "needs_confirmation") return run;
		const backend = {
			...run.proposal.backend,
			...overrides.backend ?? {}
		};
		if (backend.kind === "cli" && !(backend.cli && this.executors[backend.cli])) throw new Error(`no executor for cli backend '${backend.cli}' in this factory process`);
		run.config = {
			...run.proposal,
			backend,
			roles: {
				...run.proposal.roles,
				...overrides.roles ?? {}
			},
			tiers: {
				...run.proposal.tiers,
				...overrides.tierModels ?? {}
			},
			budget: {
				...run.proposal.budget,
				...overrides.budget ?? {}
			}
		};
		run.status = "running";
		const supervisor = loadFactoryConfig().supervisor;
		if (supervisor) run.supervisor = {
			status: "pending",
			agent: supervisor.agent
		};
		this.event(run, "run_confirmed", { config: run.config });
		this.checkpoint(run);
		this.schedule(run);
		return run;
	}
	answer(runId, questionId, answer) {
		const run = this.get(runId);
		if (run.answers[questionId] !== void 0) {
			if (run.answers[questionId] === answer) return {
				run,
				duplicate: true
			};
			throw new Error(`question ${questionId} already answered with a different value`);
		}
		const pending = run.pendingQuestion;
		if (!pending || pending.id !== questionId) throw new Error(`no pending question ${questionId}`);
		if (pending.allowed && !isAllowedAnswer(pending, answer)) throw new Error(`invalid answer '${answer}', allowed: ${pending.allowed.join(", ")}${pending.multiple ? ", none, or several joined by ','" : ""}`);
		run.answers[questionId] = answer;
		run.pendingQuestion = null;
		run.status = "running";
		this.event(run, "run_resumed", {
			questionId,
			answer
		});
		recordAnswer(this.dataDir, run.runId, questionId, answer, run.events.at(-1).at);
		this.checkpoint(run);
		this.schedule(run);
		return {
			run,
			duplicate: false
		};
	}
	next(runId) {
		const run = this.get(runId);
		return run.status === "waiting_for_client" ? run.pendingWork : null;
	}
	submit(runId, nodePath, output, usage = {}, agentId = void 0) {
		const run = this.get(runId);
		if (nodePath === "@supervisor") return this.supervisor.submit(run, output, usage);
		const work = findPendingWork(run, nodePath, agentId);
		if (run.status !== "waiting_for_client" || !work) {
			if (run.ledger.find((record) => record.nodePath === nodePath && record.backend === "delegate" && (!agentId || record.agentId === agentId))) return {
				run,
				duplicate: true
			};
			throw new Error(`no pending work for node ${nodePath}`);
		}
		run.steps += 1;
		this.appendLedger(run, delegateEntry(work, output, usage));
		const node = nodeAt(run);
		try {
			this.storeParsed(run, node, work.agentId, output);
		} catch (error) {
			return this.rejectOutput(run, node, work, error);
		}
		this.completeWorkItem(run, node, work);
		this.checkpoint(run);
		this.schedule(run);
		return {
			run,
			duplicate: false
		};
	}
	/** Offers the work once more with the parse error in its prompt; a second unparsable reply fails the run. */
	rejectOutput(run, node, work, error) {
		const reason = errorMessage(error);
		if (work.retried) {
			run.status = "failed";
			this.event(run, "node_failed", {
				node: node.path,
				agentId: work.agentId,
				error: reason
			});
			this.checkpoint(run);
			throw error;
		}
		work.retried = true;
		work.prompt = `${work.prompt}

Your previous reply was rejected: ${reason}. Reply again in full and follow the required output format exactly.`;
		this.event(run, "work_offered", {
			node: node.path,
			agentId: work.agentId,
			tier: work.tier,
			retry: true,
			reason
		});
		this.checkpoint(run);
		return {
			run,
			duplicate: false
		};
	}
	enrichLedger(runId, index, usage) {
		const run = this.get(runId);
		const record = run.ledger[index];
		if (!record) throw new Error(`no ledger record ${index} in run ${runId}`);
		const priced = priceUsage(record.model, usage.tokens, usage.cacheWriteTtlKnown);
		Object.assign(record, {
			inputTokens: usage.tokens.input,
			outputTokens: usage.tokens.output,
			cacheReadTokens: usage.tokens.cacheRead,
			cacheWrite5mTokens: usage.tokens.cacheWrite5m,
			costUsd: priced.costUsd,
			costSource: priced.costSource,
			enrichedFrom: "child-session"
		});
		this.checkpoint(run);
	}
	cancel(runId) {
		const run = this.get(runId);
		if (!ENDED.has(run.status)) {
			run.status = "cancelled";
			this.event(run, "run_cancelled");
			this.checkpoint(run);
		}
		return run;
	}
	schedule(run) {
		if (this.timers.has(run.runId) || this.busy.has(run.runId)) return;
		run.ownerPid = process.pid;
		const tick = async () => {
			this.timers.delete(run.runId);
			if (run.status !== "running") return;
			this.busy.add(run.runId);
			try {
				await this.step(run);
			} catch (error) {
				run.status = "failed";
				this.event(run, "run_failed", { error: errorMessage(error) });
				console.error(`run ${run.runId} failed: ${errorMessage(error)}`);
			} finally {
				this.busy.delete(run.runId);
			}
			this.checkpoint(run);
			if (run.status === "running") this.timers.set(run.runId, setTimeout(tick, TURN_DELAY_MS));
		};
		this.timers.set(run.runId, setTimeout(tick, TURN_DELAY_MS));
	}
	totals(run) {
		return runTotals(run);
	}
	checkBudget(run) {
		const { maxCostUsd, infoRatio, pauseRatio } = configOf(run).budget;
		const ratio = runTotals(run).costUsd / maxCostUsd;
		if (ratio >= 1) {
			run.status = "stopped";
			this.event(run, "budget_exceeded", { ratio });
			return false;
		}
		if (hitThreshold(run, "info", ratio, infoRatio)) this.event(run, "budget_threshold", {
			level: "info",
			ratio
		});
		if (hitThreshold(run, "pause", ratio, pauseRatio)) {
			this.askUser(run, {
				id: BUDGET_PAUSE_QUESTION,
				text: `The factory run has used ${Math.round(ratio * 100)}% of its budget. Continue or stop?`,
				allowed: ["continue", "stop"]
			}, []);
			this.event(run, "budget_threshold", {
				level: "pause",
				ratio
			});
			return false;
		}
		return true;
	}
	nodeAgents(run, node) {
		const agents = agentsOf(run, node);
		if (!agents) return [{
			id: node.localId ?? node.id,
			role: node.role,
			agentName: node.agent
		}];
		return agents.map((agent) => ({
			...agent,
			role: agent.role ?? node.role,
			agentName: agent.agentName ?? node.agent
		}));
	}
	/** The state object a step of this scope writes: the root state, or the call's own key (`push-sync`). */
	storedState(run, node) {
		run.state ??= {};
		if (!node.scope) return run.state;
		if (!run.scopes?.[node.scope]) throw new Error(`node ${node.path} runs before its call ${node.scope} entered`);
		return run.state[node.scope] ?? (run.state[node.scope] = {});
	}
	/**
	* The state a step reads: its own scope, plus every call made inside that scope. A call keeps its state under its
	* full path (`push-sync/pr`), so a step of the parent scope reads it by name (`state.pr.ask-pr.answer`).
	*/
	readState(run, node) {
		const own = this.storedState(run, node);
		const prefix = node.scope ? `${node.scope}/` : "";
		const nested = Object.keys(run.state ?? {}).filter((key) => key !== node.scope && key.startsWith(prefix) && (node.scope ? key.length > prefix.length : key.includes("/")));
		if (nested.length === 0) return own;
		const merged = { ...own };
		for (const key of nested.sort((left, right) => left.length - right.length)) assignPath(merged, key.slice(prefix.length).split("/"), this.readState(run, {
			...node,
			scope: key
		}));
		return merged;
	}
	view(run, node) {
		if (!node.scope) return {
			state: this.readState(run, node),
			input: run.input ?? {},
			answers: run.answers,
			prefix: "",
			key: node.localId ?? node.id
		};
		const scope = run.scopes?.[node.scope];
		if (!scope) throw new Error(`node ${node.path} runs before its call ${node.scope} entered`);
		const prefix = `${node.scope}#${scope.iteration}:`;
		const answers = Object.fromEntries(Object.entries(run.answers).filter(([questionId]) => questionId.startsWith(prefix)).map(([questionId, answer]) => [questionId.slice(prefix.length), answer]));
		return {
			state: this.readState(run, node),
			input: scope.input,
			answers,
			prefix,
			key: node.localId ?? node.id
		};
	}
	enterScope(run, node) {
		const spec = node.enterScope;
		const parent = this.view(run, {
			...node,
			scope: void 0
		});
		const context = {
			goal: run.goal,
			input: run.input,
			state: parent.state
		};
		const input = {
			...run.input ?? {},
			...Object.fromEntries(Object.entries(spec.input).map(([key, template]) => [key, callInput(mustache.render(template, context))]))
		};
		run.scopes ??= {};
		const iteration = (run.scopes[node.id]?.iteration ?? 0) + 1;
		run.scopes[node.id] = {
			iteration,
			input
		};
		run.state ??= {};
		run.state[node.id] = {};
		const inner = `${node.id}/`;
		for (const key of Object.keys(run.visits ?? {})) if (key.startsWith(inner)) delete run.visits[key];
		for (const key of Object.keys(run.nodeAgents ?? {})) if (key.startsWith(inner)) delete run.nodeAgents[key];
		this.event(run, "node_completed", {
			node: node.path,
			result: `call ${spec.workflow} #${iteration}`,
			input: Object.keys(spec.input)
		});
	}
	prompt(run, node, agent = currentAgent(run, node)) {
		if (!node.prompt) throw new Error(`node ${node.path} has no prompt`);
		const view = this.view(run, node);
		return node.prompt({
			goal: run.goal,
			input: view.input,
			state: view.state,
			agent,
			answer: (node.question && view.answers[node.question.id]) ?? "",
			answers: view.answers,
			steps: run.steps,
			runId: run.runId,
			home: homeDataDir()
		});
	}
	dirs(run, node, agent) {
		const marketplace = agent.agentName ? readMarketplaceAgent(agent.agentName).dirs : [];
		return [.../* @__PURE__ */ new Set([...this.listedDirs(run, node, agent), ...marketplace])];
	}
	/** The directories the step itself lists, without the folders of the skills its agent loads. */
	listedDirs(run, node, agent) {
		const view = this.view(run, node);
		return node.dirs?.({
			goal: run.goal,
			input: view.input,
			state: view.state,
			agent
		}) ?? [];
	}
	storeParsed(run, node, agentId, output) {
		if (!node.parse) return;
		const state = this.storedState(run, node);
		const key = node.localId ?? node.id;
		const previous = state[key];
		state[key] = {
			...typeof previous === "object" && previous !== null ? previous : {},
			[agentId]: node.parse(output ?? "")
		};
	}
	advance(run, node) {
		const workflow = workflowOf(run);
		const view = this.view(run, node);
		if (node.workspace) this.moveWorkspace(run, node, node.workspace({
			goal: run.goal,
			input: view.input,
			state: view.state,
			agent: { id: node.localId ?? node.id },
			answers: view.answers,
			steps: run.steps
		}).trim());
		const context = {
			...view.state,
			answers: view.answers,
			input: view.input,
			switches: run.input?.switches ?? {}
		};
		const edge = workflow.edges.filter((candidate) => candidate.from === node.id).find((candidate) => candidate.when === void 0 || evaluateWhen(candidate.when, context));
		if (!edge) throw new Error(`no edge from ${node.id} matches the run state`);
		run.nodeTurn = 0;
		run.agentIndex = 0;
		this.event(run, "edge_taken", {
			from: node.id,
			to: edge.to,
			...edge.when ? { when: edge.when } : {}
		});
		if (edge.to === "END") {
			run.cursor = -1;
			return;
		}
		run.visits ??= {};
		const visits = (run.visits[edge.to] ?? 0) + 1;
		const limit = workflow.nodes.find((candidate) => candidate.id === edge.to)?.maxVisits ?? workflow.maxCycleIterations;
		if (visits > limit) throw new Error(`node ${edge.to} would run ${visits} times; the workflow allows ${limit}`);
		run.visits[edge.to] = visits;
		if (run.nodeAgents) delete run.nodeAgents[edge.to];
		run.cursor = workflow.nodes.findIndex((candidate) => candidate.id === edge.to);
	}
	moveWorkspace(run, node, target) {
		if (!target || target === run.workspace) return;
		if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) throw new Error(`node ${node.path}: workspace ${target} is not a directory`);
		run.workspace = target;
		this.event(run, "workspace_changed", {
			node: node.path,
			workspace: target
		});
	}
	async step(run) {
		if (run.answers[BUDGET_PAUSE_QUESTION] === "stop") {
			run.status = "stopped";
			return;
		}
		if (!this.checkBudget(run)) return;
		const node = run.cursor < 0 ? void 0 : workflowOf(run).nodes[run.cursor];
		if (!node) {
			run.status = "done";
			this.event(run, "run_completed", runTotals(run));
			return;
		}
		const visit = run.visits?.[node.id] ?? 1;
		if (run.nodeTurn === 0 && !run.events.some((event) => event.type === "node_started" && event.node === node.path && event.visit === visit)) {
			this.event(run, "node_started", {
				node: node.path,
				visit
			});
			/** Written before the node runs, so a long step is visible in the run file while it still runs. */
			this.checkpoint(run);
		}
		switch (node.kind) {
			case "interrupt": return this.stepInterrupt(run, node);
			case "script": return this.stepScript(run, node);
			default: return this.stepAgents(run, node);
		}
	}
	finishAgent(run, node, details) {
		const agent = currentAgent(run, node);
		const agents = agentsOf(run, node);
		if (agents) this.event(run, "agent_completed", {
			node: node.path,
			agentId: agent.id,
			...details
		});
		run.nodeTurn = 0;
		if (agents && (run.agentIndex ?? 0) + 1 < agents.length) {
			run.agentIndex = (run.agentIndex ?? 0) + 1;
			return;
		}
		this.event(run, "node_completed", {
			node: node.path,
			...details
		});
		this.advance(run, node);
	}
	async runCliNode(run, node) {
		const { cli } = configOf(run).backend;
		const executor = cli ? this.executors[cli] : void 0;
		if (!executor) throw new Error(`no executor for cli backend '${cli}' in this factory process`);
		const agents = this.nodeAgents(run, node);
		const limit = node.parallel ?? PARALLEL_AGENTS;
		const failures = [];
		for (let i = 0; i < agents.length && run.status === "running"; i += limit) {
			const batch = agents.slice(i, i + limit);
			(await Promise.allSettled(batch.map((agent) => this.runCliAgent(run, node, agent, executor, failures)))).forEach((outcome, index) => {
				if (outcome.status === "rejected") {
					const agentId = batch[index]?.id;
					failures.push(`${agentId}: ${errorMessage(outcome.reason)}`);
					this.event(run, "agent_failed", {
						node: node.path,
						agentId,
						error: errorMessage(outcome.reason)
					});
				}
			});
		}
		if (run.status !== "running") return;
		if (failures.length) {
			run.status = "failed";
			this.event(run, "node_failed", {
				node: node.path,
				error: failures.join("; ")
			});
			return;
		}
		this.event(run, "node_completed", {
			node: node.path,
			backend: `cli:${cli}`
		});
		this.advance(run, node);
	}
	footer(run) {
		return costFooter(run);
	}
	status(run) {
		const node = run.cursor < 0 ? void 0 : workflowOf(run).nodes[run.cursor];
		const supervisorWork = run.supervisor?.status === "waiting_for_client" ? run.supervisor.work ?? void 0 : void 0;
		return {
			runId: run.runId,
			status: run.status,
			currentNode: node?.path ?? null,
			pendingQuestion: run.pendingQuestion,
			pendingWork: run.status === "waiting_for_client" ? run.pendingWork : void 0,
			pendingWorkItems: run.status === "waiting_for_client" ? pendingItems(run) : void 0,
			retryAfterMs: run.status === "running" ? 2e3 : null,
			next: supervisorWork ? loadFactoryConfig().supervisor?.hostHint ?? nextHint(run) : nextHint(run),
			proposal: run.status === "needs_confirmation" ? run.proposal : void 0,
			cost: this.footer(run),
			...run.supervisor ? { supervisor: {
				status: run.supervisor.status,
				verdict: run.supervisor.verdict ?? null,
				bottleneck: run.supervisor.bottleneck ?? null,
				idea: run.supervisor.idea ?? null,
				costUsd: run.supervisor.costUsd ?? null
			} } : {},
			...supervisorWork ? { supervisorWork } : {}
		};
	}
	report(run) {
		return runReport(run);
	}
	trace(run) {
		return runTrace(run);
	}
	/** An interrupt step asks its question once and, when the answer is in, stores it and moves on. */
	stepInterrupt(run, node) {
		if (!node.question) throw new Error(`interrupt node ${node.path} has no question`);
		const view = this.view(run, node);
		const context = withEach({
			goal: run.goal,
			input: view.input,
			state: view.state,
			answers: view.answers
		});
		const { allowedFrom, itemsFrom, ...fixed } = node.question;
		const items = itemsFrom ? itemsOf(view.state, itemsFrom) : void 0;
		const allowed = allowedFrom ? allowedOf(view.state, allowedFrom) : items?.map((item) => item.id);
		const question = {
			...fixed,
			id: view.prefix + mustache.render(node.question.id, context),
			text: mustache.render(node.question.text, context),
			...fixed.default !== void 0 ? { default: mustache.render(fixed.default, context) } : {},
			...allowed ? { allowed } : {},
			...items ? { items } : {}
		};
		const answer = run.answers[question.id];
		if (answer === void 0) {
			this.askUser(run, {
				...question,
				node: node.path
			}, node.askedBy ?? []);
			this.event(run, "needs_input", {
				node: node.path,
				questionId: question.id
			});
			return;
		}
		this.storedState(run, node)[view.key] = { answer };
		this.event(run, "node_completed", {
			node: node.path,
			answer
		});
		this.advance(run, node);
	}
	/** A script step either enters a call scope or runs its operation and records it in the ledger at no cost. */
	async stepScript(run, node) {
		run.steps += 1;
		const started = Date.now();
		if (node.enterScope) {
			this.enterScope(run, node);
			this.advance(run, node);
			return;
		}
		if (!node.script) throw new Error(`script node ${node.path} has no operation`);
		const view = this.view(run, node);
		const result = await node.script({
			input: view.input,
			state: view.state,
			exec: this.executors.exec,
			goal: run.goal,
			answers: view.answers,
			cwd: workspace(run),
			nodeId: view.key,
			runId: run.runId,
			dataDir: this.dataDir
		});
		this.storedState(run, node)[view.key] = result.state;
		if (result.workspace) this.moveWorkspace(run, node, result.workspace);
		this.appendLedger(run, {
			nodePath: node.path,
			agentId: node.id,
			kind: "script",
			tier: null,
			model: null,
			backend: "script",
			turn: 1,
			inputTokens: 0,
			outputTokens: 0,
			costUsd: 0,
			costSource: "measured",
			durationMs: Date.now() - started,
			output: result.output ?? null
		});
		this.event(run, "node_completed", {
			node: node.path,
			result: (String(result.output ?? "").split(/\r?\n/)[0] ?? "").slice(0, 200),
			...result.metrics ? { metrics: result.metrics } : {}
		});
		this.advance(run, node);
	}
	/** An llm step asks its question first, selects its agents, skips when there is no work, then hands the agents to the run's backend. */
	async stepAgents(run, node) {
		const config = configOf(run);
		const backend = config.backend.kind;
		const askNow = backend === "fake" ? run.nodeTurn === node.askAfterTurn : true;
		if (node.question && askNow && run.answers[node.question.id] === void 0) {
			this.askUser(run, {
				...node.question,
				node: node.path
			}, [node.path]);
			this.event(run, "needs_input", {
				node: node.path,
				questionId: node.question.id
			});
			return;
		}
		if (node.agentsFrom && run.nodeAgents?.[node.id] === void 0) {
			run.nodeAgents ??= {};
			const selected = node.agentsFrom(this.view(run, node).state);
			run.nodeAgents[node.id] = selected;
			if (node.freshResults) {
				const view = this.view(run, node);
				delete this.storedState(run, node)[view.key];
			}
			this.event(run, "agents_selected", {
				node: node.path,
				agents: selected.map((agent) => agent.id)
			});
		}
		if (agentsOf(run, node)?.length === 0 || node.skipIf?.(this.view(run, node).state)) {
			this.event(run, "node_skipped", {
				node: node.path,
				reason: node.skipReason ?? "no work"
			});
			this.advance(run, node);
			return;
		}
		if (backend === "cli") return this.runCliNode(run, node);
		if (backend === "delegate") {
			this.offerDelegateWork(run, node, config);
			return;
		}
		this.stepFake(run, node, config);
	}
	/** In delegate mode the run waits while the client runs one work item per agent of the step. */
	offerDelegateWork(run, node, config) {
		const items = this.nodeAgents(run, node).map((agent) => {
			const tier = tierOf(config, agent);
			const definition = agent.agentName ? readMarketplaceAgent(agent.agentName) : void 0;
			return {
				nodePath: node.path,
				agentId: agent.id,
				tier,
				model: config.tiers[tier],
				prompt: this.prompt(run, node, agent),
				...definition ? {
					agentName: definition.name,
					agentDescription: definition.description,
					agentInstructions: definition.prompt
				} : {},
				tools: node.tools ?? ["read"],
				dirs: this.dirs(run, node, agent),
				...run.workspace ? { cwd: run.workspace } : {}
			};
		});
		run.pendingWorkItems = items;
		run.pendingWork = items[0] ?? null;
		run.status = "waiting_for_client";
		for (const item of items) this.event(run, "work_offered", {
			node: node.path,
			agentId: item.agentId,
			tier: item.tier
		});
	}
	/** The fake backend takes one turn per tick and finishes the agent after the step's turns. */
	stepFake(run, node, config) {
		const agent = currentAgent(run, node);
		const tier = tierOf(config, agent);
		const turn = run.nodeTurn + 1;
		const usage = fakeModelTurn(tier, turn, run.agentIndex ?? 0);
		run.steps += 1;
		run.nodeTurn = turn;
		this.appendLedger(run, {
			nodePath: node.path,
			agentId: agent.id,
			kind: "llm",
			tier,
			model: config.tiers[tier],
			backend: "fake",
			turn,
			...usage,
			costSource: "measured"
		});
		if (node.turns !== void 0 && turn >= node.turns) this.finishAgent(run, node, { turns: turn });
	}
	/** Records a delegate agent's work as done; when it was the step's last item the run moves on. */
	completeWorkItem(run, node, work) {
		this.event(run, "agent_completed", {
			node: node.path,
			agentId: work.agentId,
			backend: "delegate"
		});
		const left = pendingItems(run).filter((item) => item !== work);
		run.pendingWorkItems = left;
		run.pendingWork = left[0] ?? null;
		if (left.length === 0) {
			run.status = "running";
			this.event(run, "node_completed", {
				node: node.path,
				backend: "delegate"
			});
			this.advance(run, node);
		}
	}
	/** Runs one agent of a CLI step; a failed result is added to failures, not thrown. */
	async runCliAgent(run, node, agent, executor, failures) {
		const config = configOf(run);
		const cli = config.backend.cli;
		const tier = tierOf(config, agent);
		const model = config.tiers[tier];
		this.event(run, "agent_started", {
			node: node.path,
			agentId: agent.id,
			tier
		});
		this.checkpoint(run);
		const result = await executor({
			model,
			prompt: this.prompt(run, node, agent),
			agent: agent.agentName,
			cwd: workspace(run),
			configDir: run.input?.agentConfigDir,
			tools: node.tools ?? ["read"],
			dirs: this.dirs(run, node, agent),
			...limitDirs(node, this.listedDirs(run, node, agent), this.dirs(run, node, agent))
		});
		run.steps += 1;
		if (!result.ok) {
			failures.push(`${agent.id}: ${result.error}`);
			this.event(run, "agent_failed", {
				node: node.path,
				agentId: agent.id,
				error: result.error,
				...result.malformedLines ? { malformedLines: result.malformedLines } : {}
			});
			return;
		}
		for (const entry of cliEntries(result, {
			nodePath: node.path,
			agentId: agent.id,
			agentName: agent.agentName ?? null,
			tier,
			requestedModel: model,
			cli,
			keepOutput: true
		})) this.appendLedger(run, entry);
		this.storeParsed(run, node, agent.id, result.text ?? "");
		this.event(run, "agent_completed", {
			node: node.path,
			agentId: agent.id,
			backend: `cli:${cli}`,
			...result.malformedLines ? { malformedLines: result.malformedLines } : {}
		});
		this.checkpoint(run);
	}
};
/** The work items a run waits for: pendingWorkItems, or the single pendingWork when no list is set. */
function pendingItems(run) {
	return run.pendingWorkItems ?? (run.pendingWork ? [run.pendingWork] : []);
}
function findPendingWork(run, nodePath, agentId) {
	return pendingItems(run).find((item) => item.nodePath === nodePath && (!agentId || item.agentId === agentId));
}
/** True the first time the cost ratio reaches a budget threshold; the threshold is then recorded as hit. */
function hitThreshold(run, level, ratio, thresholdRatio) {
	if (!(ratio >= thresholdRatio) || run.thresholdsHit.includes(level)) return false;
	run.thresholdsHit.push(level);
	return true;
}
function nodeAt(run) {
	const node = run.cursor < 0 ? void 0 : workflowOf(run).nodes[run.cursor];
	if (!node) throw new Error(`run ${run.runId} has no node at cursor ${run.cursor}`);
	return node;
}
function tierOf(config, agent) {
	const tier = agent.role === void 0 ? void 0 : config.roles[agent.role];
	if (!tier) throw new Error(`no tier for role '${agent.role}'`);
	return tier;
}
function isAllowedAnswer(pending, answer) {
	const allowed = pending.allowed ?? [];
	if (!pending.multiple) return allowed.includes(answer);
	if (answer === "none") return true;
	const ids = answer.split(",");
	if (new Set(ids).size !== ids.length) throw new Error(`duplicate id in answer '${answer}'`);
	return ids.every((id) => allowed.includes(id));
}
function itemsOf(state, dotted) {
	const items = readPath(state, dotted.replace(/^state\./, ""));
	if (!(Array.isArray(items) && items.length > 0 && items.every((item) => item && typeof item.id === "string" && typeof item.label === "string" && typeof item.detail === "string" && typeof item.checked === "boolean"))) throw new Error(`itemsFrom ${dotted} is not a list of items with id, label, detail and checked`);
	return items.map(({ id, label, detail, checked, upload }) => ({
		id,
		label,
		detail,
		checked,
		...upload === true ? { upload: true } : {}
	}));
}
function allowedOf(state, dotted) {
	const allowed = readPath(state, dotted.replace(/^state\./, ""));
	if (!Array.isArray(allowed) || allowed.length === 0 || !allowed.every((answer) => typeof answer === "string")) throw new Error(`allowedFrom ${dotted} is not a list of answers`);
	return allowed;
}
function agentsOf(run, node) {
	return run.nodeAgents?.[node.id] ?? node.agents ?? null;
}
function currentAgent(run, node) {
	const agents = agentsOf(run, node);
	if (!agents) return {
		id: node.localId ?? node.id,
		role: node.role,
		agentName: node.agent
	};
	const agent = agents[run.agentIndex ?? 0];
	if (!agent) throw new Error(`node ${node.path} has no agent ${run.agentIndex ?? 0}`);
	return {
		...agent,
		role: agent.role ?? node.role,
		agentName: agent.agentName ?? node.agent
	};
}
function nextHint(run) {
	switch (run.status) {
		case "needs_confirmation": return "Show the proposal to the user. After the user replies, call factory_confirm.";
		case "running": return "Call factory_wait. factory_wait returns when the run needs the user, needs your node work in delegate mode, or ends. Do not call factory_status in a loop.";
		case "waiting_for_user": return "Ask the user pendingQuestion.text. Then send the user's answer with factory_answer.";
		case "waiting_for_client": return "Run every item of pendingWorkItems at the same time, each in its own subagent: use item.prompt, the model in item.model, and, when item.agentName is set, a subagent with that name whose instructions are item.agentInstructions (use your installed agent of that name if you have one). Call factory_submit once per item with its output, nodePath and agentId. If the subagent result shows a session id (for example <subagent sessionID=\"ses_...\">), pass it as usage.childSessionId.";
		default: return "The run has ended (done, stopped, cancelled or failed). Call factory_report. Show the user viewerUrl: it shows the whole flow and the cost of each agent. Do not call factory_wait or factory_status again.";
	}
}
// src/cli-agents.ts
/** How each agent CLI receives a neutral agent definition: Claude Code as an --agents JSON file, OpenCode as an agent Markdown file in its own config folder. */
/** The Claude Code tools behind each neutral agent tool. */
var CLAUDE_TOOLS = {
	read: [
		"Read",
		"Grep",
		"Glob"
	],
	edit: ["Edit", "Write"],
	bash: ["Bash"]
};
var CLAUDE_ALL_TOOLS = [
	"Read",
	"Grep",
	"Glob",
	"Skill",
	"Edit",
	"Write",
	"Bash",
	"WebFetch",
	"WebSearch",
	"Agent",
	"Task",
	"NotebookEdit"
];
function claudeTools(tools) {
	const allowed = [...new Set(tools.flatMap((tool) => CLAUDE_TOOLS[tool]))];
	return {
		allowed,
		disallowed: CLAUDE_ALL_TOOLS.filter((tool) => !allowed.includes(tool))
	};
}
function claudeAgentsFile(agent, tools = ["read"]) {
	const definition = agentDefinition(agent);
	const file = path.join(freshDir("factory-agent-"), `claude-${definition.name}.json`);
	fs.writeFileSync(file, JSON.stringify({ [definition.name]: {
		description: definition.description,
		prompt: definition.prompt,
		tools: claudeTools(tools).allowed
	} }));
	return file;
}
/**
* The OpenCode config folder of one agent run. A generated agent may leave its workspace only for `dirs`. A marketplace
* agent keeps its own front matter; for an isolated step (`isolate: true`), `limitDirs` (its directories and the folders of
* the skills the agent loads) and the temp folder become its `external_directory` allow list, every other folder is denied,
* and a tool the step does not give (`edit`, `bash`) is denied.
*/
function opencodeConfigDir(agent, tools = ["read"], dirs = [], limitDirs = []) {
	const definition = agentDefinition(agent);
	const dir = freshDir("factory-opencode-");
	const target = path.join(dir, "agents", `${definition.name}.md`);
	fs.mkdirSync(path.dirname(target), { recursive: true });
	if (definition.skillDir || definition.pluginRoot || !definition.frontmatter) {
		const allow = (tool) => tools.includes(tool) ? "allow" : "deny";
		const front = {
			description: definition.description,
			mode: "subagent",
			permission: {
				edit: allow("edit"),
				bash: allow("bash"),
				task: "deny",
				webfetch: "deny",
				websearch: "deny",
				external_directory: externalDirectoryPermission(dirs)
			}
		};
		fs.writeFileSync(target, `---\n${JSON.stringify(front)}\n---\n\n${definition.prompt}\n`);
	} else if (limitDirs.length > 0) fs.writeFileSync(target, `---\n${JSON.stringify(limitedFrontmatter(definition.frontmatter, tools, limitDirs))}\n---\n\n${definition.prompt}\n`);
	else fs.writeFileSync(target, `---\n${JSON.stringify(workflowFrontmatter(definition.frontmatter))}\n---\n\n${definition.prompt}\n`);
	return dir;
}
/**
* An agent's front matter with `external_directory` limited to `dirs` and the temp folder, and `edit` and `bash` denied
* when the step does not give that tool (as the Claude backend allows only the step's tools); its other fields stay as written.
*/
function workflowFrontmatter(frontmatter) {
	const front = (0, import_dist.parse)(frontmatter) ?? {};
	const permission = typeof front.permission === "object" && front.permission !== null ? front.permission : {};
	return {
		...front,
		permission: {
			...permission,
			task: "deny"
		}
	};
}
function limitedFrontmatter(frontmatter, tools, dirs) {
	const front = workflowFrontmatter(frontmatter);
	const permission = front.permission;
	const withheld = Object.fromEntries(["edit", "bash"].filter((tool) => !tools.includes(tool)).map((tool) => [tool, "deny"]));
	return {
		...front,
		permission: {
			...permission,
			...withheld,
			external_directory: externalDirectoryPermission([.../* @__PURE__ */ new Set([...dirs, os.tmpdir()])])
		}
	};
}
function freshDir(prefix) {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
/** OpenCode access outside the workspace: denied, except inside the node's extra directories (the same folders the Claude backend passes as --add-dir). */
function externalDirectoryPermission(dirs) {
	if (dirs.length === 0) return "deny";
	return {
		"*": "deny",
		...Object.fromEntries(dirs.map((dir) => [path.join(dir, "*"), "allow"]))
	};
}
// src/win-spawn.ts
/** Characters cmd.exe treats specially on a command line; each gets a caret so cmd.exe passes it through as text. */
var CMD_META = /([()\][%!^"`<>&|;, *?])/g;
var LINE_BREAK = /[\r\n\0]/;
var SHIM_EXTENSIONS = /* @__PURE__ */ new Set([".cmd", ".bat"]);
var DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";
/**
* Quotes one argument for a program started through `cmd.exe /d /s /c`: first the Windows C runtime rules
* (backslashes before a quote are doubled, the quote is escaped, the whole argument is quoted),
* then a caret before every cmd.exe metacharacter, so `&`, `|`, `%`, `^` and `"` stay plain text.
*/
function escapeCmdArgument(argument) {
	if (LINE_BREAK.test(argument)) throw new Error("a command argument must not contain a line break or a NUL character");
	return `"${argument.replace(/(\\*)"/g, "$1$1\\\"").replace(/(\\*)$/, "$1$1")}"`.replace(CMD_META, "^$1");
}
/**
* Escapes one argument for a .cmd/.bat shim: cmd.exe parses the line once to start the shim and the shim's `%*`
* is parsed again, where `\"` does not keep a quote open, so the carets are doubled to survive both passes.
*/
function escapeShimArgument(argument) {
	return escapeCmdArgument(argument).replace(CMD_META, "^$1");
}
/** Escapes the program path of a `cmd.exe /d /s /c` command line with carets; it is not quoted. */
function escapeCmdCommand(command) {
	if (LINE_BREAK.test(command)) throw new Error("a command path must not contain a line break or a NUL character");
	return command.replace(CMD_META, "^$1");
}
/** Finds a bare command name on PATH the way Windows does (PATHEXT order); returns the name unchanged when it holds a path or is not found. */
function resolveExecutable(command, env = process.env) {
	if (command.includes("/") || command.includes("\\")) return command;
	const directories = (env.PATH ?? env.Path ?? "").split(path.delimiter).filter(Boolean);
	const extensions = (env.PATHEXT ?? DEFAULT_PATHEXT).split(";").filter(Boolean);
	for (const directory of directories) for (const extension of extensions) {
		const candidate = path.join(directory, command + extension.toLowerCase());
		if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
	}
	return command;
}
/**
* Plans a shell-free start of a command-line tool. Off Windows, and for .exe files, the program runs directly.
* An npm .cmd/.bat shim runs through `cmd.exe /d /s /c` with every argument escaped, so no argument can start a second command.
*/
function spawnPlan(command, args, env = process.env, platform = process.platform) {
	if (platform !== "win32") return {
		file: command,
		args,
		windowsVerbatimArguments: false
	};
	const resolved = resolveExecutable(command, env);
	if (!SHIM_EXTENSIONS.has(path.extname(resolved).toLowerCase())) return {
		file: resolved,
		args,
		windowsVerbatimArguments: false
	};
	const commandLine = [escapeCmdCommand(resolved), ...args.map(escapeShimArgument)].join(" ");
	return {
		file: env.ComSpec ?? env.COMSPEC ?? "cmd.exe",
		args: [
			"/d",
			"/s",
			"/c",
			`"${commandLine}"`
		],
		windowsVerbatimArguments: true
	};
}
// src/cli-backend.ts
var TIMEOUT_MS = 9e5;
/** A prompt without an agent gets no tool at all. */
var CLAUDE_DISALLOWED = claudeTools([]).disallowed.join(",");
/** The turn limit of a Claude Code run with an agent, and of a plain prompt without one. */
var AGENT_MAX_TURNS = "40";
var PROMPT_MAX_TURNS = "2";
/** How much of a failing CLI's message or output an error keeps. */
var ERROR_TEXT_CHARS = 300;
/** How often an OpenCode run that exits 0 with no model step is started again, and how long the retry waits. */
var EMPTY_RESULT_ATTEMPTS = 2;
var EMPTY_RESULT_RETRY_MS = 1e3;
var MODEL_NAME = /^[\w./:-]+$/;
var CLAUDE_ISOLATION = [
	"--setting-sources",
	"project",
	"--disable-slash-commands",
	"--strict-mcp-config"
];
var workDir;
/** The neutral folder a CLI runs in when the node has no workspace. It is made on first use and made again when the temp cleaner removed it, since its age never changes. */
function cliWorkDir() {
	if (workDir === void 0 || !fs.existsSync(workDir)) {
		workDir = fs.mkdtempSync(path.join(os.tmpdir(), "factory-cli-"));
		fs.writeFileSync(path.join(workDir, "opencode.json"), "{}\n");
	}
	return workDir;
}
/** The environment of every child process: no harness variables, no factory token and none of the settings loaded from the factory home's .env. */
function cleanEnv() {
	const withheld = /* @__PURE__ */ new Set([
		"FACTORY_TOKEN",
		"FACTORY_TIER_MODELS",
		"OPENCODE_CONFIG_DIR",
		"OPENCODE_CONFIG_PROJECT_DISABLE",
		...homeEnv.loaded
	]);
	const env = {};
	for (const [name, value] of Object.entries(process.env)) if (!/^(CLAUDE|ANTHROPIC)/.test(name) && !withheld.has(name)) env[name] = value;
	return env;
}
/** Why a request cannot start a CLI: a model name outside the model alphabet, or an extra directory that is not an existing absolute folder. */
function invalidRequest(model, dirs) {
	if (!MODEL_NAME.test(model)) return `invalid model ${JSON.stringify(model)}`;
	const badDir = dirs.find((dir) => !path.isAbsolute(dir) || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory());
	return badDir === void 0 ? null : `extra directory ${JSON.stringify(badDir)} is not an absolute existing folder`;
}
/** On Windows an npm .cmd shim runs under cmd.exe, so killing cmd.exe leaves the CLI running; taskkill /T ends the whole tree. */
function killTree(pid, fallback) {
	if (process.platform !== "win32" || pid === void 0) return fallback();
	spawn("taskkill", [
		"/pid",
		String(pid),
		"/T",
		"/F"
	], { stdio: "ignore" }).on("error", fallback);
}
/** Why a CLI process ended early, for its error text: " (timed out)", " (aborted)" or nothing. */
function endedEarly(res) {
	if (res.timedOut) return " (timed out)";
	return res.aborted ? " (aborted)" : "";
}
function spawnCli(command, args, stdinText, { cwd = cliWorkDir(), env = {}, signal } = {}) {
	return new Promise((resolve) => {
		const started = Date.now();
		const childEnv = {
			...cleanEnv(),
			PWD: cwd,
			...env
		};
		const plan = spawnPlan(command, args, childEnv);
		const child = spawn(plan.file, plan.args, {
			cwd,
			env: childEnv,
			shell: false,
			windowsVerbatimArguments: plan.windowsVerbatimArguments
		});
		let stdout = "";
		let stderr = "";
		let timedOut = false;
		let aborted = false;
		const timer = setTimeout(() => {
			timedOut = true;
			killTree(child.pid, () => child.kill());
		}, TIMEOUT_MS);
		const abort = () => {
			aborted = true;
			killTree(child.pid, () => child.kill());
		};
		if (signal?.aborted) abort();
		else signal?.addEventListener("abort", abort, { once: true });
		child.stdout.on("data", (chunk) => stdout += chunk);
		child.stderr.on("data", (chunk) => stderr += chunk);
		child.on("error", (error) => {
			stderr += String(error);
		});
		child.stdin.on("error", () => {});
		child.on("close", (code) => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", abort);
			resolve({
				code,
				stdout,
				stderr,
				durationMs: Date.now() - started,
				timedOut,
				aborted
			});
		});
		child.stdin.end(stdinText ?? "");
	});
}
/** The JSON events of an OpenCode run, one per line, and how many lines were not JSON and so were dropped. */
function parseEvents(stdout) {
	const events = [];
	let malformedLines = 0;
	for (const line of stdout.trim().split("\n").filter(Boolean)) try {
		const event = JSON.parse(line);
		if (event) events.push(event);
	} catch {
		malformedLines += 1;
	}
	return {
		events,
		malformedLines
	};
}
function removeTempDir(dir) {
	if (path.dirname(path.resolve(dir)) === path.resolve(os.tmpdir())) fs.rmSync(dir, {
		recursive: true,
		force: true,
		maxRetries: 3
	});
}
/** Why a request cannot start a CLI, or null: an agent name outside the agent alphabet, or an invalid model or extra directory. */
function requestError(agent, model, dirs) {
	if (agent && !AGENT_NAME.test(agent)) return `invalid agent name ${agent}`;
	return invalidRequest(model, dirs);
}
function claudeAgentArgs(agent, tools, dirs, definition) {
	const { allowed, disallowed } = claudeTools(tools);
	const permission = tools.includes("edit") ? ["--permission-mode", "acceptEdits"] : [];
	return [
		"--agents",
		claudeAgentsFile(definition ?? agent, tools),
		"--agent",
		agent,
		"--max-turns",
		AGENT_MAX_TURNS,
		"--allowedTools",
		allowed.join(","),
		"--disallowedTools",
		disallowed.join(","),
		...permission,
		...dirs.flatMap((dir) => ["--add-dir", dir])
	];
}
async function runClaude(model, prompt, { agent: named, definition, cwd, tools = ["read"], dirs = [], env = {}, signal } = {}) {
	const agent = definition?.name ?? named;
	const invalid = requestError(agent, model, dirs);
	if (invalid) return {
		ok: false,
		error: invalid
	};
	const args = agent ? [
		"-p",
		"--model",
		model,
		"--output-format",
		"json",
		...CLAUDE_ISOLATION,
		...claudeAgentArgs(agent, tools, dirs, definition)
	] : [
		"-p",
		"--model",
		model,
		"--output-format",
		"json",
		...CLAUDE_ISOLATION,
		"--max-turns",
		PROMPT_MAX_TURNS,
		"--disallowedTools",
		CLAUDE_DISALLOWED
	];
	const agentFile = args[args.indexOf("--agents") + 1];
	const res = await spawnCli("claude", args, prompt, {
		cwd: cwd ?? cliWorkDir(),
		env,
		signal
	}).finally(() => {
		if (agent && agentFile) removeTempDir(path.dirname(agentFile));
	});
	let out;
	try {
		out = JSON.parse(res.stdout);
	} catch {
		return {
			ok: false,
			error: `claude exit ${res.code}${endedEarly(res)}: ${(res.stderr || res.stdout).slice(-300)}`,
			durationMs: res.durationMs,
			timedOut: res.timedOut
		};
	}
	const usageByModel = Object.entries(out.modelUsage ?? {}).map(([id, usage]) => ({
		model: id,
		tokens: {
			input: usage.inputTokens ?? 0,
			output: usage.outputTokens ?? 0,
			cacheRead: usage.cacheReadInputTokens ?? 0,
			cacheWrite5m: usage.cacheCreationEphemeral5mInputTokens ?? 0,
			cacheWrite1h: usage.cacheCreationEphemeral1hInputTokens ?? 0
		},
		cacheWriteTtlKnown: true,
		harnessCostUsd: usage.costUSD ?? null
	}));
	return {
		ok: !out.is_error,
		error: out.is_error ? String(out.result).slice(0, ERROR_TEXT_CHARS) : void 0,
		text: out.result,
		turns: out.num_turns,
		harnessCostUsd: out.total_cost_usd ?? null,
		usageByModel,
		durationMs: res.durationMs
	};
}
/** The OpenCode model id: a short alias or a full Claude model id gets the anthropic/ provider prefix; any other id passes as it is. */
function opencodeModelId(model) {
	const full = MODEL_ALIASES[model] ?? model;
	return full.startsWith("claude-") ? `anthropic/${full}` : full;
}
/** The model id the CLI of a backend receives for a tier model; the availability check uses the same mapping. */
function cliModelId(cli, model) {
	return cli === "opencode" ? opencodeModelId(model) : MODEL_ALIASES[model] ?? model;
}
async function runOpencode(model, prompt, { agent: named, definition, cwd, configDir, tools = ["read"], dirs = [], limitDirs, env = {}, signal } = {}) {
	const agent = definition?.name ?? named;
	const id = opencodeModelId(model);
	const invalid = requestError(agent, model, dirs);
	if (invalid) return {
		ok: false,
		error: invalid
	};
	const args = [
		"run",
		"--standalone",
		"--format",
		"json",
		"-m",
		id,
		...agent ? ["--agent", agent] : []
	];
	const agentDir = configDir ?? (agent ? opencodeConfigDir(definition ?? agent, tools, dirs, limitDirs) : void 0);
	/**
	* One CLI run. An OpenCode run sometimes ends with exit 0 and no event at all, e.g. when the provider answers with
	* nothing; that run is retried once, because it says nothing about the prompt or the agent.
	*/
	const attempt = async () => {
		const res = await spawnCli("opencode", args, prompt, {
			cwd: cwd ?? cliWorkDir(),
			env: {
				...env,
				...agentDir ? {
					OPENCODE_CONFIG_DIR: agentDir,
					OPENCODE_CONFIG_PROJECT_DISABLE: "1"
				} : {}
			},
			signal
		});
		const { events, malformedLines } = parseEvents(res.stdout);
		const error = events.find((event) => event.type === "error");
		const tokens = {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite5m: 0,
			cacheWrite1h: 0,
			reasoning: 0
		};
		let steps = 0;
		let harnessCostUsd = 0;
		let text = "";
		for (const event of events) {
			const part = event.part ?? {};
			if (part.type === "step-finish") {
				steps += 1;
				const stepTokens = part.tokens ?? {};
				tokens.input += stepTokens.input ?? 0;
				tokens.output += stepTokens.output ?? 0;
				tokens.reasoning += stepTokens.reasoning ?? 0;
				tokens.cacheRead += stepTokens.cache?.read ?? 0;
				tokens.cacheWrite5m += stepTokens.cache?.write ?? 0;
				harnessCostUsd += part.cost ?? 0;
			}
			if (part.type === "text") text = part.text ?? text;
		}
		const dropped = malformedLines > 0 ? { malformedLines } : {};
		/** OpenCode can end a run with `step-start` and `text` but no `step-finish`; the answer is still the answer. */
		const answered = steps > 0 || text !== "";
		if (error || !answered) {
			const reason = error ? JSON.stringify(error.error ?? error).slice(0, ERROR_TEXT_CHARS) : `opencode exit ${res.code}${endedEarly(res)}: ${res.stderr.slice(-300)}`;
			return {
				retriable: !error && !answered && events.length === 0 && res.code === 0 && !res.timedOut && !res.aborted && !signal?.aborted,
				result: {
					ok: false,
					error: malformedLines > 0 ? `${reason} (${malformedLines} malformed output lines dropped)` : reason,
					durationMs: res.durationMs,
					timedOut: res.timedOut,
					...dropped
				}
			};
		}
		const sessionId = events.find((event) => event.sessionID)?.sessionID ?? null;
		return {
			retriable: false,
			result: {
				ok: true,
				text,
				turns: steps,
				sessionId,
				harnessCostUsd,
				usageByModel: [{
					model: id,
					tokens,
					cacheWriteTtlKnown: false,
					harnessCostUsd
				}],
				durationMs: res.durationMs,
				...dropped
			}
		};
	};
	try {
		for (let count = 1;; count += 1) {
			const { result, retriable } = await attempt();
			if (!retriable || count >= EMPTY_RESULT_ATTEMPTS) return result;
			await new Promise((resolve) => setTimeout(resolve, EMPTY_RESULT_RETRY_MS));
		}
	} finally {
		if (agentDir && !configDir) removeTempDir(agentDir);
	}
}
/** Validates the id, reads `opencode session export <id>` and parses it: the one spawn path the session reader shares. */
async function opencodeSessionExport(sessionId) {
	if (!/^ses_[A-Za-z0-9]+$/.test(sessionId)) return {
		ok: false,
		error: "invalid session id"
	};
	const res = await spawnCli("opencode", [
		"session",
		"export",
		sessionId
	]);
	try {
		return {
			ok: true,
			session: JSON.parse(res.stdout)
		};
	} catch {
		return {
			ok: false,
			error: `export failed: ${res.stderr.slice(-300)}`
		};
	}
}
function cliExecutor(cli) {
	if (cli === "claude") return ({ model, prompt, ...options }) => runClaude(model, prompt, options);
	if (cli === "opencode") return ({ model, prompt, ...options }) => runOpencode(model, prompt, options);
	throw new Error(`unsupported cli ${cli}`);
}
function hostExec(command, args, options = {}) {
	return new Promise((resolve) => {
		const child = spawn(command, args, {
			env: cleanEnv(),
			shell: false,
			...options.cwd ? { cwd: options.cwd } : {}
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk) => stdout += chunk);
		child.stderr.on("data", (chunk) => stderr += chunk);
		child.on("error", (error) => resolve({
			code: -1,
			stdout,
			stderr: String(error)
		}));
		child.on("close", (code) => resolve({
			code,
			stdout,
			stderr
		}));
	});
}
export { projectsOf as C, memoryLayerOf as S, describeAgent as _, Factory as a, errorMessage as b, round as c, readQuestions as d, TIERS as f, tierModels as g, saveTierModels as h, opencodeSessionExport as i, runReport as l, readTierModels as m, cliModelId as n, parseBackend as o, parseTierModelsEnv as p, hostExec as r, parseCli as s, cliExecutor as t, subgraphCosts as u, marketplaceDir as v, homeEnvNote as w, loadFactoryConfig as x, DEFAULT_TIER_MODELS as y };
