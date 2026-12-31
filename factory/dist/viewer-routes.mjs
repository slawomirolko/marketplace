import { $ as object, At as writeFileAtomic, B as ZodObject, C as appendMeasurements, Ct as homeDataDir, D as readMeasurements, Dt as readSources, E as readAttachment, Et as readJsonFile, F as ZodBoolean, G as array, H as ZodString, I as ZodDefault, K as boolean, M as require_dist, N as mustache, O as writeAttachment, P as ZodArray, Q as number, R as ZodNullable, S as withEach, T as isSessionTool, Tt as longPath, U as _enum, V as ZodOptional, _ as isParseSpec, a as defaultLedgerFile, b as readPath, bt as FACTORY_DIR, c as recordApproval, d as workflowOf, f as workflowsDir, g as loadWorkflowSpecs, h as loadWorkflowDir, i as defaultApprovalsFile, k as validate, l as loadedWorkflows, m as listWorkflowFiles, n as charToTokens, o as readApprovalSteps, ot as toJSONSchema, p as expandWorkflowDir, rt as string, s as readAuditLedger, t as auditOpenCode, u as workflowLabel, v as parseContract, w as isSessionId, wt as loadHomeEnv, x as whenClauses, y as evaluateWhen, z as ZodNumber } from "./opencode-audit.mjs";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { execFileSync, spawn } from "node:child_process";
import crypto, { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import http from "node:http";
import net from "node:net";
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
function text$1(value) {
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
		const key = `${text$1(event.node)}|${text$1(event.agentId)}`;
		if (event.type === "work_offered") offered.set(key, ms(event.at));
		if (event.type === "agent_completed" && event.backend === "delegate" && offered.has(key)) {
			waits.push({
				node: text$1(event.node),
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
			error: text$1(event.error).slice(0, 500)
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
			node: text$1(e.node),
			reason: text$1(e.reason)
		})),
		budget: events.filter((e) => e.type === "budget_threshold" || e.type === "budget_exceeded").map((e) => ({
			level: e.type === "budget_exceeded" ? "exceeded" : text$1(e.level),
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
	else fs.writeFileSync(target, `---\n${definition.frontmatter}\n---\n\n${definition.prompt}\n`);
	return dir;
}
/**
* An agent's front matter with `external_directory` limited to `dirs` and the temp folder, and `edit` and `bash` denied
* when the step does not give that tool (as the Claude backend allows only the step's tools); its other fields stay as written.
*/
function limitedFrontmatter(frontmatter, tools, dirs) {
	const front = (0, import_dist.parse)(frontmatter) ?? {};
	const permission = typeof front.permission === "object" && front.permission !== null ? front.permission : {};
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
	const withheld = /* @__PURE__ */ new Set(["FACTORY_TOKEN", ...homeEnv.loaded]);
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
				...agentDir ? { OPENCODE_CONFIG_DIR: agentDir } : {}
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
// src/model-discovery.ts
/** How long a discovered model list is reused: a CLI lists the same models between runs. */
var CACHE_MS = 3e4;
/** How long a CLI may take to list its models before the discovery gives up. */
var DISCOVERY_TIMEOUT_MS = 5e3;
var cache = /* @__PURE__ */ new Map();
var inFlight = /* @__PURE__ */ new Map();
/** Lists the models of one CLI. It never waits on stdin, never outlives the timeout, and a failure is null, not a crash. */
var hostModels = (command, args) => new Promise((resolve) => {
	const child = spawn(command, args, {
		stdio: [
			"ignore",
			"pipe",
			"pipe"
		],
		shell: false
	});
	let stdout = "";
	let settled = false;
	const finish = (result) => {
		if (settled) return;
		settled = true;
		clearTimeout(timer);
		resolve(result);
	};
	const timer = setTimeout(() => {
		child.kill("SIGKILL");
		finish({
			code: null,
			stdout
		});
	}, DISCOVERY_TIMEOUT_MS);
	child.stdout.on("data", (chunk) => stdout += chunk);
	child.on("error", () => finish({
		code: -1,
		stdout
	}));
	child.on("close", (code) => finish({
		code,
		stdout
	}));
});
/**
* The model ids the CLI of a backend lists, or null when it cannot list them (an older CLI, a signed-out
* install, a backend without discovery). Null means "cannot check", never "nothing available"; an empty list
* means the CLI answered that it knows no model.
*/
async function availableModels(cli, exec = hostModels) {
	if (cli !== "opencode" && cli !== "claude") return null;
	const cached = cache.get(cli);
	if (cached && Date.now() - cached.at < CACHE_MS) return cached.models;
	const running = inFlight.get(cli);
	if (running) return running;
	const request = (async () => {
		const result = cli === "opencode" ? await exec("opencode", ["models"]) : {
			code: 1,
			stdout: ""
		};
		const models = result.code === 0 ? [...new Set(result.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))].sort() : null;
		cache.set(cli, {
			at: Date.now(),
			models
		});
		inFlight.delete(cli);
		return models;
	})();
	inFlight.set(cli, request);
	return request;
}
// src/csp.ts
var NONCE_PLACEHOLDER = "FACTORYCSPNONCEPLACEHOLD";
function createNonce() {
	return randomBytes(18).toString("base64");
}
function cspHeader(nonce) {
	return [
		"default-src 'self'",
		`script-src 'self' 'nonce-${nonce}'`,
		`style-src 'self' 'nonce-${nonce}'`,
		"img-src 'self' data:",
		"font-src 'self'",
		"connect-src 'self' ws://127.0.0.1:* ws://localhost:*",
		"object-src 'none'",
		"base-uri 'none'",
		"form-action 'none'",
		"frame-ancestors 'none'"
	].join("; ");
}
function isHtml(res) {
	return String(res.getHeader("content-type") ?? "").includes("text/html");
}
function cspMiddleware({ nonceFactory = createNonce } = {}) {
	return (_req, res, next) => {
		const nonce = nonceFactory();
		const end = res.end.bind(res);
		res.end = (chunk, ...rest) => {
			if (!chunk || !isHtml(res)) return end(chunk, ...rest);
			const html = (Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk)).replaceAll(NONCE_PLACEHOLDER, nonce);
			if (!res.headersSent) {
				res.setHeader("Content-Security-Policy", cspHeader(nonce));
				res.removeHeader("Content-Length");
			}
			return end(html, ...rest);
		};
		next();
	};
}
// src/run-timing.ts
var LIVE_STATUSES = /* @__PURE__ */ new Set([
	"running",
	"waiting_for_user",
	"waiting_for_client"
]);
var PASS_END = /* @__PURE__ */ new Set([
	"node_completed",
	"node_failed",
	"node_skipped",
	"supervisor_completed",
	"supervisor_failed"
]);
/** The passes and calls of a run with their active time, user-wait time and ledger cost. */
function runTimeline(run) {
	const passes = computePasses(run);
	return {
		passes: passes.map((pass) => ({
			...pass,
			records: pass.records.length
		})),
		calls: computeCalls(run, passes)
	};
}
function computePasses(run) {
	const passes = [];
	const open = /* @__PURE__ */ new Map();
	for (const event of run.events) {
		if (typeof event.node !== "string") continue;
		if (event.type === "node_started" || event.type === "supervisor_started") {
			const pass = {
				node: event.node,
				visit: typeof event.visit === "number" ? event.visit : null,
				startedAt: event.at,
				endedAt: null,
				status: "running",
				agents: [],
				records: [],
				durationMs: null,
				waitMs: 0
			};
			passes.push(pass);
			open.set(event.node, pass);
			continue;
		}
		const pass = open.get(event.node);
		if (!pass) continue;
		applyPassEvent(pass, event, open);
	}
	for (const record of run.ledger) (passes.findLast((candidate) => candidate.node === record.nodePath && candidate.startedAt <= record.at) ?? passes.find((candidate) => candidate.node === record.nodePath))?.records.push(record);
	const waits = userWaits(run.events);
	for (const pass of passes) {
		const time = activeTime(pass.startedAt, pass.endedAt, waits);
		pass.durationMs = time.durationMs ?? summed(pass.records).durationMs;
		pass.waitMs = time.waitMs;
		for (const agent of pass.agents) Object.assign(agent, activeTime(agent.startedAt, agent.endedAt, waits));
	}
	return passes;
}
function applyPassEvent(pass, event, open) {
	const agentId = typeof event.agentId === "string" ? event.agentId : void 0;
	if ((event.type === "agent_started" || event.type === "work_offered") && agentId) {
		if (!pass.agents.some((agent) => agent.id === agentId && agent.endedAt === null)) pass.agents.push({
			id: agentId,
			startedAt: event.at,
			endedAt: null,
			status: "running",
			durationMs: null,
			waitMs: 0
		});
	} else if (event.type === "agent_completed" || event.type === "agent_failed") {
		const agent = pass.agents.findLast((candidate) => candidate.id === agentId && candidate.endedAt === null);
		if (agent) Object.assign(agent, {
			endedAt: event.at,
			status: endStatus(event.type, null)
		});
	} else if (PASS_END.has(event.type)) {
		Object.assign(pass, {
			endedAt: event.at,
			status: endStatus(event.type, event.result)
		});
		open.delete(pass.node);
	}
}
function computeCalls(run, passes) {
	const unfinished = LIVE_STATUSES.has(run.status) ? "running" : "unfinished";
	const shownStatus = (status) => status === "running" ? unfinished : status;
	return passes.flatMap((pass) => {
		const recorded = [...new Set(pass.records.map((record) => record.agentId).filter((id) => Boolean(id)))];
		if (pass.agents.length === 0 && recorded.length > 1) return recorded.map((id) => {
			const records = pass.records.filter((record) => record.agentId === id);
			const total = summed(records);
			return {
				node: pass.node,
				agent: id,
				agentName: agentNameIn(records),
				visit: pass.visit,
				status: shownStatus(pass.status),
				startedAt: pass.startedAt,
				costUsd: total.costUsd,
				records: records.length,
				durationMs: total.durationMs,
				waitMs: 0
			};
		});
		if (new Set(pass.agents.map((agent) => agent.id)).size > 1) return pass.agents.map((agent) => {
			const records = pass.records.filter((record) => record.agentId === agent.id);
			const total = summed(records);
			return {
				node: pass.node,
				agent: agent.id,
				agentName: agentNameIn(records),
				visit: pass.visit,
				status: shownStatus(agent.status),
				startedAt: agent.startedAt,
				costUsd: total.costUsd,
				records: records.length,
				durationMs: agent.durationMs ?? total.durationMs,
				waitMs: agent.waitMs
			};
		});
		const total = summed(pass.records);
		const agent = pass.agents[0]?.id ?? pass.records.find((record) => record.agentId)?.agentId ?? null;
		return [{
			node: pass.node,
			agent,
			agentName: agentNameIn(pass.records),
			visit: pass.visit,
			status: shownStatus(pass.status),
			startedAt: pass.startedAt,
			costUsd: total.costUsd,
			records: pass.records.length,
			durationMs: pass.durationMs,
			waitMs: pass.waitMs
		}];
	});
}
function agentNameIn(records) {
	return records.find((record) => record.agentName)?.agentName ?? null;
}
function endStatus(type, result) {
	if (type === "node_failed" || type === "agent_failed" || type === "supervisor_failed") return "failed";
	if (type === "node_skipped") return "skipped";
	if (typeof result === "string" && result.includes("skipped: switch off")) return "switched off";
	return "done";
}
function elapsed(from, to) {
	if (!to) return null;
	const milliseconds = Date.parse(to) - Date.parse(from);
	return Number.isFinite(milliseconds) && milliseconds >= 0 ? milliseconds : null;
}
/** Spans in which the run stood still for the user: a question (needs_input) or a budget pause, each up to its run_resumed. */
function userWaits(events) {
	const spans = [];
	let from = null;
	for (const event of events) if (event.type === "needs_input" || event.type === "budget_threshold" && event.level === "pause") from ??= Date.parse(event.at);
	else if (event.type === "run_resumed" && from !== null) {
		spans.push({
			from,
			to: Date.parse(event.at)
		});
		from = null;
	}
	return spans;
}
function activeTime(from, to, waits) {
	const total = elapsed(from, to);
	if (total === null) return {
		durationMs: null,
		waitMs: 0
	};
	const start = Date.parse(from);
	const end = start + total;
	const waitMs = waits.reduce((sum, wait) => sum + Math.max(0, Math.min(end, wait.to) - Math.max(start, wait.from)), 0);
	return {
		durationMs: total - waitMs,
		waitMs
	};
}
function summed(records) {
	const costUsd = records.some((record) => record.costUsd == null) ? null : round(records.reduce((sum, record) => sum + (record.costUsd ?? 0), 0));
	const timed = records.filter((record) => typeof record.durationMs === "number");
	return {
		costUsd,
		durationMs: timed.length ? timed.reduce((sum, record) => sum + (record.durationMs ?? 0), 0) : null
	};
}
// src/fields.ts
/** The given fields without the empty ones (undefined, null, false, 0 or ""), for optional fields that are left out instead of set to nothing. */
function definedFields(fields) {
	return Object.fromEntries(Object.entries(fields).filter(([, value]) => Boolean(value)));
}
// src/projects.ts
var ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
var SKIP = /* @__PURE__ */ new Set([
	"node_modules",
	".git",
	"dist",
	"build",
	"bin",
	"obj",
	"target",
	".venv",
	"venv"
]);
/** The registry file. It lives in the user's factory home, never in a repository. */
function projectsFile() {
	return process.env.FACTORY_PROJECTS_FILE ?? path.join(homeDataDir(), "projects.json");
}
/** The registry; a missing file is an empty one. A file that cannot be read or parsed is an error, so no change ever overwrites the projects it holds. */
function readRegistry(file = projectsFile()) {
	const raw = readJsonFile(file);
	if (raw === void 0) return {
		schemaVersion: 1,
		roots: [],
		projects: []
	};
	const projects = Array.isArray(raw.projects) ? raw.projects.filter((p) => !!p && typeof p.id === "string" && ID.test(p.id) && typeof p.path === "string") : [];
	return {
		schemaVersion: 1,
		roots: Array.isArray(raw.roots) ? raw.roots.filter((r) => typeof r === "string") : [],
		projects
	};
}
function writeRegistry(registry, file = projectsFile()) {
	writeFileAtomic(file, `${JSON.stringify(registry, null, 2)}\n`);
	return registry;
}
function sameFolder(a, b) {
	const norm = (p) => process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p);
	return norm(a) === norm(b);
}
function folder(dir, what) {
	if (typeof dir !== "string" || !dir.trim()) throw new Error(`${what} must be a folder path`);
	const full = path.resolve(dir);
	if (!fs.existsSync(full) || !fs.statSync(full).isDirectory()) throw new Error(`${what} ${full} is not a folder`);
	return full;
}
/** A kebab-case id from a folder name that no project uses yet. */
function suggestId(dir, taken) {
	const used = new Set(taken);
	const base = path.basename(path.resolve(dir)).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "project";
	const start = /^[a-z0-9]/.test(base) ? base : `p-${base}`;
	let id = start;
	for (let n = 2; used.has(id); n += 1) id = `${start}-${n}`;
	return id;
}
function listProjects(file = projectsFile()) {
	return readRegistry(file).projects;
}
function projectById(id, file = projectsFile()) {
	const project = readRegistry(file).projects.find((p) => p.id === id);
	if (!project) throw new Error(`unknown project ${id}; add it first`);
	return project;
}
function addProject(request, file = projectsFile()) {
	const registry = readRegistry(file);
	const dir = folder(request.path, "project");
	const existing = registry.projects.find((p) => sameFolder(p.path, dir));
	if (existing) throw new Error(`folder already registered as ${existing.id}`);
	if (request.id !== void 0 && !ID.test(request.id)) throw new Error("id must be kebab-case: lowercase letters, digits and -");
	if (request.id && registry.projects.some((p) => p.id === request.id)) throw new Error(`id ${request.id} is taken`);
	const project = {
		id: request.id ?? suggestId(dir, registry.projects.map((p) => p.id)),
		path: dir,
		...request.marketplace ? { marketplace: folder(request.marketplace, "marketplace") } : {}
	};
	writeRegistry({
		...registry,
		projects: [...registry.projects, project]
	}, file);
	return project;
}
function removeProject(id, file = projectsFile()) {
	const registry = readRegistry(file);
	const project = registry.projects.find((p) => p.id === id);
	if (!project) throw new Error(`unknown project ${id}`);
	writeRegistry({
		...registry,
		projects: registry.projects.filter((p) => p.id !== id)
	}, file);
	return project;
}
function addRoot(dir, file = projectsFile()) {
	const registry = readRegistry(file);
	const full = folder(dir, "root");
	if (registry.roots.some((r) => sameFolder(r, full))) return registry.roots;
	return writeRegistry({
		...registry,
		roots: [...registry.roots, full]
	}, file).roots;
}
function removeRoot(dir, file = projectsFile()) {
	const registry = readRegistry(file);
	return writeRegistry({
		...registry,
		roots: registry.roots.filter((r) => !sameFolder(r, dir))
	}, file).roots;
}
/** A linked git worktree has a `.git` file, not a folder; its main checkout is the project. The file's `gitdir:` path names `.../worktrees/<name>`, which tells a worktree apart from a submodule, whose `.git` file points into `.../modules/`. */
function isLinkedWorktree(dir) {
	const dotGit = path.join(dir, ".git");
	try {
		return fs.statSync(dotGit).isFile() && /\/worktrees\//.test(fs.readFileSync(dotGit, "utf8").replace(/\\/g, "/"));
	} catch {
		return false;
	}
}
/**
* Folders under the roots that hold at least one marker and are not registered yet.
* It never descends into a candidate, a linked worktree, a skipped folder or a hidden folder.
* Discovery only proposes; nothing is registered until the user adds a candidate.
*/
function discoverProjects(settings, roots, file = projectsFile()) {
	const registry = readRegistry(file);
	const searched = (roots ?? registry.roots).filter((root) => fs.existsSync(root));
	const taken = registry.projects.map((project) => project.id);
	const found = [];
	const visit = (dir, depth) => {
		if (isLinkedWorktree(dir)) return;
		const markers = settings.markers.filter((marker) => fs.existsSync(path.join(dir, marker)));
		if (markers.length) {
			if (!registry.projects.some((project) => sameFolder(project.path, dir)) && !found.some((candidate) => sameFolder(candidate.path, dir))) {
				const suggestedId = suggestId(dir, [...taken, ...found.map((candidate) => candidate.suggestedId)]);
				found.push({
					path: dir,
					suggestedId,
					markers
				});
			}
			return;
		}
		if (depth >= settings.maxDepth) return;
		let entries = [];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (!entry.isDirectory() || entry.name.startsWith(".") || SKIP.has(entry.name)) continue;
			visit(path.join(dir, entry.name), depth + 1);
		}
	};
	for (const root of searched) visit(path.resolve(root), 0);
	return found.sort((first, second) => first.path.localeCompare(second.path));
}
/** The run input for a registered project: its folder, its id and, when set, its marketplace. */
function projectInput(id, file = projectsFile()) {
	const project = projectById(id, file);
	if (!fs.existsSync(project.path)) throw new Error(`project ${id}: folder ${project.path} does not exist`);
	return {
		project: project.path,
		projectId: project.id,
		...definedFields({ marketplace: project.marketplace })
	};
}
/** The run input of a run started for a registered project: its folder as `project`, its id, and its marketplace unless the input names one. */
function projectScopedInput(projectId, input) {
	if (!projectId) return input;
	const scoped = projectInput(projectId);
	if (input.project && longPath(input.project) !== longPath(scoped.project)) throw new Error(`input.project is not the folder of project ${projectId}; pass one of them`);
	return {
		...definedFields({ marketplace: scoped.marketplace }),
		...input,
		project: scoped.project,
		projectId: scoped.projectId
	};
}
/** One project registry action, shared by the MCP tool and the viewer. */
function projectsAction({ action, path: dir, id, marketplace }) {
	if (action === "list") return readRegistry();
	if (action === "add") return { project: addProject({
		path: dir ?? "",
		...definedFields({
			id,
			marketplace
		})
	}) };
	if (action === "remove") return { project: removeProject(id ?? "") };
	if (action === "add_root") return { roots: addRoot(dir ?? "") };
	if (action === "remove_root") return { roots: removeRoot(dir ?? "") };
	if (action === "discover") return { candidates: discoverProjects(loadFactoryConfig().projects, dir ? [dir] : void 0) };
	throw new Error(`unknown projects action ${String(action)}`);
}
var USAGE = "usage: projects.ts list | add <folder> [--id <id>] [--marketplace <folder>] | remove <id> | roots | roots add <folder> | roots remove <folder> | discover [--root <folder>]";
/** The command line: every command prints one JSON value. */
function projectsCli(argv, file = projectsFile()) {
	const [command, ...rest] = argv;
	const flag = (name) => {
		const index = rest.indexOf(`--${name}`);
		return index >= 0 ? rest[index + 1] : void 0;
	};
	const positional = rest.filter((arg, index) => !arg.startsWith("--") && !(index > 0 && rest[index - 1]?.startsWith("--")));
	switch (command) {
		case "list": return readRegistry(file);
		case "add": return addProject({
			path: positional[0] ?? "",
			...definedFields({
				id: flag("id"),
				marketplace: flag("marketplace")
			})
		}, file);
		case "remove": return removeProject(positional[0] ?? "", file);
		case "roots":
			if (positional[0] === "add") return addRoot(positional[1] ?? "", file);
			if (positional[0] === "remove") return removeRoot(positional[1] ?? "", file);
			return readRegistry(file).roots;
		case "discover": {
			const root = flag("root");
			return discoverProjects(loadFactoryConfig().projects, root ? [root] : void 0, file);
		}
		default: throw new Error(USAGE);
	}
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) try {
	process.stdout.write(`${JSON.stringify(projectsCli(process.argv.slice(2)), null, 2)}\n`);
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(2);
}
// src/standalone.ts
var AGENT_FILE = /(agents\/opencode\/[a-z0-9-]+\.md|plugins\/[a-z0-9-]+\/agents\/[a-z0-9-]+\.md)/;
function sourceAgentFile(spec) {
	return spec.source?.match(AGENT_FILE)?.[1] ?? null;
}
function invokable(agentFile, marketplace) {
	if (agentFile.startsWith("plugins/")) return true;
	const file = path.join(marketplace, agentFile);
	if (!fs.existsSync(file)) return false;
	const mode = fs.readFileSync(file, "utf8").match(/^---[\s\S]*?^mode:\s*([a-z]+)/m)?.[1] ?? "all";
	return mode === "primary" || mode === "all";
}
function standaloneNames(specs, marketplace) {
	const owner = new Map(specs.map((s) => [s.name, sourceAgentFile(s)]));
	const inner = /* @__PURE__ */ new Set();
	for (const spec of specs) for (const node of spec.nodes) if (node.workflow && owner.get(node.workflow) !== null && owner.get(node.workflow) === owner.get(spec.name)) inner.add(node.workflow);
	return new Set(specs.filter((s) => {
		const agent = owner.get(s.name);
		if (s.source?.startsWith("factory ") && !specs.some((o) => o.nodes.some((n) => n.workflow === s.name))) return true;
		return agent !== null && agent !== void 0 && !inner.has(s.name) && invokable(agent, marketplace);
	}).map((s) => s.name));
}
function workflowOfPaths(specs, root) {
	const byName = new Map(specs.map((s) => [s.name, s]));
	const paths = /* @__PURE__ */ new Map();
	const walk = (name, prefix, stack) => {
		const spec = byName.get(name);
		if (!spec) return;
		for (const node of spec.nodes) {
			const key = `${prefix}/${node.id}`;
			paths.set(key, name);
			if (node.workflow && !stack.includes(node.workflow)) walk(node.workflow, node.kind === "group" ? prefix : key, [...stack, node.workflow]);
		}
	};
	walk(root, root, [root]);
	return paths;
}
function workflowsThatRan(specs, root, startedNodes) {
	const paths = workflowOfPaths(specs, root);
	const ran = /* @__PURE__ */ new Set();
	for (const node of startedNodes) {
		const name = paths.get(node);
		if (name) ran.add(name);
	}
	return [...ran].sort();
}
// src/sources-lock.ts
var LOCK_FILE = path.join(FACTORY_DIR, "workflows.lock.json");
var SOURCE_FILE = /agents\/opencode\/[a-z0-9-]+\.md|plugins\/[a-z0-9-]+\/agents\/[a-z0-9-]+\.md|skills\/(?:\*|[a-z0-9-]+)\/[a-z0-9-]+(?:\/SKILL\.md)?/g;
function resolveSkill(ref, marketplace) {
	if (ref.endsWith(".md")) return ref;
	const name = ref.split("/").pop();
	const category = ref.split("/")[1];
	const skills = path.join(marketplace, "skills");
	const found = (category === "*" ? fs.existsSync(skills) ? fs.readdirSync(skills) : [] : [category]).find((c) => fs.existsSync(path.join(skills, c, name, "SKILL.md")));
	return found ? `skills/${found}/${name}/SKILL.md` : `skills/${category}/${name}/SKILL.md`;
}
function sourceFiles(spec, marketplace) {
	const refs = spec.source?.match(SOURCE_FILE) ?? [];
	return [...new Set(refs.map((r) => r.startsWith("skills/") ? resolveSkill(r, marketplace) : r))].sort();
}
function fileHash(file) {
	if (!fs.existsSync(file)) return null;
	return crypto.createHash("sha256").update(fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n")).digest("hex").slice(0, 16);
}
function lockEntry(spec, marketplace, commit) {
	const files = sourceFiles(spec, marketplace);
	return files.length ? {
		commit,
		files: Object.fromEntries(files.map((f) => [f, fileHash(path.join(marketplace, f)) ?? "missing"]))
	} : null;
}
function buildLock(specs, marketplace, commit) {
	const lock = {};
	for (const spec of specs) {
		const entry = lockEntry(spec, marketplace, commit);
		if (entry) lock[spec.name] = entry;
	}
	return lock;
}
function readLock(file = LOCK_FILE) {
	return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
}
function writeLock(lock, file = LOCK_FILE) {
	const sorted = Object.fromEntries(Object.entries(lock).sort(([a], [b]) => a.localeCompare(b)));
	fs.writeFileSync(file, `${JSON.stringify(sorted, null, 2)}\n`);
}
function staleWorkflows(lock, marketplace) {
	return Object.entries(lock).flatMap(([workflow, entry]) => {
		const changed = [];
		const missing = [];
		for (const [file, hash] of Object.entries(entry.files)) {
			const now = fileHash(path.join(marketplace, file));
			if (now === null) missing.push(file);
			else if (now !== hash) changed.push(file);
		}
		return changed.length || missing.length ? [{
			workflow,
			commit: entry.commit,
			changed,
			missing
		}] : [];
	});
}
function frontmatter(file) {
	return fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";
}
function mainAgents(marketplace) {
	const found = [];
	const opencode = path.join(marketplace, "agents", "opencode");
	for (const f of fs.existsSync(opencode) ? fs.readdirSync(opencode).filter((f) => f.endsWith(".md") && f !== "README.md") : []) {
		const mode = frontmatter(path.join(opencode, f)).match(/^mode:\s*([a-z]+)/m)?.[1] ?? "all";
		if (mode === "primary" || mode === "all") found.push({
			agent: f.replace(/\.md$/, ""),
			file: `agents/opencode/${f}`,
			mode
		});
	}
	const plugins = path.join(marketplace, "plugins");
	for (const plugin of fs.existsSync(plugins) ? fs.readdirSync(plugins) : []) {
		const dir = path.join(plugins, plugin, "agents");
		for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".md")) : []) if (/^tools:.*\bAgent\b/m.test(frontmatter(path.join(dir, f)))) found.push({
			agent: f.replace(/\.md$/, ""),
			file: `plugins/${plugin}/agents/${f}`,
			mode: "plugin delegator"
		});
	}
	return found.sort((a, b) => a.agent.localeCompare(b.agent));
}
function scanMarketplace({ specs, lock, marketplace, head, exists }) {
	const mapped = new Set(specs.flatMap((s) => sourceFiles(s, marketplace)));
	const broken = specs.flatMap((s) => s.nodes.flatMap((n) => {
		return [
			n.agent,
			n.skill,
			...(n.agents ?? []).map((a) => a.agent)
		].filter((x) => typeof x === "string").filter((name) => !exists(name)).map((name) => ({
			workflow: s.name,
			node: n.id,
			name
		}));
	}));
	return {
		marketplace,
		head,
		stale: staleWorkflows(lock, marketplace),
		unmapped: mainAgents(marketplace).filter((a) => !mapped.has(a.file)),
		unlocked: specs.filter((s) => !lock[s.name] && sourceFiles(s, marketplace).length > 0).map((s) => s.name),
		broken
	};
}
async function updateMarketplace(exec, marketplace) {
	const git = async (...args) => {
		const result = await exec("git", [
			"-C",
			marketplace,
			...args
		]);
		if (result.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim().slice(-300)}`);
		return result.stdout.trim();
	};
	const branch = await git("branch", "--show-current");
	if (branch !== "main") throw new Error(`${marketplace} is on '${branch || "a detached HEAD"}', not main; nothing was pulled. Switch it to main yourself or point FACTORY_MARKETPLACE_DIR at a main checkout.`);
	if (await git("status", "--porcelain", "--untracked-files=no")) throw new Error(`${marketplace} has uncommitted changes; nothing was pulled.`);
	const before = await git("rev-parse", "HEAD");
	await git("fetch", "--quiet", "origin", "main");
	await git("merge", "--ff-only", "origin/main");
	const after = await git("rev-parse", "HEAD");
	return {
		marketplace,
		before,
		after,
		changedFiles: before === after ? [] : (await git("diff", "--name-only", before, after)).split(/\r?\n/).filter(Boolean)
	};
}
function lockWorkflows({ workflows, marketplace, commit, names, sources }) {
	const specs = loadWorkflowSpecs(workflows);
	const accepted = new Set(names);
	for (const spec of specs) if (sourceFiles(spec, marketplace).some((f) => sources.includes(f))) accepted.add(spec.name);
	const file = path.join(path.dirname(workflows), "workflows.lock.json");
	const lock = readLock(file);
	for (const spec of specs.filter((s) => accepted.has(s.name))) {
		const entry = lockEntry(spec, marketplace, commit);
		if (entry) lock[spec.name] = entry;
	}
	writeLock(lock, file);
	return specs.map((s) => s.name).filter((name) => accepted.has(name)).sort();
}
function flag(args, name) {
	const index = args.indexOf(`--${name}`);
	return index >= 0 ? args[index + 1] : void 0;
}
function list(value) {
	return (value ?? "").split(",").map((v) => v.trim()).filter(Boolean);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const [command, ...args] = process.argv.slice(2);
	const marketplace = path.resolve(flag(args, "marketplace") ?? marketplaceDir());
	const workflows = path.resolve(flag(args, "workflows") ?? path.join(FACTORY_DIR, "workflows"));
	const head = () => execFileSync("git", [
		"-C",
		marketplace,
		"rev-parse",
		"HEAD"
	], {
		encoding: "utf8",
		stdio: [
			"ignore",
			"pipe",
			"pipe"
		]
	}).trim();
	if (command === "scan") {
		const lock = readLock(path.join(path.dirname(workflows), "workflows.lock.json"));
		console.log(JSON.stringify(scanMarketplace({
			specs: loadWorkflowSpecs(workflows),
			lock,
			marketplace,
			head: head(),
			exists: (name) => describeAgent(name) !== null
		})));
	} else if (command === "lock") console.log(JSON.stringify({ locked: lockWorkflows({
		workflows,
		marketplace,
		commit: flag(args, "commit") ?? head(),
		names: list(flag(args, "names")),
		sources: list(flag(args, "sources"))
	}) }));
	else {
		const commit = command ?? head();
		const lock = buildLock(loadWorkflowSpecs(workflows), marketplace, commit);
		writeLock(lock);
		console.log(`${Object.keys(lock).length} workflows locked against ${marketplace} at ${commit} in ${LOCK_FILE}`);
	}
}
// src/contract.ts
var OPERATION_CONTRACTS = {
	"builtin.gate": object({
		enabled: boolean(),
		required: boolean()
	}),
	"builtin.verdicts": object({
		attempt: number(),
		total: number(),
		passed: number(),
		failed: number(),
		all: boolean(),
		failures: array(object({
			key: string(),
			verdict: string(),
			detail: string()
		})),
		summary: string()
	}),
	"builtin.opencodeAudit": object({
		blocks: array(object({
			id: string(),
			file: string(),
			chars: number(),
			tokens: number(),
			owner: _enum(["marketplace", "project-local"]),
			layer: _enum([
				"project-rules",
				"skill-catalogue",
				"agent-prompt",
				"memory"
			]),
			agents: array(string()),
			onDemandChars: number()
		})),
		findings: array(object({
			rule: string(),
			file: string(),
			detail: string(),
			severity: string(),
			estTokens: number()
		})),
		total: number(),
		fixedTokens: number(),
		memoryTokens: number(),
		onDemandTokens: number(),
		unmeasured: array(string())
	}),
	"builtin.opencodeCompare": object({
		beforeTokens: number(),
		afterTokens: number(),
		savedTokens: number(),
		savedPercent: number(),
		improved: boolean()
	}),
	"builtin.planFiles": object({
		hasUi: boolean(),
		htmlFile: string(),
		hasLink: boolean(),
		hasArchitecture: boolean(),
		diagrams: number(),
		steps: number(),
		arrows: number(),
		zoomed: boolean(),
		filtered: boolean(),
		ok: boolean()
	}),
	"list.count": object({
		counts: array(object({
			value: string(),
			count: number()
		})),
		total: number()
	})
};
function contractJson() {
	const toJson = (contracts) => Object.fromEntries(Object.entries(contracts).map(([name, schema]) => [name, toJSONSchema(schema, { unrepresentable: "any" })]));
	return { operations: toJson(OPERATION_CONTRACTS) };
}
function unwrap(schema) {
	let current = schema;
	while (current instanceof ZodOptional || current instanceof ZodNullable || current instanceof ZodDefault) current = current.unwrap();
	return current;
}
function missingField(schema, segments) {
	let current = unwrap(schema);
	for (const [index, segment] of segments.entries()) if (current instanceof ZodObject) {
		const next = current.shape[segment];
		if (!next) return segments.slice(0, index + 1).join(".");
		current = unwrap(next);
	} else if (current instanceof ZodArray) {
		if (segment === "length") return null;
		const element = unwrap(current.element);
		if (!/^\d+$/.test(segment)) {
			const field = element instanceof ZodObject ? element.shape[segment] : void 0;
			if (!field) return segments.slice(0, index + 1).join(".");
			current = unwrap(field);
			continue;
		}
		current = element;
	} else if (current instanceof ZodString) return segment === "length" ? null : segments.slice(0, index + 1).join(".");
	else if (current instanceof ZodBoolean || current instanceof ZodNumber) return segments.slice(0, index + 1).join(".");
	else return null;
	return null;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(JSON.stringify(contractJson(), null, 2));
// src/state-refs.ts
var CONTEXT_ROOTS = /* @__PURE__ */ new Set([
	"answers",
	"input",
	"switches"
]);
var CONDITION_PATH = /^\s*([a-zA-Z0-9_./-]+)\s*(==|!=|>=|<=|>|<)/;
function templateNames(template) {
	const names = [];
	const walk = (tokens) => {
		for (const token of tokens) {
			if ([
				"name",
				"&",
				"#",
				"^"
			].includes(token[0])) names.push(token[1]);
			if (token[4]) walk(token[4]);
		}
	};
	walk(mustache.parse(template));
	return names;
}
function keyOf(node) {
	return node.localId ?? node.id;
}
function nodesInScope(spec, scope) {
	return new Map(spec.nodes.filter((n) => n.scope === scope).map((n) => [keyOf(n), n]));
}
function agentIds(node) {
	if (node.agentsFrom) return null;
	if (node.agents?.length) return node.agents.map((a) => a.id);
	return [keyOf(node)];
}
function checkFields(spec, node, segments) {
	if (node.kind === "interrupt") return segments.length === 0 || segments[0] === "answer" ? null : `${keyOf(node)} is a question; it sets only answer`;
	if (node.kind === "call") {
		if (node.scope !== void 0 || segments.length === 0) return null;
		const inner = nodesInScope(spec, node.id).get(segments[0]);
		return inner ? checkFields(spec, inner, segments.slice(1)) : `call ${keyOf(node)} has no step ${segments[0]}`;
	}
	if (node.kind === "llm") {
		if (!node.parse) return `${keyOf(node)} has no parse:, so it stores nothing in state`;
		if (segments.length === 0) return null;
		const ids = agentIds(node);
		if (ids && !ids.includes(segments[0])) return `${keyOf(node)} stores results by agent id (${ids.join(", ")}), not ${segments[0]}`;
		const contract = isParseSpec(node.parse) ? parseContract(node.parse) : void 0;
		const missing = contract ? missingField(contract, segments.slice(1)) : null;
		return missing ? `parser ${typeof node.parse === "string" ? node.parse : JSON.stringify(node.parse)} does not set ${missing}` : null;
	}
	if (node.kind === "script" && node.op) {
		const contract = OPERATION_CONTRACTS[node.op];
		const missing = contract ? missingField(contract, segments) : null;
		return missing ? `operation ${node.op} does not set ${missing}` : null;
	}
	return null;
}
function checkPath(spec, scope, dotted) {
	const [root, ...rest] = dotted.split(".");
	if (!root) return null;
	const node = nodesInScope(spec, scope).get(root);
	if (!node) return `no step ${root} in this scope sets state`;
	return checkFields(spec, node, rest);
}
function stateReferenceErrors(spec) {
	const errors = [];
	const report = (node, where, dotted, problem) => {
		if (problem) errors.push(`${spec.name}: ${node} ${where} reads ${dotted}: ${problem}`);
	};
	const templates = (node) => [
		...node.prompt ? [["prompt", node.prompt]] : [],
		...node.question ? [["question", node.question.text], ["question id", node.question.id]] : [],
		...(node.dirs ?? []).map((d) => ["dirs", d]),
		...node.workspace ? [["workspace", node.workspace]] : [],
		...Object.entries(node.with ?? {}).filter(([, v]) => typeof v === "string" && v.includes("{{")).map(([k, v]) => [`with.${k}`, v]),
		...Object.values(node.input ?? {}).map((v) => ["input", v])
	];
	for (const node of spec.nodes) {
		for (const [where, template] of templates(node)) {
			let names;
			try {
				names = templateNames(template);
			} catch (error) {
				errors.push(`${spec.name}: ${node.id} ${where}: ${error.message}`);
				continue;
			}
			for (const name of names.map((n) => n.replace(/^each\./, "")).filter((n) => n.startsWith("state."))) report(node.id, where, name, checkPath(spec, node.scope, name.slice(6)));
		}
		for (const [where, dotted] of [
			["agentsFrom", node.agentsFrom],
			["allowedFrom", node.question?.allowedFrom],
			["itemsFrom", node.question?.itemsFrom]
		]) if (dotted) report(node.id, where, dotted, checkPath(spec, node.scope, dotted.replace(/^state\./, "")));
	}
	const scopeOf = new Map(spec.nodes.map((n) => [n.id, n.scope]));
	for (const edge of spec.edges) for (const clause of edge.when ? whenClauses(edge.when) : []) {
		const dotted = clause.match(CONDITION_PATH)?.[1];
		if (!dotted || CONTEXT_ROOTS.has(dotted.split(".")[0])) continue;
		report(edge.from, `edge to ${edge.to} (when)`, dotted, checkPath(spec, scopeOf.get(edge.from), dotted));
	}
	return [...new Set(errors)];
}
// src/validate-workflows.ts
var marketplaceAgentExists = (name) => describeAgent(name) !== null;
/** The rules of one workflow file: its schema, its name, its descriptions and the agents and skills it names. */
function checkFile(dir, file, agentExists, errors) {
	try {
		const spec = (0, import_dist.parse)(fs.readFileSync(path.join(dir, file), "utf8"));
		const result = validate("workflow", spec);
		if (!result.valid) errors.push(...result.errors.map((e) => `${file}: ${e}`));
		if (spec.name !== file.replace(/\.ya?ml$/, "")) errors.push(`${file}: name ${spec.name} does not match the file name`);
		if (!spec.description) errors.push(`${file}: workflow has no description`);
		for (const node of spec.nodes ?? []) {
			if (!node.description) errors.push(`${file}: node ${node.id} has no description`);
			if (node.required && !node.enabledWhen) errors.push(`${file}: node ${node.id}: required is only for a switched subgraph (enabledWhen)`);
			for (const name of [
				node.agent,
				node.skill,
				...(node.agents ?? []).map((a) => a.agent)
			]) if (typeof name === "string" && !agentExists(name)) errors.push(`${file}: node ${node.id}: agent or skill ${name} is not in the marketplace`);
		}
		for (const edge of spec.edges ?? []) if ((spec.edges ?? []).filter((e) => e.from === edge.from).length > 1 && !edge.description) errors.push(`${file}: edge ${edge.from} -> ${edge.to} branches without a description`);
		return spec;
	} catch (error) {
		errors.push(`${file}: ${error instanceof Error ? error.message : String(error)}`);
		return null;
	}
}
/** The workflow names the folder inlines as a group or a subgraph: their state references are checked with their parent. */
function inlinedFrom(specs) {
	return new Set(specs.flatMap((s) => (s.nodes ?? []).flatMap((n) => (n.kind === "group" || n.kind === "subgraph") && n.workflow ? [n.workflow] : [])));
}
/** The static check of one workflow of a folder: the rules of its file, then its load and, for a root, its state references. */
function checkWorkflow(dir, name, agentExists = marketplaceAgentExists) {
	const errors = [];
	const file = listWorkflowFiles(dir).find((candidate) => candidate.replace(/\.ya?ml$/, "") === name);
	if (!file) return {
		ok: false,
		errors: [`no workflow file ${name}.yaml in ${dir}`],
		workflows: 0
	};
	const spec = checkFile(dir, file, agentExists, errors);
	try {
		loadWorkflowDir(dir);
		if (!inlinedFrom(listWorkflowFiles(dir).flatMap((other) => {
			try {
				return [(0, import_dist.parse)(fs.readFileSync(path.join(dir, other), "utf8"))];
			} catch {
				return [];
			}
		})).has(name)) {
			const expanded = expandWorkflowDir(dir).get(name);
			if (expanded) errors.push(...stateReferenceErrors(expanded).map((e) => `state reference: ${e}`));
		}
	} catch (error) {
		errors.push(`load (an unknown operation or parser needs engine work): ${error instanceof Error ? error.message : String(error)}`);
	}
	return {
		ok: errors.length === 0,
		errors,
		workflows: spec ? 1 : 0
	};
}
function checkWorkflows(dir, agentExists = marketplaceAgentExists) {
	const errors = [];
	const files = listWorkflowFiles(dir);
	const specs = [];
	for (const file of files) {
		const spec = checkFile(dir, file, agentExists, errors);
		if (spec) specs.push(spec);
	}
	try {
		loadWorkflowDir(dir);
		const inlined = inlinedFrom(specs);
		for (const [name, spec] of expandWorkflowDir(dir)) if (!inlined.has(name)) errors.push(...stateReferenceErrors(spec).map((e) => `state reference: ${e}`));
	} catch (error) {
		errors.push(`load (an unknown operation or parser needs engine work): ${error instanceof Error ? error.message : String(error)}`);
	}
	return {
		ok: errors.length === 0,
		errors,
		workflows: specs.length
	};
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const dir = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "workflows"));
	const result = checkWorkflows(dir);
	for (const error of result.errors) console.error(error);
	console.log(result.ok ? `workflows ok: ${result.workflows} files in ${dir}` : `${result.errors.length} problems in ${dir}`);
	process.exitCode = result.ok ? 0 : 1;
}
// src/session-codex.ts
var ROLLOUT_SOURCE = "codex rollout";
var NO_TOKENS_REASON$1 = "The rollout holds no token usage record.";
var NO_META_REASON = "The rollout holds no session_meta line.";
var DEFAULT_MAX_SESSIONS$1 = 25;
var DEFAULT_CACHE_MS$1 = 3e4;
var HEAD_BYTES = 65536;
var TAIL_BYTES = 2097152;
var ROLLOUT_SCAN_LIMIT = 200;
var MAX_FOLDER_DEPTH = 7;
function parseLine(line) {
	try {
		const value = JSON.parse(line);
		if (!value || typeof value !== "object") return null;
		const record = value;
		const payload = record.payload && typeof record.payload === "object" ? record.payload : {};
		return {
			timestamp: typeof record.timestamp === "string" ? record.timestamp : null,
			type: typeof record.type === "string" ? record.type : "",
			payload
		};
	} catch {
		return null;
	}
}
function numberOrNull$1(value) {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function textOf$1(value) {
	return typeof value === "string" ? value : null;
}
function counterOf(usage, key) {
	return numberOrNull$1(usage[key]);
}
function usageOf(payload) {
	return payload.usage && typeof payload.usage === "object" ? payload.usage : {};
}
function indexFieldsOf(indexRow) {
	if (!indexRow || typeof indexRow !== "object") return {
		id: null,
		title: null,
		updatedAt: null
	};
	const row = indexRow;
	return {
		id: textOf$1(row.id),
		title: textOf$1(row.thread_name),
		updatedAt: textOf$1(row.updated_at)
	};
}
function measurementOf(record, session) {
	return {
		tool: "codex",
		projectPath: session.projectPath,
		sessionId: session.sessionId,
		requestId: record.requestId,
		model: record.model,
		at: record.at,
		state: null,
		inputTokens: counterOf(record.usage, "input_tokens"),
		outputTokens: counterOf(record.usage, "output_tokens"),
		reasoningTokens: counterOf(record.usage, "reasoning_output_tokens"),
		cacheReadTokens: counterOf(record.usage, "cached_input_tokens"),
		cacheWriteTokens: counterOf(record.usage, "cache_write_input_tokens"),
		costUsd: null,
		contextSources: [],
		provenance: "measured",
		source: ROLLOUT_SOURCE
	};
}
/**
* Reads one Codex rollout: `session_meta` names the session and the project, `turn_context` names the model of the
* records that follow it, and each `token_usage_record` is one request. Unknown and malformed lines are skipped.
*/
function parseCodexSession(lines, indexRow) {
	let sessionId = "";
	let projectPath = null;
	let model = null;
	let hasMeta = false;
	const records = [];
	const seen = /* @__PURE__ */ new Set();
	for (const line of lines) {
		const parsed = parseLine(line);
		if (!parsed) continue;
		if (parsed.type === "session_meta") {
			hasMeta = true;
			const id = textOf$1(parsed.payload.session_id);
			if (id !== null) sessionId = id;
			projectPath = textOf$1(parsed.payload.cwd);
		} else if (parsed.type === "turn_context") model = textOf$1(parsed.payload.model) ?? model;
		else if (parsed.type === "token_usage_record") {
			const requestId = textOf$1(parsed.payload.response_id);
			if (requestId === null || seen.has(requestId)) continue;
			seen.add(requestId);
			records.push({
				requestId,
				at: parsed.timestamp,
				usage: usageOf(parsed.payload),
				model
			});
		}
	}
	const measurements = records.map((record) => measurementOf(record, {
		sessionId,
		projectPath
	}));
	const index = indexFieldsOf(indexRow);
	const joined = index.id === null || sessionId === "" || index.id === sessionId;
	const reason = measurements.length > 0 ? null : hasMeta ? NO_TOKENS_REASON$1 : NO_META_REASON;
	return {
		candidate: {
			tool: "codex",
			sessionId,
			projectPath,
			title: joined ? index.title : null,
			model,
			state: null,
			updatedAt: joined ? index.updatedAt : null,
			reason
		},
		measurements,
		reason
	};
}
function readHead(file, bytes) {
	const descriptor = fs.openSync(file, "r");
	try {
		const buffer = Buffer.alloc(bytes);
		const read = fs.readSync(descriptor, buffer, 0, bytes, 0);
		return buffer.subarray(0, read).toString("utf8");
	} finally {
		fs.closeSync(descriptor);
	}
}
function readTail(file, bytes, size) {
	const descriptor = fs.openSync(file, "r");
	try {
		const buffer = Buffer.alloc(bytes);
		const read = fs.readSync(descriptor, buffer, 0, bytes, Math.max(0, size - bytes));
		return buffer.subarray(0, read).toString("utf8");
	} finally {
		fs.closeSync(descriptor);
	}
}
/** The rollout lines, bounded: the head keeps the session and turn lines, the tail the newest token records. */
function readRolloutLines(file) {
	const { size } = fs.statSync(file);
	if (size <= 2162688) return fs.readFileSync(file, "utf8").split(/\r?\n/);
	return [...readHead(file, HEAD_BYTES).split(/\r?\n/), ...readTail(file, TAIL_BYTES, size).split(/\r?\n/)];
}
/** The rollout files under a Codex home, newest first, at most the scan limit. */
function rolloutFiles(codexHome) {
	const root = path.join(codexHome, "sessions");
	const found = [];
	if (!fs.existsSync(root)) return found;
	const walk = (dir, depth) => {
		if (depth > MAX_FOLDER_DEPTH || found.length >= ROLLOUT_SCAN_LIMIT) return;
		let entries;
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (found.length >= ROLLOUT_SCAN_LIMIT) return;
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) walk(full, depth + 1);
			else if (entry.isFile() && /^rollout-.*\.jsonl$/.test(entry.name)) found.push(full);
		}
	};
	walk(root, 0);
	return found.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
}
function metaSessionId(file) {
	for (const line of readHead(file, HEAD_BYTES).split(/\r?\n/)) {
		const parsed = parseLine(line);
		if (parsed?.type !== "session_meta") continue;
		const id = textOf$1(parsed.payload.session_id);
		if (id !== null) return id;
	}
	return null;
}
function readIndexRows(codexHome, limit) {
	const file = path.join(codexHome, "session_index.jsonl");
	if (!fs.existsSync(file)) return [];
	const rows = [];
	for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
		if (!line) continue;
		try {
			const fields = indexFieldsOf(JSON.parse(line));
			if (fields.id !== null && isSessionId(fields.id)) rows.push({
				...fields,
				id: fields.id
			});
		} catch {}
	}
	return rows.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, limit);
}
/** The Codex reader: session_index rows joined with each rollout, bounded reads, and one measurement per response id. */
function codexSessionReader(options = {}) {
	const codexHome = options.codexHome ?? process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex");
	const now = options.now ?? Date.now;
	const maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS$1;
	const cacheMs = options.cacheMs ?? DEFAULT_CACHE_MS$1;
	let scan = null;
	function rolloutsBySession() {
		const at = now();
		if (scan && at - scan.at < cacheMs) return scan.bySession;
		const bySession = /* @__PURE__ */ new Map();
		for (const file of rolloutFiles(codexHome)) {
			const sessionId = metaSessionId(file);
			if (sessionId !== null && !bySession.has(sessionId)) bySession.set(sessionId, file);
		}
		scan = {
			at,
			bySession
		};
		return bySession;
	}
	function rolloutOf(sessionId) {
		if (options.readRollout) return options.readRollout(sessionId);
		const file = rolloutsBySession().get(sessionId);
		if (!file) return null;
		try {
			return readRolloutLines(file);
		} catch {
			return null;
		}
	}
	function readSession(sessionId, indexRow) {
		const lines = rolloutOf(sessionId);
		if (!lines) return null;
		const result = parseCodexSession(lines, indexRow);
		return {
			candidate: {
				...result.candidate,
				sessionId
			},
			measurements: result.measurements.map((measurement) => ({
				...measurement,
				sessionId
			})),
			reason: result.reason
		};
	}
	return {
		tool: "codex",
		async list() {
			const candidates = [];
			for (const row of readIndexRows(codexHome, maxSessions)) {
				const result = readSession(row.id, row);
				if (result) candidates.push(result.candidate);
			}
			return candidates;
		},
		async measure(sessionId) {
			return readSession(sessionId)?.measurements ?? [];
		}
	};
}
// src/session-opencode.ts
var SESSION_EXPORT_SOURCE = "opencode session export";
var NO_TOKENS_REASON = "The session export holds no assistant message with token counts.";
var NO_EXPORT_REASON = "The session export could not be read.";
var DEFAULT_MAX_SESSIONS = 25;
var DEFAULT_CACHE_MS = 3e4;
function textOf(value) {
	return typeof value === "string" ? value : null;
}
function numberOrNull(value) {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function isoOf(milliseconds) {
	const value = numberOrNull(milliseconds);
	return value === null ? null : new Date(value).toISOString();
}
function isBusyAndNewer(busy, idle) {
	return busy !== null && (idle === null || busy > idle);
}
/** Liveness from the export's own timestamps; `outcome` never takes part in it. */
function liveness(time) {
	const busy = numberOrNull(time.busy);
	const idle = numberOrNull(time.idle);
	if (isBusyAndNewer(busy, idle)) return "running";
	return idle === null ? null : "idle";
}
function parseMessage(message, session) {
	if (message.role === "user") return null;
	if (typeof message.id !== "string") return null;
	const tokens = message.tokens;
	if (!tokens || typeof tokens !== "object") return null;
	return {
		tool: "opencode",
		projectPath: session.projectPath,
		sessionId: session.sessionId,
		requestId: message.id,
		model: textOf(message.model?.id),
		at: isoOf(message.time?.created),
		state: textOf(message.finish),
		inputTokens: numberOrNull(tokens.input),
		outputTokens: numberOrNull(tokens.output),
		reasoningTokens: numberOrNull(tokens.reasoning),
		cacheReadTokens: numberOrNull(tokens.cache?.read),
		cacheWriteTokens: numberOrNull(tokens.cache?.write),
		costUsd: numberOrNull(message.cost),
		contextSources: [],
		provenance: "measured",
		source: SESSION_EXPORT_SOURCE
	};
}
/** Turns one `opencode session export` payload into its listed session and the measurements of its assistant messages. */
function parseOpencodeExport(raw) {
	const view = raw && typeof raw === "object" ? raw : {};
	const info = view.info && typeof view.info === "object" ? view.info : {};
	const time = info.time && typeof info.time === "object" ? info.time : {};
	const sessionId = textOf(info.id) ?? "";
	const projectPath = textOf(info.location?.directory);
	const candidate = {
		tool: "opencode",
		sessionId,
		projectPath,
		title: textOf(info.title),
		model: textOf(info.model?.id),
		state: liveness(time),
		updatedAt: isoOf(time.updated)
	};
	const measurements = (Array.isArray(view.messages) ? view.messages : []).map((message) => message && typeof message === "object" ? parseMessage(message, {
		sessionId,
		projectPath
	}) : null).filter((measurement) => measurement !== null);
	const reason = measurements.length > 0 ? null : NO_TOKENS_REASON;
	return {
		candidate: {
			...candidate,
			reason
		},
		measurements,
		reason
	};
}
/** A row when an export fails: the session is still listed, with the reader's reason instead of measurements. */
function failedRead(sessionId, error) {
	return {
		candidate: {
			tool: "opencode",
			sessionId,
			projectPath: null,
			title: null,
			model: null,
			state: null,
			updatedAt: null,
			reason: error || NO_EXPORT_REASON
		},
		measurements: [],
		reason: error || NO_EXPORT_REASON
	};
}
/** Reads the session ids of `opencode session list`; the rows are enriched by one export each. */
async function listOpencodeSessionIds() {
	const result = await hostExec("opencode", ["session", "list"]);
	if (result.code !== 0) return null;
	return [...result.stdout.matchAll(/ses_[A-Za-z0-9]+/g)].map((match) => match[0] ?? "").filter(Boolean);
}
/** The OpenCode reader: bounded session list, one cached export per row, and the measurements of one session. */
function opencodeSessionReader(options = {}) {
	const listSessions = options.listSessions ?? listOpencodeSessionIds;
	const exportSession = options.exportSession ?? ((sessionId) => opencodeSessionExport(sessionId));
	const now = options.now ?? Date.now;
	const maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;
	const cacheMs = options.cacheMs ?? DEFAULT_CACHE_MS;
	const cache = /* @__PURE__ */ new Map();
	async function readOne(sessionId) {
		const cached = cache.get(sessionId);
		const at = now();
		if (cached && at - cached.at < cacheMs) return cached.read;
		const result = await exportSession(sessionId);
		const read = result.ok ? parseOpencodeExport(result.session) : failedRead(sessionId, result.error);
		cache.set(sessionId, {
			at,
			read
		});
		return read;
	}
	return {
		tool: "opencode",
		async list() {
			const ids = await listSessions();
			if (!ids) throw new Error("opencode session list could not be read");
			const candidates = [];
			for (const sessionId of [...new Set(ids)].slice(0, maxSessions)) {
				const read = await readOne(sessionId);
				candidates.push(read.candidate);
			}
			return candidates;
		},
		async measure(sessionId) {
			return (await readOne(sessionId)).measurements;
		}
	};
}
// src/session-watch.ts
/** How often the ingest loop reads the attachment when the environment does not set `FACTORY_SESSION_POLL_MS`. */
var SESSION_POLL_MS = 3e3;
/** The readers of this machine: the Codex home and the OpenCode CLI, each behind its injected layer. */
function defaultSessionAdapters() {
	return {
		codex: codexSessionReader(),
		opencode: opencodeSessionReader()
	};
}
function pollMs() {
	const configured = Number(process.env.FACTORY_SESSION_POLL_MS);
	return Number.isFinite(configured) && configured > 0 ? configured : SESSION_POLL_MS;
}
/** Measures the attached session once and appends the requests the store does not hold yet. */
async function ingestAttachedSession(dataDir, adapters) {
	const attachment = readAttachment(dataDir);
	if (!attachment) return 0;
	const adapter = adapters[attachment.tool];
	if (!adapter) return 0;
	const measurements = await adapter.measure(attachment.sessionId);
	return appendMeasurements(dataDir, measurements);
}
/**
* Follows the persisted attachment: one read per tick, default 3 s, `FACTORY_SESSION_POLL_MS` overrides. The timer
* is unref'd like the interval watches, so it never keeps a process alive on its own. Returns the stop function.
*/
function startSessionIngest({ dataDir, adapters, everyMs = pollMs(), log }) {
	let running = false;
	const tick = async () => {
		if (running) return;
		running = true;
		try {
			await ingestAttachedSession(dataDir, adapters);
		} catch (error) {
			log?.(`session ingest failed: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			running = false;
		}
	};
	tick();
	const timer = setInterval(() => void tick(), everyMs);
	timer.unref();
	return () => clearInterval(timer);
}
// src/measurement-steps.ts
var REVIEW_WORKFLOW = "olko-review";
var REVIEW_AGENTS = [
	"olko-project-context",
	"olko-project-rules-check",
	"olko-review-feedback-handler",
	"olko-review-orchestrator",
	"olko-review-requirements-lens",
	"olko-review-verifier"
];
var STEP_TEMPLATES = [
	{
		id: "m1-scope",
		tool: "opencode",
		title: "Workflow-scoped tools",
		changes: "The workflow agents deny the built-in OpenCode session, worktree, model and MCP-resource tools the workflow never calls, so their tool schemas leave the request.",
		test: "factory/test/opencode-audit.test.ts"
	},
	{
		id: "m2-skills",
		tool: "opencode",
		title: "Skill catalogue allow list",
		changes: "Every agent of the workflow grants its skills with a \"*\": deny entry followed by an explicit allow list, and the granted skill descriptions are shortened to their first sentence.",
		test: "factory/test/opencode-audit.test.ts"
	},
	{
		id: "m3-mcp",
		tool: "opencode",
		title: "MCP server scope",
		changes: "The declared MCP server set is removed from the stage mirror, so its tool schemas do not load before the first turn.",
		test: "factory/test/opencode-audit.test.ts"
	},
	{
		id: "m4-memory",
		tool: "opencode",
		title: "Scoped frozen memory",
		changes: "opencode-agent-memory is pinned to 0.3.1, and memory blocks whose owners no workflow step reaches are removed, so only the project, global and workflow memory loads.",
		test: "factory/test/opencode-ledger.test.ts"
	},
	{
		id: "m5-optimizer",
		tool: "opencode",
		title: "MCP tool allow list",
		changes: "Each workflow agent denies MCP tools no workflow prompt references, so unused MCP tool schemas leave the request while the server declaration stays.",
		test: "factory/test/opencode-audit-ops.test.ts"
	}
];
var measurementStepsFor = (workflow) => STEP_TEMPLATES.map((step) => ({
	...step,
	workflow,
	agents: step.id === "m2-skills" && workflow === REVIEW_WORKFLOW ? REVIEW_AGENTS : []
}));
measurementStepsFor(REVIEW_WORKFLOW);
// src/capture.ts
/** The project inputs one analysis stage mirrors and the environment fingerprint hashes, relative to the project. */
var MIRROR_INPUTS = [
	"AGENTS.md",
	"opencode.json",
	".opencode/agents",
	".opencode/memory",
	".agents/skills"
];
var relativePath = (root, file) => path.relative(root, file).split(path.sep).join("/");
function filesUnder(root, file) {
	if (!fs.existsSync(file)) return [];
	const stat = fs.lstatSync(file);
	if (stat.isSymbolicLink()) return [{
		path: relativePath(root, file),
		file
	}];
	if (stat.isFile()) return [{
		path: relativePath(root, file),
		file
	}];
	return fs.readdirSync(file).flatMap((name) => filesUnder(root, path.join(file, name))).sort((left, right) => left.path.localeCompare(right.path));
}
/** The mirrored inputs the project has: `AGENTS.md`, `opencode.json`, `.opencode/agents`, `.opencode/memory` and `.agents/skills`. */
function mirrorInputs(projectDir) {
	const root = path.resolve(projectDir);
	return MIRROR_INPUTS.filter((relative) => fs.existsSync(path.join(root, relative)));
}
/** Every file behind `mirrorInputs`, in path order, so the fingerprint and `changedFiles` read one list. */
function mirrorFiles(projectDir) {
	const root = path.resolve(projectDir);
	return mirrorInputs(root).flatMap((relative) => filesUnder(root, path.join(root, relative))).sort((left, right) => left.path.localeCompare(right.path));
}
/** Copies the mirrored inputs of a project into a stage mirror, keeping their project-relative paths. */
function mirrorProject(projectDir, mirrorDir) {
	const root = path.resolve(projectDir);
	for (const relative of mirrorInputs(root)) {
		const target = path.join(mirrorDir, relative);
		fs.mkdirSync(path.dirname(target), { recursive: true });
		fs.cpSync(path.join(root, relative), target, { recursive: true });
	}
}
function executable(file) {
	try {
		fs.accessSync(file, fs.constants.X_OK);
		return true;
	} catch {
		return false;
	}
}
/** The installed OpenCode: `OPENCODE_BIN`, then `PATH`, then the documented `~/.opencode/bin/opencode`. */
function openCodeBinary() {
	const configured = process.env.OPENCODE_BIN;
	if (configured) return {
		path: configured,
		executable: executable(configured)
	};
	for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
		if (!dir) continue;
		const candidate = path.join(dir, "opencode");
		if (executable(candidate)) return {
			path: candidate,
			executable: true
		};
	}
	const installed = path.join(os.homedir(), ".opencode", "bin", "opencode");
	return {
		path: installed,
		executable: executable(installed)
	};
}
/** The `opencode --version` line, or `opencode: absent` when the binary is missing or does not answer. */
function openCodeVersion() {
	const binary = openCodeBinary();
	if (!binary.executable) return "opencode: absent";
	try {
		return execFileSync(binary.path, ["--version"], {
			encoding: "utf8",
			stdio: [
				"ignore",
				"pipe",
				"ignore"
			],
			timeout: 2e4
		}).trim() || "opencode: absent";
	} catch {
		return "opencode: absent";
	}
}
var contentText = (content) => {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.map((part) => typeof part === "string" ? part : String(part?.text ?? "")).join("\n");
};
var completionChunk = (delta, finish, usage) => `data: ${JSON.stringify({
	id: "chatcmpl-capture-stub",
	object: "chat.completion.chunk",
	created: 1,
	model: "probe",
	choices: [{
		index: 0,
		delta,
		finish_reason: finish
	}],
	...usage ? { usage } : {}
})}\n\n`;
/**
* The local OpenAI-compatible capture stub: it records every request body and answers the chat completion with one
* streamed turn, because OpenCode ends a run whose stream carries no `finish_reason`.
*/
function startCaptureStub() {
	const requests = [];
	const server = http.createServer((request, response) => {
		const chunks = [];
		request.on("data", (chunk) => chunks.push(chunk));
		request.on("end", () => {
			requests.push({
				method: request.method,
				url: request.url,
				body: Buffer.concat(chunks).toString("utf8")
			});
			if (request.method === "GET" && request.url?.includes("/models")) {
				response.writeHead(200, { "content-type": "application/json" });
				response.end(JSON.stringify({
					object: "list",
					data: [{
						id: "probe",
						object: "model",
						created: 0,
						owned_by: "stub"
					}]
				}));
				return;
			}
			response.writeHead(200, {
				"content-type": "text/event-stream",
				"cache-control": "no-cache",
				connection: "keep-alive"
			});
			response.write(completionChunk({
				role: "assistant",
				content: ""
			}, null));
			response.write(completionChunk({ content: "pong" }, null));
			response.write(completionChunk({}, "stop", {
				prompt_tokens: 1,
				completion_tokens: 1,
				total_tokens: 2
			}));
			response.write("data: [DONE]\n\n");
			response.end();
		});
	});
	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			resolve({
				port: server.address().port,
				requests,
				close: () => new Promise((closed) => server.close(() => closed()))
			});
		});
	});
}
/** The last captured request that carries tool schemas, with the system message length, the tool count and the body size. */
function capturedRequest(requests) {
	const measured = [];
	for (const request of requests) {
		let parsed;
		try {
			parsed = JSON.parse(request.body);
		} catch {
			continue;
		}
		if (Array.isArray(parsed.tools) && parsed.tools.length > 0) measured.push({
			request,
			parsed
		});
	}
	const last = measured.at(-1);
	if (!last) return null;
	const system = last.parsed.messages?.find((message) => message.role === "system")?.content;
	return {
		systemChars: contentText(system).length,
		toolCount: last.parsed.tools?.length ?? 0,
		requestBytes: Buffer.byteLength(last.request.body, "utf8")
	};
}
/** The log line that reports a configured MCP server failed to start, or null when the run started them. */
function mcpStartFailure(log) {
	for (const line of log.split(/\r?\n/)) if (/mcp/i.test(line) && /fail/i.test(line)) return line.trim();
	return null;
}
/** Writes the `stub` provider that points the mirror OpenCode at the capture stub of this stage. */
function writeStubProvider(mirrorDir, port) {
	const file = path.join(mirrorDir, "opencode.json");
	let config = {};
	if (fs.existsSync(file)) config = JSON.parse(fs.readFileSync(file, "utf8"));
	config.provider = { stub: {
		npm: "@ai-sdk/openai-compatible",
		name: "Capture stub",
		options: {
			baseURL: `http://127.0.0.1:${port}/v1`,
			apiKey: "capture-stub"
		},
		models: { probe: { name: "probe" } }
	} };
	fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
}
// src/analysis-history-types.ts
var isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var isFiniteNumber = (value) => typeof value === "number" && Number.isFinite(value);
var isStringArray = (value) => Array.isArray(value) && value.every((entry) => typeof entry === "string");
var isCheck = (value) => isRecord(value) && typeof value.ok === "boolean" && typeof value.detail === "string";
var isGitAction = (value) => isRecord(value) && typeof value.action === "string" && typeof value.accepted === "boolean" && typeof value.repo === "string";
var isPullRequest = (value) => isRecord(value) && isFiniteNumber(value.number) && typeof value.title === "string" && typeof value.url === "string";
var isAnswers = (value) => isRecord(value) && Object.values(value).every((entry) => typeof entry === "string");
var isStageEvidence = (value) => {
	if (!isRecord(value)) return false;
	return (value.workflowStatus === void 0 || typeof value.workflowStatus === "string") && (value.requests === void 0 || isFiniteNumber(value.requests)) && (value.modelRequests === void 0 || isFiniteNumber(value.modelRequests)) && (value.checksPassed === void 0 || typeof value.checksPassed === "boolean") && (value.changes === void 0 || isStringArray(value.changes)) && (value.checks === void 0 || Array.isArray(value.checks) && value.checks.every(isCheck)) && (value.gitActions === void 0 || Array.isArray(value.gitActions) && value.gitActions.every(isGitAction)) && (value.pullRequests === void 0 || Array.isArray(value.pullRequests) && value.pullRequests.every(isPullRequest)) && (value.denied === void 0 || isFiniteNumber(value.denied)) && (value.answers === void 0 || isAnswers(value.answers));
};
var parseStageEvidence = (value) => {
	if (typeof value !== "string" || value.length === 0) return null;
	let parsed;
	try {
		parsed = JSON.parse(value);
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		console.warn(`analysis history: invalid stage evidence JSON: ${reason}`);
		return null;
	}
	if (!isStageEvidence(parsed)) {
		console.warn("analysis history: invalid stage evidence shape");
		return null;
	}
	return parsed;
};
// src/analysis-history-store.ts
var RUNS_SCHEMA = "CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, projectId TEXT, workflow TEXT, tool TEXT, agent TEXT, status TEXT, startedAt TEXT, finishedAt TEXT, baselineTokens INTEGER, fingerprint TEXT, error TEXT)";
var STAGES_SCHEMA = "CREATE TABLE IF NOT EXISTS stages (runId TEXT, stage TEXT, status TEXT, capturedTokens INTEGER, systemChars INTEGER, toolCount INTEGER, requestBytes INTEGER, deltaVsBaseline INTEGER, note TEXT, finishedAt TEXT, requests INTEGER, workflowStatus TEXT, checksPassed INTEGER, evidence TEXT)";
var FILES_SCHEMA = "CREATE TABLE IF NOT EXISTS runFiles (runId TEXT, path TEXT, hash TEXT)";
var STAGE_COLUMN_MIGRATIONS = [
	{
		column: "finishedAt",
		sql: "ALTER TABLE stages ADD COLUMN finishedAt TEXT"
	},
	{
		column: "requestBytes",
		sql: "ALTER TABLE stages ADD COLUMN requestBytes INTEGER"
	},
	{
		column: "requests",
		sql: "ALTER TABLE stages ADD COLUMN requests INTEGER"
	},
	{
		column: "workflowStatus",
		sql: "ALTER TABLE stages ADD COLUMN workflowStatus TEXT"
	},
	{
		column: "checksPassed",
		sql: "ALTER TABLE stages ADD COLUMN checksPassed INTEGER"
	},
	{
		column: "evidence",
		sql: "ALTER TABLE stages ADD COLUMN evidence TEXT"
	}
];
var RUN_STATUSES = /* @__PURE__ */ new Set([
	"running",
	"completed",
	"failed",
	"stopped"
]);
var STAGE_STATUSES = /* @__PURE__ */ new Set([
	"running",
	"completed",
	"failed",
	"skipped",
	"unapproved",
	"stopped"
]);
var STAGE_COLUMNS = [
	"status",
	"capturedTokens",
	"systemChars",
	"toolCount",
	"requestBytes",
	"deltaVsBaseline",
	"note",
	"finishedAt",
	"requests",
	"workflowStatus",
	"checksPassed",
	"evidence"
];
var RUN_COLUMNS = [
	"status",
	"finishedAt",
	"baselineTokens",
	"fingerprint",
	"error"
];
var text = (value) => typeof value === "string" ? value : "";
var nullableText = (value) => typeof value === "string" ? value : null;
var nullableNumber = (value) => typeof value === "number" && Number.isFinite(value) ? value : typeof value === "bigint" ? Number(value) : null;
var booleanColumnValue = (value) => {
	if (value === void 0 || value === null) return null;
	return value ? 1 : 0;
};
var evidenceColumnValue = (value) => value === void 0 || value === null ? null : JSON.stringify(value);
var statusOf = (value, known) => typeof value === "string" && known.has(value) ? value : "unknown";
var historyFile = (projectDir) => path.join(path.resolve(projectDir), ".factory", "analysis.db");
var hashFile = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
var mirrorHashes = (projectDir) => mirrorFiles(projectDir).map(({ path: relative, file }) => ({
	path: relative,
	hash: hashFile(file)
}));
var ensureStageColumns = (db) => {
	const existing = new Set(db.prepare("PRAGMA table_info(stages)").all().map((row) => text(row.name)));
	for (const migration of STAGE_COLUMN_MIGRATIONS) if (!existing.has(migration.column)) db.exec(migration.sql);
};
var withDatabase = (projectDir, read) => {
	const file = historyFile(projectDir);
	let db;
	try {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		db = new DatabaseSync(file);
		db.exec(`${RUNS_SCHEMA}; ${STAGES_SCHEMA}; ${FILES_SCHEMA};`);
		ensureStageColumns(db);
		return read(db);
	} catch (error) {
		throw new Error(`${file} cannot be used as the analysis history: ${errorMessage(error)}`);
	} finally {
		db?.close();
	}
};
var runRowOf = (row) => ({
	id: text(row.id),
	projectId: text(row.projectId),
	workflow: text(row.workflow),
	tool: text(row.tool),
	agent: text(row.agent),
	status: statusOf(row.status, RUN_STATUSES),
	startedAt: text(row.startedAt),
	finishedAt: nullableText(row.finishedAt),
	baselineTokens: nullableNumber(row.baselineTokens),
	fingerprint: nullableText(row.fingerprint),
	error: nullableText(row.error)
});
var stageRowOf = (row) => ({
	runId: text(row.runId),
	stage: text(row.stage),
	status: statusOf(row.status, STAGE_STATUSES),
	capturedTokens: nullableNumber(row.capturedTokens),
	systemChars: nullableNumber(row.systemChars),
	toolCount: nullableNumber(row.toolCount),
	requestBytes: nullableNumber(row.requestBytes),
	deltaVsBaseline: nullableNumber(row.deltaVsBaseline),
	note: nullableText(row.note),
	finishedAt: nullableText(row.finishedAt),
	requests: nullableNumber(row.requests),
	workflowStatus: nullableText(row.workflowStatus),
	checksPassed: nullableNumber(row.checksPassed) === null ? null : nullableNumber(row.checksPassed) === 1,
	evidence: parseStageEvidence(row.evidence)
});
var history = (projectDir) => withDatabase(projectDir, (db) => ({
	runs: db.prepare("SELECT * FROM runs ORDER BY startedAt DESC, rowid DESC").all().map((row) => runRowOf(row)),
	stages: db.prepare("SELECT * FROM stages ORDER BY rowid ASC").all().map((row) => stageRowOf(row))
}));
var snapshotFiles = (db, hashes, runId) => {
	db.prepare("DELETE FROM runFiles WHERE runId = ?").run(runId);
	const insert = db.prepare("INSERT INTO runFiles (runId, path, hash) VALUES (?, ?, ?)");
	for (const entry of hashes) insert.run(runId, entry.path, entry.hash);
};
var recordRun = (projectDir, row) => {
	const entry = {
		id: text(row.id),
		projectId: text(row.projectId),
		workflow: text(row.workflow),
		tool: text(row.tool),
		agent: text(row.agent),
		status: row.status === void 0 ? "running" : nullableText(row.status),
		startedAt: text(row.startedAt) || (/* @__PURE__ */ new Date()).toISOString(),
		finishedAt: nullableText(row.finishedAt),
		baselineTokens: row.baselineTokens ?? null,
		fingerprint: nullableText(row.fingerprint),
		error: nullableText(row.error)
	};
	withDatabase(projectDir, (db) => {
		db.prepare("INSERT OR REPLACE INTO runs (id, projectId, workflow, tool, agent, status, startedAt, finishedAt, baselineTokens, fingerprint, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(entry.id, entry.projectId, entry.workflow, entry.tool, entry.agent, entry.status, entry.startedAt, entry.finishedAt, entry.baselineTokens, entry.fingerprint, entry.error);
		snapshotFiles(db, mirrorHashes(projectDir), entry.id);
	});
};
var appendStage = (projectDir, row) => {
	withDatabase(projectDir, (db) => {
		db.prepare("INSERT INTO stages (runId, stage, status, capturedTokens, systemChars, toolCount, requestBytes, deltaVsBaseline, note, finishedAt, requests, workflowStatus, checksPassed, evidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(text(row.runId), text(row.stage), nullableText(row.status), row.capturedTokens ?? null, row.systemChars ?? null, row.toolCount ?? null, row.requestBytes ?? null, row.deltaVsBaseline ?? null, nullableText(row.note), nullableText(row.finishedAt), row.requests ?? null, nullableText(row.workflowStatus), booleanColumnValue(row.checksPassed), evidenceColumnValue(row.evidence));
	});
};
var stageColumnValue = (column, value) => {
	if (column === "checksPassed") return booleanColumnValue(value);
	if (column === "evidence") return evidenceColumnValue(value);
	return value;
};
var updateStage = (projectDir, runId, stage, patch) => {
	const set = [];
	const values = [];
	for (const column of STAGE_COLUMNS) {
		if (patch[column] === void 0) continue;
		set.push(`${column} = ?`);
		values.push(stageColumnValue(column, patch[column]));
	}
	if (set.length === 0) return;
	withDatabase(projectDir, (db) => {
		db.prepare(`UPDATE stages SET ${set.join(", ")} WHERE runId = ? AND stage = ?`).run(...values, runId, stage);
	});
};
var finishRun = (projectDir, runId, patch) => {
	const set = [];
	const values = [];
	for (const column of RUN_COLUMNS) {
		if (patch[column] === void 0) continue;
		set.push(`${column} = ?`);
		values.push(patch[column]);
	}
	withDatabase(projectDir, (db) => {
		db.prepare(`UPDATE runs SET ${set.join(", ")} WHERE id = ?`).run(...values, runId);
	});
};
var storedRunFiles = (projectDir, runId) => withDatabase(projectDir, (db) => db.prepare("SELECT path, hash FROM runFiles WHERE runId = ?").all(runId).map((row) => ({
	path: text(row.path),
	hash: text(row.hash)
})));
// src/analysis-history.ts
var ANALYSIS_IMAGE = "node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202";
var changedFiles = (before, after) => {
	const previous = new Map(before.map((entry) => [entry.path, entry.hash]));
	const current = new Map(after.map((entry) => [entry.path, entry.hash]));
	return [.../* @__PURE__ */ new Set([...previous.keys(), ...current.keys()])].filter((file) => previous.get(file) !== current.get(file)).sort().slice(0, 10);
};
var dockerAnswers = () => {
	try {
		execFileSync("docker", ["info"], {
			stdio: "ignore",
			timeout: 2e4
		});
		return true;
	} catch {
		return false;
	}
};
var dockerImageComponent = (image = ANALYSIS_IMAGE) => {
	try {
		const id = execFileSync("docker", [
			"image",
			"inspect",
			"--format",
			"{{.Id}}",
			image
		], {
			encoding: "utf8",
			stdio: [
				"ignore",
				"pipe",
				"ignore"
			],
			timeout: 3e4
		}).trim();
		return id ? `sha256:${id.replace(/^sha256:/, "")}` : "image: absent";
	} catch {
		return dockerAnswers() ? "image: absent" : "docker: absent";
	}
};
var environmentFingerprint = async (projectDir, probe) => {
	const inputs = mirrorHashes(projectDir);
	const version = openCodeVersion();
	const image = probe ? await probe() : dockerImageComponent();
	return crypto.createHash("sha256").update(JSON.stringify({
		inputs,
		version,
		image
	})).digest("hex");
};
var lastRun = async (input) => {
	const run = history(input.projectDir).runs.find((candidate) => candidate.projectId === input.projectId && candidate.workflow === input.workflow);
	if (!run) return void 0;
	const current = input.currentFingerprint ?? await environmentFingerprint(input.projectDir);
	const before = storedRunFiles(input.projectDir, run.id);
	return {
		run,
		stale: run.fingerprint !== current,
		changedFiles: changedFiles(before, mirrorHashes(input.projectDir))
	};
};
// src/analysis-mirror.ts
var MEMORY_PACKAGE = "opencode-agent-memory";
var MEMORY_PIN = "0.3.1";
var mcpEntries = (mirrorDir) => {
	const file = path.join(mirrorDir, "opencode.json");
	if (!fs.existsSync(file)) return [];
	let config;
	try {
		config = JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return [];
	}
	const mcp = config.mcp;
	if (!mcp || typeof mcp !== "object" || Array.isArray(mcp)) return [];
	const entries = new Map(Object.entries(mcp));
	const servers = entries.get("servers");
	entries.delete("servers");
	if (servers && typeof servers === "object" && !Array.isArray(servers)) for (const entry of Object.entries(servers)) entries.set(entry[0], entry[1]);
	return [...entries.entries()];
};
var skillCatalogue = (audit) => {
	const granted = /* @__PURE__ */ new Map();
	for (const block of audit.blocks) {
		if (block.layer !== "skill-catalogue") continue;
		const skill = block.id.replace(/^skill:/, "");
		for (const agent of block.agents ?? []) granted.set(agent, [...granted.get(agent) ?? [], skill]);
	}
	return granted;
};
var workflowAgents = (audit) => {
	const agents = /* @__PURE__ */ new Set();
	for (const block of audit.blocks) {
		if (block.layer === "memory") continue;
		for (const agent of block.agents ?? []) agents.add(agent);
	}
	return [...agents].sort();
};
var splitHeader = (text) => {
	const normalized = text.replace(/\r\n/g, "\n");
	const header = normalized.match(/^---\n([\s\S]*?)\n---\n?/);
	if (!header) return null;
	try {
		const parsed = (0, import_dist.parse)(header[1] ?? "");
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
		return {
			fields: parsed,
			body: normalized.slice(header[0].length)
		};
	} catch {
		return null;
	}
};
var writeHeader = (file, fields, body) => {
	fs.writeFileSync(file, `---\n${(0, import_dist.stringify)(fields)}---\n${body}`);
};
var rewriteAgentPermissions = (mirrorDir, audit, rewrite) => {
	const dir = path.join(mirrorDir, ".opencode", "agents");
	if (!fs.existsSync(dir)) return {
		changed: [],
		note: "the mirror has no agent folder, so no agent permission is rewritten."
	};
	const changed = [];
	for (const agent of workflowAgents(audit)) {
		const file = path.join(dir, `${agent}.md`);
		if (!fs.existsSync(file)) continue;
		const parsed = splitHeader(fs.readFileSync(file, "utf8"));
		if (!parsed) continue;
		const permission = parsed.fields.permission && typeof parsed.fields.permission === "object" && !Array.isArray(parsed.fields.permission) ? { ...parsed.fields.permission } : {};
		if (!rewrite(permission, parsed.body)) continue;
		parsed.fields.permission = permission;
		writeHeader(file, parsed.fields, parsed.body);
		changed.push(`${agent}.md`);
	}
	return {
		changed,
		note: ""
	};
};
var rewriteAgentSkills = (file, skills) => {
	const parsed = splitHeader(fs.readFileSync(file, "utf8"));
	if (!parsed) return;
	const permission = parsed.fields.permission && typeof parsed.fields.permission === "object" && !Array.isArray(parsed.fields.permission) ? { ...parsed.fields.permission } : {};
	permission.skill = Object.fromEntries([["*", "deny"], ...skills.map((skill) => [skill, "allow"])]);
	parsed.fields.permission = permission;
	writeHeader(file, parsed.fields, parsed.body);
};
var compactDescription = (description) => {
	const normalized = description.replace(/\s+/g, " ").trim();
	const first = normalized.match(/^(.+?[.!?])(?:\s|$)/)?.[1]?.trim() ?? normalized;
	return first.length > 0 && first.length < normalized.length ? first : normalized;
};
var compactSkillDescriptions = (mirrorDir, audit) => {
	const changed = [];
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
	return {
		changed,
		note: ""
	};
};
var denySkillCatalogue = (mirrorDir, audit) => {
	const dir = path.join(mirrorDir, ".opencode", "agents");
	if (!fs.existsSync(dir)) return { note: "the mirror has no agent folder, so no skill permission is rewritten." };
	const granted = skillCatalogue(audit);
	const rewritten = fs.readdirSync(dir).filter((name) => name.endsWith(".md")).sort().map((name) => {
		rewriteAgentSkills(path.join(dir, name), granted.get(path.basename(name, ".md")) ?? []);
		return name;
	});
	const compacted = compactSkillDescriptions(mirrorDir, audit);
	const compactNote = compacted.changed.length > 0 ? ` Shortened the granted skill descriptions of ${compacted.changed.join(", ")}.` : "";
	return { note: `rewrote permission.skill in ${rewritten.join(", ")} with "*": deny and the granted skills.${compactNote}` };
};
var usesBuiltinTools = (body) => /\b(?:session_rename|session_move|worktree_create|worktree_list|worktree_remove|list_mcp_resources|read_mcp_resource|opencode_models)\b/.test(body) || body.includes("tools.opencode.");
var scopeBuiltinTools = (mirrorDir, audit) => {
	const result = rewriteAgentPermissions(mirrorDir, audit, (permission, body) => {
		if (usesBuiltinTools(body)) return false;
		if (permission["opencode_*"] === "deny") return false;
		permission["opencode_*"] = "deny";
		return true;
	});
	if (result.changed.length === 0) return { note: "no workflow agent permission was rewritten for the built-in OpenCode tools." };
	return { note: `denied the unused opencode_* built-in tools in ${result.changed.join(", ")}.` };
};
var scopeMcpTools = (mirrorDir, audit) => {
	const servers = mcpEntries(mirrorDir).map(([name]) => name);
	if (servers.length === 0) return { note: "the mirror declares no MCP server, so no MCP tool permission is rewritten." };
	const touched = /* @__PURE__ */ new Set();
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
var memoryEntry = (entry) => {
	const name = typeof entry === "string" ? entry : entry?.package;
	if (typeof name !== "string" || !name.startsWith(MEMORY_PACKAGE)) return entry;
	return `${MEMORY_PACKAGE}@${MEMORY_PIN}`;
};
var pinMemoryPlugin = (mirrorDir) => {
	const file = path.join(mirrorDir, "opencode.json");
	if (!fs.existsSync(file)) return { note: "the mirror has no opencode.json, so no memory plugin is pinned." };
	const config = JSON.parse(fs.readFileSync(file, "utf8"));
	const plugins = config.plugins;
	if (Array.isArray(plugins)) config.plugins = plugins.map(memoryEntry);
	const plugin = config.plugin;
	if (Array.isArray(plugin)) config.plugin = plugin.map(memoryEntry);
	else if (typeof plugin === "string") config.plugin = memoryEntry(plugin);
	fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
	return { note: `pinned ${MEMORY_PACKAGE} to ${MEMORY_PIN} in the mirror opencode.json.` };
};
var removeMcp = (mirrorDir) => {
	const file = path.join(mirrorDir, "opencode.json");
	if (!fs.existsSync(file)) return { note: "the mirror has no opencode.json, so no MCP server is declared." };
	const config = JSON.parse(fs.readFileSync(file, "utf8"));
	delete config.mcp;
	fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
	return { note: "removed mcp from the mirror opencode.json; its plugins and stub provider stay." };
};
var scopeMemory = (mirrorDir, audit) => {
	const pinned = pinMemoryPlugin(mirrorDir);
	const agents = new Set(workflowAgents(audit));
	const memoryDir = path.join(mirrorDir, ".opencode", "memory");
	const removed = [];
	if (fs.existsSync(memoryDir)) for (const name of fs.readdirSync(memoryDir).filter((entry) => entry.endsWith(".md")).sort()) {
		const file = path.join(memoryDir, name);
		const parsed = splitHeader(fs.readFileSync(file, "utf8"));
		const label = typeof parsed?.fields.label === "string" && parsed.fields.label.trim() ? parsed.fields.label.trim() : path.basename(name, ".md");
		if (label === "project" || agents.has(label)) continue;
		fs.rmSync(file);
		removed.push(name);
	}
	return { note: `${pinned.note} Removed ${removed.length} memory blocks outside the workflow (${removed.join(", ") || "none"}).` };
};
var applyStep = (stepId, mirrorDir, audit) => {
	switch (stepId) {
		case "m1-scope": return scopeBuiltinTools(mirrorDir, audit);
		case "m2-skills": return denySkillCatalogue(mirrorDir, audit);
		case "m3-mcp": return removeMcp(mirrorDir);
		case "m4-memory": return scopeMemory(mirrorDir, audit);
		case "m5-optimizer": return scopeMcpTools(mirrorDir, audit);
		default: return { note: `${stepId} has no mirror change.` };
	}
};
// src/analysis-recovery.ts
var ownContainerRun = /^analysis-[0-9a-f]+-(?:baseline|m\d+-[a-z]+)$/;
var ownRunOf = (name, prefix) => {
	if (!name.startsWith(prefix)) return null;
	const runId = name.slice(prefix.length);
	return ownContainerRun.test(runId) ? runId : null;
};
var removeLeftoverContainers = (projectId, liveRunIds) => {
	const prefix = `factory-analysis-${projectId}-`;
	let listing = "";
	try {
		listing = execFileSync("docker", [
			"ps",
			"-a",
			"--filter",
			`name=${prefix}`,
			"--format",
			"{{.ID}} {{.Names}}"
		], {
			encoding: "utf8",
			stdio: [
				"ignore",
				"pipe",
				"ignore"
			],
			timeout: 3e4
		});
	} catch {
		return [];
	}
	const removed = [];
	for (const line of listing.split(/\r?\n/)) {
		const [id, name] = line.trim().split(/\s+/, 2);
		if (!id) continue;
		const runId = ownRunOf(name ?? "", prefix);
		if (!runId || liveRunIds.includes(runId)) continue;
		try {
			execFileSync("docker", [
				"rm",
				"-f",
				id
			], {
				stdio: "ignore",
				timeout: 3e4
			});
			removed.push(id);
		} catch {
			continue;
		}
	}
	return removed;
};
var recoverWith = (runner, projectId, live) => {
	const recover = runner.recover;
	if (!recover) return [];
	return recover.length >= 2 ? recover(projectId, [...live]) : recover({
		projectId,
		live
	});
};
var markLeftoverStopped = (projectDir, projectId, live) => {
	const { runs, stages } = history(projectDir);
	const finishedAt = (/* @__PURE__ */ new Date()).toISOString();
	for (const run of runs) {
		if (run.status !== "running" || live.includes(run.id)) continue;
		if (run.projectId && run.projectId !== projectId) continue;
		finishRun(projectDir, run.id, {
			status: "stopped",
			finishedAt
		});
		for (const stage of stages) {
			if (stage.runId !== run.id || stage.status !== "running" && stage.status !== "unknown") continue;
			updateStage(projectDir, run.id, stage.stage, {
				status: "stopped",
				finishedAt,
				note: "viewer restarted"
			});
		}
	}
};
// src/analysis-docker.ts
var STUB_MODEL = "stub/probe";
var STAGE_TIMEOUT_MS = 6e5;
var containerName = (projectId, runId, stage) => `factory-analysis-${projectId}-${runId}-${stage}`;
var packageCache = () => path.join(os.homedir(), ".cache", "opencode");
var userId = () => typeof process.getuid === "function" ? process.getuid() : 0;
var groupId = () => typeof process.getgid === "function" ? process.getgid() : 0;
var packageRoot = (file) => {
	let dir = path.dirname(file);
	for (;;) {
		if (fs.existsSync(path.join(dir, "package.json")) || fs.existsSync(path.join(dir, ".git"))) return dir;
		const parent = path.dirname(dir);
		if (parent === dir) return null;
		dir = parent;
	}
};
var mountRoots = (files) => {
	const roots = /* @__PURE__ */ new Set();
	for (const file of files) {
		if (!path.isAbsolute(file) || !fs.existsSync(file)) continue;
		const root = packageRoot(file);
		if (root) roots.add(root);
	}
	return [...roots].sort((left, right) => left.localeCompare(right));
};
var STAGE_SCRIPT = [
	"opencode serve --hostname 127.0.0.1 --port \"$OPENCODE_STAGE_PORT\" --print-logs >/state/server.log 2>&1 &",
	"pid=$!",
	"trap 'kill $pid 2>/dev/null || true' EXIT",
	"for i in $(seq 1 300); do grep -q \"server listening\" /state/server.log && break; sleep 0.1; done",
	"grep -q \"server listening\" /state/server.log || { cat /state/server.log >&2; exit 1; }",
	"opencode run --server \"http://127.0.0.1:$OPENCODE_STAGE_PORT\" --agent \"$ANALYSIS_AGENT\" --model \"$ANALYSIS_MODEL\" warmup >/state/warmup.log 2>&1 || { cat /state/warmup.log >&2; exit 1; }",
	"if [ \"$ANALYSIS_MCP_SERVERS\" -gt 0 ]; then",
	"  for i in $(seq 1 300); do",
	"    count=$(grep -c \"mcp connected\" /state/server.log || true)",
	"    [ \"$count\" -ge \"$ANALYSIS_MCP_SERVERS\" ] && break",
	"    sleep 0.1",
	"  done",
	"  count=$(grep -c \"mcp connected\" /state/server.log || true)",
	"  [ \"$count\" -ge \"$ANALYSIS_MCP_SERVERS\" ] || { cat /state/server.log >&2; exit 1; }",
	"fi",
	"opencode run --server \"http://127.0.0.1:$OPENCODE_STAGE_PORT\" --agent \"$ANALYSIS_AGENT\" --model \"$ANALYSIS_MODEL\" ping >/state/ping.log 2>&1 || { cat /state/ping.log >&2; exit 1; }"
].join("\n");
var mcpPaths = (mirrorDir) => mcpEntries(mirrorDir).map(([, entry]) => entry?.command).filter((command) => Array.isArray(command) && command.every((part) => typeof part === "string")).flatMap((command) => command.filter((part) => path.isAbsolute(part)));
var mcpServerCount = (mirrorDir) => mcpEntries(mirrorDir).length;
var freePort = () => new Promise((resolve, reject) => {
	const server = net.createServer();
	server.once("error", reject);
	server.listen(0, "127.0.0.1", () => {
		const address = server.address();
		const port = typeof address === "object" && address ? address.port : 4096;
		server.close(() => resolve(port));
	});
});
var dockerStageArgs = (input) => {
	const mirrorDir = path.join(input.runDir, input.stage);
	const stateDir = path.join(mirrorDir, "state");
	const name = containerName(input.projectId, input.runId, input.stage);
	return {
		name,
		args: [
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
			STAGE_SCRIPT
		],
		logFile: path.join(mirrorDir, "container.log"),
		mirrorDir,
		stateDir
	};
};
var stageSpecFor = async (input) => {
	const mirrorDir = path.join(input.runDir, input.stage);
	fs.rmSync(mirrorDir, {
		recursive: true,
		force: true
	});
	fs.mkdirSync(path.join(mirrorDir, "state"), { recursive: true });
	mirrorProject(input.projectDir, mirrorDir);
	const applied = input.stage === "baseline" ? null : applyStep(input.stage, mirrorDir, input.audit);
	return {
		spec: {
			...dockerStageArgs({
				projectId: input.projectId,
				runId: input.runId,
				stage: input.stage,
				runDir: input.runDir,
				cacheDir: packageCache(),
				opencodeBin: input.opencodeBin,
				uid: userId(),
				gid: groupId(),
				agent: input.agent,
				model: STUB_MODEL,
				mcpPaths: mcpPaths(mirrorDir),
				mcpServers: mcpServerCount(mirrorDir),
				port: await freePort()
			}),
			stage: input.stage,
			runId: input.runId,
			projectId: input.projectId
		},
		note: applied?.note ?? null
	};
};
var removeContainer = (name) => {
	try {
		execFileSync("docker", [
			"rm",
			"-f",
			name
		], {
			stdio: "ignore",
			timeout: 3e4
		});
	} catch {
		return;
	}
};
var runContainer = (name, args, logFile, timeoutMs) => new Promise((resolve, reject) => {
	const log = fs.openSync(logFile, "w");
	const child = spawn("docker", args, { stdio: [
		"ignore",
		"ignore",
		log
	] });
	let done = false;
	const finish = (value, error) => {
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
var runDockerStage = async (spec) => {
	const stub = await startCaptureStub();
	try {
		writeStubProvider(spec.mirrorDir, stub.port);
		fs.mkdirSync(spec.stateDir, { recursive: true });
		const code = await runContainer(spec.name, spec.args, spec.logFile, STAGE_TIMEOUT_MS).catch((error) => {
			throw new Error(`the ${spec.stage} container could not start: ${errorMessage(error)} (log ${spec.logFile})`);
		});
		if (code !== 0) throw new Error(`the ${spec.stage} container did not finish cleanly (exit ${code ?? "killed"}) (log ${spec.logFile})`);
		const failure = mcpStartFailure(fs.readFileSync(spec.logFile, "utf8"));
		if (failure) throw new Error(`a configured MCP server failed to start: ${failure} (log ${spec.logFile})`);
		const capture = capturedRequest(stub.requests);
		if (!capture) throw new Error(`the ${spec.stage} stage captured no completion request (log ${spec.logFile})`);
		return capture;
	} finally {
		await stub.close();
	}
};
var defaultAnalysisRunner = () => ({
	imageComponent: () => dockerImageComponent(),
	pull: () => {
		execFileSync("docker", ["pull", ANALYSIS_IMAGE], {
			stdio: "ignore",
			timeout: 6e5
		});
	},
	runStage: runDockerStage,
	remove: (name) => removeContainer(name),
	recover: (projectId, liveRunIds) => removeLeftoverContainers(projectId, liveRunIds)
});
// src/cache-analysis.ts
var liveRuns = /* @__PURE__ */ new Map();
var liveRunIds = (projectDir) => {
	const root = path.resolve(projectDir);
	return [...liveRuns.values()].filter((candidate) => candidate.projectDir === root).map((candidate) => candidate.runId);
};
var stagePlan = (workflow) => {
	return [{
		stage: "baseline",
		kind: "baseline"
	}, ...measurementStepsFor(workflow).filter((step) => step.tool === "opencode").map((step) => ({
		stage: step.id,
		kind: "prefix"
	}))];
};
var firstStaticAgent = (spec) => {
	for (const node of spec.nodes) {
		if (node.kind !== "llm") continue;
		if (typeof node.agent === "string") return node.agent;
		const named = node.agents?.find((entry) => typeof entry.agent === "string")?.agent;
		if (typeof named === "string") return named;
	}
};
var workflowAgent = (workflow) => {
	const spec = expandWorkflowDir(workflowsDir()).get(workflow);
	const agent = spec ? firstStaticAgent(spec) : void 0;
	if (!agent) throw new Error(`workflow ${workflow} configures no static agent, so there is nothing to measure`);
	return agent;
};
var consentFile = (projectDir) => path.join(path.resolve(projectDir), ".factory", "analysis-consent.json");
var readConsent = (projectDir) => {
	const file = consentFile(projectDir);
	if (!fs.existsSync(file)) return [];
	try {
		const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
		const list = Array.isArray(parsed) ? parsed : parsed?.fingerprints;
		return Array.isArray(list) ? list.filter((entry) => typeof entry === "string") : [];
	} catch {
		return [];
	}
};
var recordConsent = (projectDir, fingerprint) => {
	const fingerprints = [.../* @__PURE__ */ new Set([...readConsent(projectDir), fingerprint])].slice(-20);
	writeFileAtomic(consentFile(projectDir), `${JSON.stringify({ fingerprints }, null, 2)}\n`);
	return fingerprints;
};
var approvedSteps$1 = (projectDir, workflow) => {
	const approvals = defaultApprovalsFile(projectDir);
	if (!fs.existsSync(approvals)) return /* @__PURE__ */ new Set();
	return new Set(readApprovalSteps({
		approvals,
		workflow
	}));
};
var imageComponentOf = async (runner) => {
	if (runner.available && !await runner.available()) throw new Error("Docker is not available, so no analysis can run: install Docker or start its daemon.");
	if (!runner.imageComponent) return "image: absent";
	const image = await runner.imageComponent();
	if (image === "docker: absent") throw new Error("Docker is not available, so no analysis can run: install Docker or start its daemon.");
	return image;
};
var currentFingerprintOf = async (runner, projectDir, image) => runner.fingerprint ? runner.fingerprint(projectDir) : environmentFingerprint(projectDir, () => image);
var resolvedFingerprintOf = async (runner, projectDir, image) => runner.fingerprint ? runner.fingerprint(projectDir, image) : environmentFingerprint(projectDir, () => image);
var ensureImageOf = async (runner, image) => {
	if (runner.ensureImage) {
		const ensured = await runner.ensureImage();
		return typeof ensured === "string" && ensured.length > 0 ? ensured : image;
	}
	if (image !== "image: absent") return image;
	await runner.pull?.();
	const pulled = runner.imageComponent ? await runner.imageComponent() : image;
	if (pulled === "image: absent" || pulled === "docker: absent") throw new Error(`the pinned image ${ANALYSIS_IMAGE} is neither present nor pullable, so no analysis can run.`);
	return pulled;
};
var stageAudit = (projectDir, workflow) => auditOpenCode({
	projectDir,
	workflow,
	workflowsDir: workflowsDir()
});
var finishFailure = (state, error) => {
	finishRun(state.projectDir, state.runId, {
		status: "failed",
		finishedAt: (/* @__PURE__ */ new Date()).toISOString(),
		error
	});
};
var removeRunDir = (state) => {
	if (process.env.FACTORY_ANALYSIS_KEEP === "1") return;
	fs.rmSync(path.join(state.projectDir, ".factory", "analysis", state.runId), {
		recursive: true,
		force: true
	});
};
var runStages = async (state) => {
	const projectDir = state.projectDir;
	const runDir = path.join(projectDir, ".factory", "analysis", state.runId);
	let baselineTokens = null;
	let failure = null;
	try {
		const audit = stageAudit(projectDir, state.workflow);
		const approved = approvedSteps$1(projectDir, state.workflow);
		for (const planned of stagePlan(state.workflow)) {
			if (state.cancelled) return;
			if (failure) {
				appendStage(projectDir, {
					runId: state.runId,
					stage: planned.stage,
					status: "unapproved",
					note: `not run: ${failure}`
				});
				continue;
			}
			if (planned.kind === "prefix" && !approved.has(planned.stage)) {
				appendStage(projectDir, {
					runId: state.runId,
					stage: planned.stage,
					status: "unapproved",
					note: `${planned.stage} has no recorded approval; apply the step first.`
				});
				continue;
			}
			appendStage(projectDir, {
				runId: state.runId,
				stage: planned.stage,
				status: "running"
			});
			state.stage = planned.stage;
			const logFile = path.join(runDir, planned.stage, "container.log");
			try {
				const { spec, note } = await stageSpecFor({
					projectDir,
					projectId: state.projectId,
					runId: state.runId,
					stage: planned.stage,
					runDir,
					opencodeBin: state.binary.path,
					agent: state.agent,
					audit
				});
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
					finishedAt: (/* @__PURE__ */ new Date()).toISOString()
				});
			} catch (error) {
				if (state.cancelled) return;
				failure = errorMessage(error);
				updateStage(projectDir, state.runId, planned.stage, {
					status: "failed",
					note: `${failure} (log ${logFile})`,
					finishedAt: (/* @__PURE__ */ new Date()).toISOString()
				});
			} finally {
				state.stage = null;
			}
		}
		if (state.cancelled) return;
		if (failure) finishFailure(state, failure);
		else finishRun(projectDir, state.runId, {
			status: "completed",
			finishedAt: (/* @__PURE__ */ new Date()).toISOString(),
			...baselineTokens === null ? {} : { baselineTokens },
			fingerprint: state.fingerprint
		});
	} catch (error) {
		if (state.cancelled) return;
		finishFailure(state, errorMessage(error));
	} finally {
		if (state.cancelled) return;
		removeRunDir(state);
		liveRuns.delete(state.runId);
	}
};
var startAnalysis = async (input, runner = defaultAnalysisRunner()) => {
	const projectDir = path.resolve(input.projectDir);
	if (!fs.existsSync(projectDir) || !fs.statSync(projectDir).isDirectory()) throw new Error(`project folder ${projectDir} does not exist`);
	if (input.tool !== "opencode") throw new Error(`the analysis measures OpenCode: there is no ${input.tool} capture runner yet`);
	const agent = workflowAgent(input.workflow);
	const image = await imageComponentOf(runner);
	const binary = openCodeBinary();
	if (!binary.executable) throw new Error(`the OpenCode binary ${binary.path} is missing or not executable: set OPENCODE_BIN or install OpenCode.`);
	const current = await currentFingerprintOf(runner, projectDir, image);
	if (input.consent !== current) throw new Error(`the consent fingerprint ${input.consent || "(none)"} does not match the current fingerprint ${current}: consent to the current environment first.`);
	const resolved = await resolvedFingerprintOf(runner, projectDir, await ensureImageOf(runner, image));
	recordConsent(projectDir, resolved);
	const runId = `analysis-${crypto.randomBytes(4).toString("hex")}`;
	const projectId = input.projectId?.trim() || path.basename(projectDir);
	recordRun(projectDir, {
		id: runId,
		projectId,
		workflow: input.workflow,
		tool: input.tool,
		agent,
		status: "running",
		startedAt: (/* @__PURE__ */ new Date()).toISOString(),
		fingerprint: resolved
	});
	const state = {
		runId,
		projectId,
		projectDir,
		workflow: input.workflow,
		tool: input.tool,
		agent,
		binary,
		runner,
		stage: null,
		cancelled: false,
		fingerprint: resolved
	};
	liveRuns.set(runId, state);
	runStages(state).catch(() => void 0);
	return runId;
};
var stopAnalysis = async (runId) => {
	const state = liveRuns.get(runId);
	if (!state) return;
	state.cancelled = true;
	const running = state.stage;
	const finishedAt = (/* @__PURE__ */ new Date()).toISOString();
	if (running) {
		const stages = [running];
		if (state.runner.stopRun) await state.runner.stopRun({
			projectId: state.projectId,
			runId,
			stages
		});
		else await state.runner.remove?.(containerName(state.projectId, runId, running));
		updateStage(state.projectDir, runId, running, {
			status: "stopped",
			finishedAt,
			note: "stopped from the viewer"
		});
	}
	finishRun(state.projectDir, runId, {
		status: "stopped",
		finishedAt
	});
	fs.rmSync(path.join(state.projectDir, ".factory", "analysis", runId), {
		recursive: true,
		force: true
	});
	liveRuns.delete(runId);
};
var liveAnalysisRun = (runId) => {
	const state = liveRuns.get(runId);
	return state ? {
		runId: state.runId,
		projectId: state.projectId,
		projectDir: state.projectDir,
		workflow: state.workflow,
		tool: state.tool,
		status: "running"
	} : void 0;
};
var liveRunFor = (projectId, workflow) => {
	const state = [...liveRuns.values()].find((candidate) => candidate.projectId === projectId && candidate.workflow === workflow);
	return state ? liveAnalysisRun(state.runId) : void 0;
};
var recoverAnalysis = async (input, runner) => {
	const live = liveRunIds(input.projectDir);
	const removed = runner ? await recoverWith(runner, input.projectId, live) : removeLeftoverContainers(input.projectId, live);
	markLeftoverStopped(input.projectDir, input.projectId, live);
	return { removed: [...removed] };
};
// src/analysis-history-view.ts
var stageViewOf = (stage) => ({
	runId: stage.runId,
	stage: stage.stage,
	status: stage.status,
	metrics: {
		capturedTokens: stage.capturedTokens ?? null,
		systemChars: stage.systemChars ?? null,
		toolCount: stage.toolCount ?? null,
		requestBytes: stage.requestBytes ?? null,
		deltaVsBaseline: stage.deltaVsBaseline ?? null
	},
	completion: {
		note: stage.note ?? null,
		finishedAt: stage.finishedAt ?? null
	},
	sandbox: {
		requests: stage.requests ?? null,
		workflowStatus: stage.workflowStatus ?? null,
		checksPassed: stage.checksPassed ?? null,
		evidence: stage.evidence ?? null
	}
});
// src/viewer-data.ts
var RUN_ID = /^r-[a-f0-9]{8}$/;
/** The workflow the stale badge starts: it brings the factory workflows back in line with their changed sources. */
var SYNC_WORKFLOW = "olko-workflow-sync";
/** The workflow the session view starts for one attached session: it reports that session's measurements without a model call. */
var SESSION_DIAGNOSE_WORKFLOW = "session-diagnose";
/** The workflow the Workflows (config) view starts from its OpenCode tab. */
var OPTIMIZER_WORKFLOW = "olko-opencode-cache-optimizer";
/** The report of one run as the viewer shows it, with subgraph costs for the graph of the run's own workflow. */
function viewerReport(run, specs) {
	const report = runReport(run);
	const root = report.workflow.split("@")[0] ?? report.workflow;
	return {
		...report,
		...runTimeline(run),
		bySubgraph: subgraphCosts(specs, root, report.byNode)
	};
}
var MAX_BODY = 65536;
function readBody(req) {
	return new Promise((resolve, reject) => {
		if (!req.on) return resolve(void 0);
		let data = "";
		req.on("data", (chunk) => {
			data += String(chunk);
			if (data.length > MAX_BODY) reject(/* @__PURE__ */ new Error("request body is too large"));
		});
		req.on("end", () => {
			try {
				resolve(data ? JSON.parse(data) : void 0);
			} catch {
				reject(/* @__PURE__ */ new Error("request body is not JSON"));
			}
		});
		req.on("error", (error) => reject(error instanceof Error ? error : new Error(String(error))));
	});
}
var PROJECT_ACTIONS = /* @__PURE__ */ new Set([
	"add",
	"remove",
	"add_root",
	"remove_root",
	"discover",
	"analyze",
	"merge"
]);
var IN_PROGRESS = /* @__PURE__ */ new Set([
	"needs_confirmation",
	"running",
	"waiting_for_user",
	"waiting_for_client"
]);
var ENDED_STATUS = /* @__PURE__ */ new Set([
	"done",
	"stopped",
	"cancelled",
	"failed"
]);
/** The allowlist check every session route, attach and run input passes before a store or a path is touched. */
function checkedSession(tool, sessionId) {
	if (!isSessionTool(tool)) throw new Error("tool must be codex or opencode");
	if (!isSessionId(sessionId)) throw new Error("sessionId must be eight to sixty-four letters, digits, underscores or hyphens");
	return {
		tool,
		sessionId
	};
}
/** `{ tool, sessionId }` of an attach or diagnose request, refused when either is outside the allowlists. */
function parseSessionRequest(body) {
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("the request body must be a JSON object");
	const b = body;
	return checkedSession(b.tool, b.sessionId);
}
/** A project action from the viewer: only the known fields, only strings. */
function parseProjectsAction(body) {
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("the request body must be a JSON object");
	const b = body;
	if (typeof b.action !== "string" || !PROJECT_ACTIONS.has(b.action)) throw new Error("action must be add, remove, add_root, remove_root, discover, analyze or merge");
	const text = (name) => {
		const value = b[name];
		if (value === void 0 || value === "") return void 0;
		if (typeof value !== "string" || value.length > 1e3) throw new Error(`${name} must be a string`);
		return value;
	};
	const dir = text("path");
	const id = text("id");
	const marketplace = text("marketplace");
	return {
		action: b.action,
		...definedFields({
			path: dir,
			id,
			marketplace
		})
	};
}
var WORKFLOW_NAME = /^[a-z][a-z0-9-]*$/;
var PROJECT_ID = /^[a-z0-9][a-z0-9-]*$/;
var MAX_GOAL_CHARS = 2e3;
var MAX_INPUT_KEYS = 30;
var MAX_INPUT_TEXT = 2e4;
var MAX_INPUT_ITEMS = 50;
var INPUT_PATH_KEYS = [
	"project",
	"marketplace",
	"factory",
	"target",
	"olko",
	"user",
	"workflowsDir"
];
var RUN_INPUT_KEYS = /* @__PURE__ */ new Set([
	"repo",
	"pr",
	"fresh",
	"plan",
	"criteria",
	"project",
	"marketplace",
	"factory",
	"artifacts",
	"target",
	"targetName",
	"olko",
	"user",
	"stateDir",
	"publishState",
	"switches",
	"idea",
	"route",
	"featureId",
	"base",
	"taskId",
	"adopt",
	"workflowsDir",
	"workflow",
	"session",
	"sessionTool"
]);
var RUN_INPUT_TEXT_KEYS = /* @__PURE__ */ new Set([
	"repo",
	"plan",
	"criteria",
	"project",
	"marketplace",
	"factory",
	"target",
	"targetName",
	"olko",
	"user",
	"stateDir",
	"publishState",
	"idea",
	"featureId",
	"base",
	"taskId",
	"workflowsDir",
	"workflow",
	"session"
]);
var RUN_ROUTES = /* @__PURE__ */ new Set([
	"discovery",
	"planning",
	"both"
]);
var SWITCH_NAME = /^[a-z][a-z0-9-]*$/;
var ARTIFACT_NAME = /^[a-z0-9-]+$/;
function isScalarInputValue(value) {
	if (typeof value === "string") return value.length <= MAX_INPUT_TEXT;
	if (typeof value === "number") return Number.isFinite(value);
	return typeof value === "boolean";
}
function isSwitchMap(value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const entries = Object.entries(value);
	return entries.length <= MAX_INPUT_KEYS && entries.every(([name, flag]) => SWITCH_NAME.test(name) && typeof flag === "boolean");
}
function isArtifactList(value) {
	return Array.isArray(value) && value.length > 0 && value.length <= MAX_INPUT_ITEMS && value.every((item) => typeof item === "string" && ARTIFACT_NAME.test(item));
}
/** The problem of one `factory_start` input field, or null when the value has its type. */
function inputFieldError(key, value) {
	switch (key) {
		case "switches": return isSwitchMap(value) ? null : "switches must map kebab-case names to true or false";
		case "artifacts": return isArtifactList(value) ? null : "input.artifacts must be a non-empty list of kebab-case artifact names";
		case "pr": return Number.isInteger(value) && value > 0 ? null : "input.pr must be a positive integer";
		case "route": return typeof value === "string" && RUN_ROUTES.has(value) ? null : "input.route must be discovery, planning or both";
		case "workflow": return typeof value === "string" && WORKFLOW_NAME.test(value) ? null : "input.workflow must be a lowercase kebab-case workflow name";
		case "fresh":
		case "adopt": return typeof value === "boolean" ? null : `input.${key} must be true or false`;
		case "session": return isSessionId(value) ? null : "input.session must be eight to sixty-four letters, digits, underscores or hyphens";
		case "sessionTool": return isSessionTool(value) ? null : "input.sessionTool must be codex or opencode";
		default: return RUN_INPUT_TEXT_KEYS.has(key) ? typeof value === "string" && value.length <= MAX_INPUT_TEXT ? null : `input.${key} must be a string of at most ${MAX_INPUT_TEXT} characters` : isScalarInputValue(value) ? null : `input.${key} must be a string, a number or a boolean`;
	}
}
/** A field that carries nothing, like `definedFields` drops it: falsy, an empty switch map or an empty artifact list. */
function isEmptyInput(key, value) {
	if (key === "artifacts") return Array.isArray(value) && value.length === 0;
	if (key === "switches") return typeof value === "object" && value !== null && !Array.isArray(value) && Object.keys(value).length === 0;
	return !value;
}
/** The path inputs the way `factory_start` reads them: their long form, and `stateDir` resolved. */
function normalisedInput(input) {
	const result = { ...input };
	for (const key of INPUT_PATH_KEYS) {
		const value = result[key];
		if (typeof value === "string") result[key] = longPath(value);
	}
	if (typeof result.stateDir === "string") result.stateDir = path.resolve(result.stateDir);
	if (typeof result.publishState === "string") result.publishState = path.resolve(result.publishState);
	return result;
}
/** The run input of the page: only the fields `factory_start` takes, each with its type, and without the empty ones. */
function parsedInput(input) {
	if (input === void 0) return {};
	if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("input must be a JSON object");
	const entries = Object.entries(input);
	if (entries.length > MAX_INPUT_KEYS) throw new Error(`input must hold at most ${MAX_INPUT_KEYS} keys`);
	for (const [key] of entries) if (!RUN_INPUT_KEYS.has(key)) throw new Error(`input.${key} is not a factory_start input`);
	const kept = Object.fromEntries(entries.filter(([key, value]) => !isEmptyInput(key, value)));
	for (const [key, value] of Object.entries(kept)) {
		const error = inputFieldError(key, value);
		if (error) throw new Error(error);
	}
	return normalisedInput(kept);
}
/** A run request from the page: the workflow, its goal and the run input, the same fields `factory_start` takes. */
function parseWorkflowRun(body) {
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("the request body must be a JSON object");
	const b = body;
	if (typeof b.workflow !== "string" || !WORKFLOW_NAME.test(b.workflow)) throw new Error("workflow must be a lowercase kebab-case name");
	const workflow = b.workflow;
	if (b.goal !== void 0 && typeof b.goal !== "string") throw new Error(`goal must be a string of at most ${MAX_GOAL_CHARS} characters`);
	const goal = typeof b.goal === "string" ? b.goal.trim() : "";
	if (goal.length > MAX_GOAL_CHARS) throw new Error(`goal must be a string of at most ${MAX_GOAL_CHARS} characters`);
	const projectId = b.projectId;
	if (projectId !== void 0 && (typeof projectId !== "string" || !PROJECT_ID.test(projectId))) throw new Error("projectId must be a lowercase kebab-case name");
	return {
		workflow,
		goal: goal || `Run ${workflow}`,
		...typeof projectId === "string" ? { projectId } : {},
		input: parsedInput(b.input)
	};
}
/** The status file named in a status run's state; only JSON files in the factory home's project-status folder. */
function statusFileOf(state, statusDir = path.join(homeDataDir(), "project-status")) {
	if (!state || typeof state !== "object") return null;
	const root = path.resolve(statusDir);
	const queue = [state];
	while (queue.length) {
		const value = queue.shift();
		if (!value || typeof value !== "object") continue;
		for (const [key, inner] of Object.entries(value)) if (key === "file" && typeof inner === "string" && inner.endsWith(".json")) {
			const full = path.resolve(inner);
			if (full.startsWith(root + path.sep) && fs.existsSync(full)) return full;
		} else if (inner && typeof inner === "object") queue.push(inner);
	}
	return null;
}
function readJson(file) {
	return JSON.parse(fs.readFileSync(file, "utf8"));
}
async function finishFakeRun(factory, goal) {
	const { run } = factory.start(goal);
	factory.confirm(run.runId, { backend: { kind: "fake" } });
	for (;;) {
		const { run: current } = await factory.waitForChange(run.runId, 3e4);
		const question = current.pendingQuestion;
		if (current.status === "waiting_for_user" && question) {
			factory.answer(run.runId, question.id, question.id === "q-budget-pause" ? "continue" : "extend");
			continue;
		}
		if (current.status !== "running") return current;
	}
}
/** Runs of this process that wait for an answer with fixed choices: the viewer can answer them. */
function answerable(factory) {
	if (!factory) return [];
	return [...factory.runs.values()].filter((run) => run.status === "waiting_for_user" && run.ownerPid === process.pid && Boolean(run.pendingQuestion));
}
var MEASUREMENT_TOOLS = /* @__PURE__ */ new Set(["opencode", "codex"]);
var STEP_ID = /^[a-z0-9][a-z0-9-]*$/;
function isMeasurementTool(value) {
	return typeof value === "string" && MEASUREMENT_TOOLS.has(value);
}
/** The registered project of an id, or the refusal naming it. */
function registeredProject(projectId) {
	const project = readRegistry().projects.find((candidate) => candidate.id === projectId);
	if (!project) throw new Error(`no registered project ${projectId}`);
	return project;
}
var commandLine = (value) => Array.isArray(value) && value.every((part) => typeof part === "string") ? value.join(" ") : null;
function pluginPackage(value) {
	if (typeof value === "string") return value.trim() || null;
	if (Array.isArray(value)) {
		for (const entry of value) {
			const name = pluginPackage(entry);
			if (name) return name;
		}
		return null;
	}
	const name = value?.package;
	return typeof name === "string" && name.trim() ? name : null;
}
/** The image and the two command lines the consent dialog names, read from the project's `opencode.json`. */
function analysisCommands(projectDir) {
	const base = {
		image: ANALYSIS_IMAGE,
		mcpServer: null,
		plugin: null
	};
	const file = path.join(projectDir, "opencode.json");
	if (!fs.existsSync(file)) return base;
	let config;
	try {
		config = JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return base;
	}
	const mcp = config.mcp && typeof config.mcp === "object" && !Array.isArray(config.mcp) ? config.mcp : {};
	const servers = mcp.servers && typeof mcp.servers === "object" && !Array.isArray(mcp.servers) ? mcp.servers : {};
	const mcpServer = [...Object.values(mcp), ...Object.values(servers)].map((entry) => commandLine(entry?.command)).find((line) => line !== null) ?? null;
	return {
		...base,
		mcpServer,
		plugin: pluginPackage(config.plugins) ?? pluginPackage(config.plugin)
	};
}
function ledgerSteps(projectDir, workflow) {
	const ledger = defaultLedgerFile(projectDir);
	return fs.existsSync(ledger) ? readAuditLedger({
		ledger,
		workflow
	}) : [];
}
function approvedSteps(projectDir, workflow) {
	const approvals = defaultApprovalsFile(projectDir);
	return fs.existsSync(approvals) ? readApprovalSteps({
		approvals,
		workflow
	}) : [];
}
/** Every catalogued step of one workflow with one status, in the documented precedence. */
function stepsWithStatus(projectDir, workflow, tool) {
	const measured = new Map(ledgerSteps(projectDir, workflow).map((entry) => [entry.step, entry]));
	const approved = new Set(approvedSteps(projectDir, workflow));
	return measurementStepsFor(workflow).map((step) => {
		if (step.tool !== tool) return {
			...step,
			status: "not-applicable"
		};
		const entry = measured.get(step.id);
		const ledger = entry ? {
			verdict: entry.verdict,
			deltaTokens: entry.deltaTokens,
			totalTokens: entry.totalTokens
		} : {};
		if (approved.has(step.id)) return {
			...step,
			status: entry ? "applied" : "approved",
			...ledger
		};
		return {
			...step,
			status: "suggested",
			...ledger
		};
	});
}
/** `{ projectId, workflow, step }` of an approval: only the known fields, all required. */
function parseAgentStepApproval(body) {
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("the request body must be a JSON object");
	const fields = body;
	if (typeof fields.projectId !== "string" || !PROJECT_ID.test(fields.projectId)) throw new Error("projectId must be a lowercase kebab-case name");
	if (typeof fields.workflow !== "string" || !WORKFLOW_NAME.test(fields.workflow)) throw new Error("workflow must be a lowercase kebab-case name");
	if (typeof fields.step !== "string" || !STEP_ID.test(fields.step)) throw new Error("step must be a lowercase kebab-case step id");
	return {
		projectId: fields.projectId,
		workflow: fields.workflow,
		step: fields.step
	};
}
/** The start request: the project, the workflow, the tool and the fingerprint the operator consented to. */
function parseAnalysisStart(body) {
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("the request body must be a JSON object");
	const fields = body;
	if (typeof fields.projectId !== "string" || !PROJECT_ID.test(fields.projectId)) throw new Error("projectId must be a lowercase kebab-case name");
	if (typeof fields.workflow !== "string" || !WORKFLOW_NAME.test(fields.workflow)) throw new Error("workflow must be a lowercase kebab-case name");
	if (!isMeasurementTool(fields.tool)) throw new Error("tool must be opencode or codex");
	const fingerprint = fields.consentFingerprint;
	if (fingerprint !== void 0 && typeof fingerprint !== "string") throw new Error("consentFingerprint must be a string");
	return {
		projectId: fields.projectId,
		workflow: fields.workflow,
		tool: fields.tool,
		consentFingerprint: fingerprint ?? ""
	};
}
/** `{ runId }` of a stop request. */
function parseAnalysisStop(body) {
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("the request body must be a JSON object");
	const runId = body.runId;
	if (typeof runId !== "string" || !STEP_ID.test(runId)) throw new Error("runId must be an analysis run id");
	return { runId };
}
/** The registered project that holds a stored analysis run, or null when no history names it. */
function storedRunDir(runId) {
	for (const project of readRegistry().projects) {
		if (!fs.existsSync(historyFile(project.path))) continue;
		try {
			if (history(project.path).runs.some((run) => run.id === runId)) return project.path;
		} catch {
			continue;
		}
	}
	return null;
}
/** The smallest delta of a run's completed non-baseline stages, or null when none of them measured one. */
function bestDeltaOf(stages) {
	const measured = stages.filter((stage) => stage.stage !== "baseline" && stage.status === "completed" && typeof stage.deltaVsBaseline === "number").map((stage) => stage.deltaVsBaseline);
	return measured.length > 0 ? Math.min(...measured) : null;
}
function createDataApi(options) {
	const { factoryDir, dataDir, configFile, demo, factory } = options;
	const readConfig = () => {
		const text = fs.readFileSync(configFile, "utf8");
		return /\.ya?ml$/i.test(configFile) ? (0, import_dist.parse)(text) : JSON.parse(text);
	};
	const runsDir = path.join(dataDir, "runs");
	const listModels = options.listModels ?? availableModels;
	let fallbackAdapters = null;
	const recovery = /* @__PURE__ */ new Map();
	/** The Docker runner of the analysis: the injected one of the tests, else the module's default runner. */
	function analysisRunner() {
		return options.analysisRunner ?? defaultAnalysisRunner();
	}
	/** Runs the runner's recovery once per project, so a crash never leaves a container or a running row behind. */
	function recovered(project) {
		let pending = recovery.get(project.path);
		if (!pending) {
			pending = recoverAnalysis({
				projectDir: project.path,
				projectId: project.id
			}, analysisRunner());
			recovery.set(project.path, pending);
		}
		return pending;
	}
	/** The injected readers of the tests and the viewer server, else the readers of this machine, built on first use. */
	function sessionAdapters() {
		if (options.sessionAdapters) return options.sessionAdapters;
		fallbackAdapters ??= defaultSessionAdapters();
		return fallbackAdapters;
	}
	function runFiles() {
		if (!fs.existsSync(runsDir)) return [];
		return fs.readdirSync(runsDir).filter((f) => RUN_ID.test(path.basename(f, ".json")));
	}
	function allRunFiles() {
		const sources = [path.resolve(dataDir), ...path.resolve(dataDir) === path.resolve(homeDataDir()) ? readSources() : []];
		return [...new Set(sources)].flatMap((dir) => {
			const runs = path.join(dir, "runs");
			if (!fs.existsSync(runs)) return [];
			const source = dir === path.resolve(dataDir) ? "main" : `test · ${path.basename(dir)}`;
			return fs.readdirSync(runs).filter((f) => RUN_ID.test(path.basename(f, ".json"))).map((f) => ({
				file: path.join(runs, f),
				source
			}));
		});
	}
	let demoRun = null;
	/** The starts of this process still in flight, one per workflow: a second click waits for the first instead of doubling it. */
	const starting = /* @__PURE__ */ new Map();
	return {
		dataDir,
		async ensureDemo() {
			if (demoRun) {
				await demoRun;
				return false;
			}
			if (!demo || runFiles().length > 0) return false;
			demoRun = finishFakeRun(new Factory(dataDir, { backend: "fake" }), "add a greeting function (demo run, fake model)").catch((error) => {
				demoRun = null;
				throw error;
			});
			await demoRun;
			return true;
		},
		workflows() {
			const specs = loadWorkflowSpecs(path.join(factoryDir, "workflows"));
			const standalone = standaloneNames(specs, marketplaceDir());
			return specs.map((s) => ({
				...s,
				standalone: standalone.has(s.name)
			}));
		},
		agents() {
			const memoryLayer = memoryLayerOf(readConfig());
			const names = /* @__PURE__ */ new Set();
			for (const w of loadWorkflowSpecs(path.join(factoryDir, "workflows"))) for (const n of w.nodes) {
				if (n.agent) names.add(n.agent);
				if (n.skill) names.add(n.skill);
				for (const a of n.agents ?? []) if (a.agent) names.add(a.agent);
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
			return allRunFiles().flatMap(({ file, source }) => {
				try {
					return [{
						run: readJson(file),
						source
					}];
				} catch {
					return [];
				}
			}).map(({ run, source }) => ({
				run,
				source,
				report: runReport(run)
			})).map(({ run, source, report }) => ({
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
				harness: run.config?.backend?.kind === "cli" ? run.config.backend.cli ?? null : run.config?.backend?.kind ?? null,
				synthetic: report.synthetic,
				requestedModels: [...new Set(Object.values(run.config?.tiers ?? {}))],
				usedModels: [...new Set(run.ledger.filter((r) => r.kind === "llm" && r.model).map((r) => r.model ?? ""))]
			})).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
		},
		run(runId) {
			if (!RUN_ID.test(runId)) return null;
			const file = allRunFiles().find((f) => path.basename(f.file, ".json") === runId)?.file;
			if (!file || !fs.existsSync(file)) return null;
			const run = readJson(file);
			const { runId: id, goal, status, config, answers, ledger, events, pendingQuestion, pendingWorkItems } = run;
			return {
				run: {
					runId: id,
					goal,
					status,
					config,
					answers,
					ledger,
					events,
					pendingQuestion,
					pendingWorkItems
				},
				report: viewerReport(run, loadWorkflowSpecs(path.join(factoryDir, "workflows"))),
				questions: readQuestions(path.dirname(path.dirname(file)), id)
			};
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
				default: run.pendingQuestion?.default ?? null
			}));
		},
		answer(runId, questionId, answer) {
			const run = answerable(factory).find((r) => r.runId === runId);
			if (!factory || !run) throw new Error("this run does not wait for an answer from the viewer; answer it in the session that owns it");
			factory.answer(runId, questionId, answer);
			return this.pending();
		},
		async sessions(tool) {
			if (!isSessionTool(tool)) throw new Error("tool must be codex or opencode");
			const attachment = readAttachment(dataDir);
			const adapter = sessionAdapters()[tool];
			if (!adapter) return {
				tool,
				candidates: [],
				attachment,
				reason: `No ${tool} session reader is available in this process.`
			};
			try {
				return {
					tool,
					candidates: (await adapter.list()).flatMap((row) => isSessionTool(row.tool) ? [{
						...row,
						tool: row.tool,
						lastActivity: row.updatedAt
					}] : []),
					attachment,
					reason: null
				};
			} catch (error) {
				return {
					tool,
					candidates: [],
					attachment,
					reason: errorMessage(error)
				};
			}
		},
		async sessionMeasurements(tool, sessionId) {
			const checked = checkedSession(tool, sessionId);
			const records = readMeasurements(dataDir, checked.tool, checked.sessionId);
			const adapter = sessionAdapters()[checked.tool];
			const candidate = (adapter ? await adapter.list().catch(() => []) : []).find((row) => row.sessionId === checked.sessionId) ?? null;
			const last = records.at(-1) ?? null;
			const lastActivity = candidate?.updatedAt ?? last?.at ?? null;
			return {
				summary: {
					tool: checked.tool,
					sessionId: checked.sessionId,
					projectPath: candidate?.projectPath ?? last?.projectPath ?? null,
					title: candidate?.title ?? null,
					model: candidate?.model ?? last?.model ?? null,
					state: candidate?.state ?? null,
					updatedAt: lastActivity,
					lastActivity,
					requests: records.length,
					lastRequestAt: last?.at ?? null
				},
				records: records.slice(-200)
			};
		},
		async attachSession(tool, sessionId) {
			const checked = checkedSession(tool, sessionId);
			const adapter = sessionAdapters()[checked.tool];
			if (!adapter) throw new Error(`no ${checked.tool} session reader is available in this process`);
			appendMeasurements(dataDir, await adapter.measure(checked.sessionId));
			const attachment = {
				tool: checked.tool,
				sessionId: checked.sessionId,
				attachedAt: (/* @__PURE__ */ new Date()).toISOString()
			};
			writeAttachment(dataDir, attachment);
			return { attachment };
		},
		async diagnoseSession(tool, sessionId) {
			const checked = checkedSession(tool, sessionId);
			if (!factory) throw new Error("this viewer cannot start runs; open the viewer of the factory server");
			if (!loadedWorkflows().has("session-diagnose")) throw new Error(`workflow ${SESSION_DIAGNOSE_WORKFLOW} is not installed`);
			const input = {
				session: checked.sessionId,
				sessionTool: checked.tool
			};
			return startViewerRun(SESSION_DIAGNOSE_WORKFLOW, `Diagnose session ${checked.sessionId}`, input, () => activeSessionRun(factory, checked.sessionId));
		},
		opencodeAudit(projectId, workflow) {
			const project = registeredProject(projectId);
			if (!loadedWorkflows().has(workflow)) throw new Error(`workflow ${workflow} is not installed`);
			const audit = auditOpenCode({
				projectDir: project.path,
				workflow,
				workflowsDir: workflowsDir()
			});
			const latest = latestStatus(projectRuns().filter((candidate) => candidate.run.input?.projectId === projectId && candidate.run.input?.workflow === workflow), OPTIMIZER_WORKFLOW);
			const state = latest?.run.state ?? {};
			const report = state.report?.report;
			return {
				...audit,
				comparison: state.compare ?? null,
				runId: latest?.run.runId ?? null,
				upstream: typeof report?.upstream === "string" ? report.upstream : null,
				steps: stepsWithStatus(project.path, workflow, "opencode").map((step) => ({
					...step,
					step: step.id
				}))
			};
		},
		agentSteps(projectId, workflow, tool) {
			const project = registeredProject(projectId);
			if (!loadedWorkflows().has(workflow)) throw new Error(`workflow ${workflow} is not installed`);
			return stepsWithStatus(project.path, workflow, tool);
		},
		approveAgentStep(request, tool) {
			const project = registeredProject(request.projectId);
			if (!loadedWorkflows().has(request.workflow)) throw new Error(`workflow ${request.workflow} is not installed`);
			if (!measurementStepsFor(request.workflow).some((step) => step.id === request.step)) throw new Error(`workflow ${request.workflow} has no measurement step ${request.step}`);
			recordApproval({
				approvals: defaultApprovalsFile(project.path),
				workflow: request.workflow,
				step: request.step
			});
			return stepsWithStatus(project.path, request.workflow, tool);
		},
		async analysisConsent(projectId) {
			const project = registeredProject(projectId);
			await recovered(project);
			const runner = analysisRunner();
			const fingerprint = runner.fingerprint ? await runner.fingerprint(project.path) : await environmentFingerprint(project.path);
			return {
				fingerprint,
				recorded: readConsent(project.path).includes(fingerprint),
				commands: analysisCommands(project.path)
			};
		},
		async analysisStart(request) {
			const project = registeredProject(request.projectId);
			if (!loadedWorkflows().has(request.workflow)) throw new Error(`workflow ${request.workflow} is not installed`);
			const live = liveRunFor(request.projectId, request.workflow);
			if (live) throw new Error(`analysis ${live.runId} is still running for ${request.workflow} of ${request.projectId}; stop it first.`);
			await recovered(project);
			return {
				runId: await startAnalysis({
					projectDir: project.path,
					projectId: request.projectId,
					workflow: request.workflow,
					tool: request.tool,
					consent: request.consentFingerprint
				}, analysisRunner()),
				status: "running"
			};
		},
		async analysisStop(runId) {
			if (liveAnalysisRun(runId)) {
				await stopAnalysis(runId);
				return {
					runId,
					status: "stopped"
				};
			}
			for (const project of readRegistry().projects) {
				if (!fs.existsSync(historyFile(project.path))) continue;
				const run = history(project.path).runs.find((candidate) => candidate.id === runId);
				if (!run) continue;
				if (run.status !== "running") return {
					runId,
					status: run.status
				};
				finishRun(project.path, runId, {
					status: "stopped",
					finishedAt: (/* @__PURE__ */ new Date()).toISOString()
				});
				return {
					runId,
					status: "stopped"
				};
			}
			return null;
		},
		async analysisRun(runId) {
			const live = liveAnalysisRun(runId);
			const projectDir = live?.projectDir ?? storedRunDir(runId);
			if (!projectDir) return {
				runId: null,
				status: "idle",
				stages: []
			};
			const { runs, stages } = history(projectDir);
			return {
				runId,
				status: runs.find((candidate) => candidate.id === runId)?.status ?? live?.status ?? "unknown",
				stages: stages.filter((stage) => stage.runId === runId).map(stageViewOf)
			};
		},
		async analysisHistory(projectId, workflow) {
			const project = registeredProject(projectId);
			await recovered(project);
			const { runs, stages } = history(project.path);
			const rows = runs.filter((run) => run.projectId === projectId).map((run) => {
				const own = stages.filter((stage) => stage.runId === run.id);
				return {
					...run,
					stages: own.map(stageViewOf),
					bestDeltaTokens: bestDeltaOf(own)
				};
			});
			const runner = analysisRunner();
			const currentFingerprint = runner.fingerprint ? await runner.fingerprint(project.path) : await environmentFingerprint(project.path);
			const last = await lastRun({
				projectDir: project.path,
				projectId,
				workflow,
				currentFingerprint
			});
			const lastStages = last ? stages.filter((stage) => stage.runId === last.run.id) : [];
			return {
				runs: rows,
				lastRun: last ? {
					...last.run,
					stages: lastStages.map(stageViewOf),
					bestDeltaTokens: bestDeltaOf(lastStages),
					stale: last.stale,
					changedFiles: last.changedFiles
				} : null
			};
		},
		runEvents(runId) {
			if (!RUN_ID.test(runId)) return null;
			const live = factory?.runs.get(runId);
			if (live) return {
				status: live.status,
				events: live.events
			};
			const file = allRunFiles().find((candidate) => path.basename(candidate.file, ".json") === runId)?.file;
			if (!file) return null;
			try {
				const run = readJson(file);
				return {
					status: run.status,
					events: run.events
				};
			} catch {
				return null;
			}
		},
		async update() {
			return {
				...await updateMarketplace(hostExec, marketplaceDir()),
				...scan(factoryDir)
			};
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
					const data = latest ? readStatusFile(latest.run) : null;
					return {
						...p,
						exists: fs.existsSync(p.path),
						runs: own.length,
						analyzing: activeStatus(own, statusWorkflow)?.runId ?? null,
						status: latest ? {
							runId: latest.run.runId,
							createdAt: latest.createdAt,
							summary: data?.summary ?? null,
							counts: data?.counts ?? null
						} : null
					};
				})
			};
		},
		projectStatus(id) {
			const latest = latestStatus(projectRuns().filter((r) => r.run.input?.projectId === id), projectsOf(readConfig()).statusWorkflow);
			if (!latest) return null;
			return {
				runId: latest.run.runId,
				status: latest.run.status,
				createdAt: latest.createdAt,
				data: readStatusFile(latest.run)
			};
		},
		async projectsAction(request) {
			if (request.action === "analyze") return analyze(request.id ?? "");
			if (request.action === "merge") return merge(request.id ?? "");
			return projectsAction({
				...request,
				action: request.action
			});
		},
		sync() {
			return startSyncRun();
		},
		checkWorkflow(name) {
			const dir = process.env.FACTORY_WORKFLOWS_DIR ?? path.join(factoryDir, "workflows");
			const check = checkWorkflow(dir, name);
			let counts = {
				nodes: 0,
				edges: 0
			};
			try {
				const spec = loadWorkflowSpecs(dir).find((candidate) => candidate.name === name);
				if (spec) counts = {
					nodes: spec.nodes.length,
					edges: spec.edges.length
				};
			} catch {}
			return {
				name,
				ok: check.ok,
				errors: check.errors,
				...counts
			};
		},
		async runWorkflow(request) {
			if (!factory) throw new Error("this viewer cannot start runs; open the viewer of the factory server");
			if (!loadedWorkflows().has(request.workflow)) throw new Error(`workflow ${request.workflow} is not installed`);
			return {
				...await startViewerRun(request.workflow, request.goal, projectScopedInput(request.projectId, request.input), () => null),
				workflow: request.workflow,
				goal: request.goal
			};
		},
		models() {
			return modelsView();
		},
		async saveModels(body) {
			if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("the request body must be a JSON object");
			const tiers = body.tiers;
			const pinned = parseTierModelsEnv(process.env.FACTORY_TIER_MODELS);
			const blocked = tiers && typeof tiers === "object" && !Array.isArray(tiers) ? TIERS.filter((tier) => tier in tiers && pinned[tier] !== void 0) : [];
			if (blocked.length > 0) throw new Error(`FACTORY_TIER_MODELS sets ${blocked.join(", ")} on this machine, so the page cannot change ${blocked.length === 1 ? "it" : "them"}. Change the variable in ~/.skill-factory/.env or the environment instead.`);
			saveTierModels(tiers);
			return modelsView();
		}
	};
	/** The CLI a viewer-started run uses; without a configured status backend it is `opencode`, like the proposal. */
	function statusCli() {
		return loadFactoryConfig().projects.statusBackend?.cli ?? "opencode";
	}
	async function modelsView() {
		const cli = statusCli();
		const tiers = tierModels(DEFAULT_TIER_MODELS);
		const cliModels = Object.fromEntries(TIERS.map((tier) => [tier, cliModelId(cli, tiers[tier])]));
		const available = await listModels(cli);
		const missing = available ? TIERS.filter((tier) => !available.includes(cliModels[tier])) : [];
		const saved = readTierModels();
		const pinnedEnv = parseTierModelsEnv(process.env.FACTORY_TIER_MODELS);
		const envPinned = TIERS.filter((tier) => pinnedEnv[tier] !== void 0);
		return {
			cli,
			tiers,
			saved,
			configured: Object.keys(saved).length > 0,
			available,
			missing,
			cliModels,
			envPinned
		};
	}
	/**
	* The tiers a run of this workflow uses: the role tier the config resolves for every role the workflow declares
	* (factory.yaml wins over the workflow, as in engine.start), plus the supervisor role when the post-run agent runs.
	*/
	function usedTiers(workflow) {
		const config = loadFactoryConfig();
		const tiers = /* @__PURE__ */ new Set();
		for (const [role, declared] of Object.entries(loadedWorkflows().get(workflow)?.roles ?? {})) tiers.add(config.roles[role] ?? declared);
		if (config.supervisor) tiers.add(config.roles.supervisor ?? "low");
		return [...tiers];
	}
	/** Refuses a run whose first model call would fail, with the reason and where to change the models. */
	async function assertModels(workflow) {
		const cli = statusCli();
		const available = await listModels(cli);
		if (!available) return;
		if (available.length === 0) throw new Error(`The ${cli} CLI lists no models here, so the run would stop at its first model call. Sign in or add a provider, then check again.`);
		const tiers = tierModels(DEFAULT_TIER_MODELS);
		const missing = usedTiers(workflow).filter((tier) => !available.includes(cliModelId(cli, tiers[tier])));
		if (missing.length === 0) return;
		const detail = missing.map((tier) => `${tier} uses ${cliModelId(cli, tiers[tier])}`).join(", ");
		throw new Error(`The ${cli} CLI does not list ${missing.length === 1 ? "the model of a tier this run uses" : "the models of tiers this run uses"}: ${detail}. The run would stop at its first model call. Set the tier models in the Models section of the Projects page.`);
	}
	async function analyze(id) {
		const scoped = projectScopedInput(id, {});
		return startProjectRun(id, projectsOf(readConfig()).statusWorkflow, `Status of project ${id}`, { marketplace: scoped.marketplace ?? marketplaceDir() });
	}
	async function merge(id) {
		const scoped = projectScopedInput(id, {});
		return startProjectRun(id, projectsOf(readConfig()).mergeWorkflow, `Merge marketplace updates into project ${id}`, { marketplace: scoped.marketplace ?? marketplaceDir() });
	}
	async function startProjectRun(id, workflow, goal, extra) {
		if (!factory) throw new Error("this viewer cannot start runs; open the viewer of the factory server");
		if (!loadedWorkflows().has(workflow)) throw new Error(`workflow ${workflow} is not installed`);
		return startViewerRun(workflow, goal, projectScopedInput(id, extra), () => activeStatus(projectRuns().filter((r) => r.run.input?.projectId === id), workflow));
	}
	/**
	* Starts the workflow sync the stale badge names: the run `factory_start` creates for `olko-workflow-sync`, over
	* the marketplace checkout and the factory workflows folder. A sync this process already runs is reused.
	*/
	async function startSyncRun() {
		if (!factory) throw new Error("this viewer cannot start runs; open the viewer of the factory server");
		if (!loadedWorkflows().has("olko-workflow-sync")) throw new Error(`workflow ${SYNC_WORKFLOW} is not installed`);
		return startViewerRun(SYNC_WORKFLOW, "Sync the factory workflows with the marketplace", {
			marketplace: longPath(marketplaceDir()),
			workflowsDir: longPath(path.join(factoryDir, "workflows"))
		}, () => activeStatus(ownedRuns(factory), SYNC_WORKFLOW));
	}
	/**
	* Starts a workflow on the configured status backend, or returns the run of that workflow already in progress.
	* The reuse check runs again after the model probe and once per workflow at a time, so a double click never
	* starts two runs.
	*/
	async function startViewerRun(workflow, goal, input, running) {
		if (!factory) throw new Error("this viewer cannot start runs; open the viewer of the factory server");
		const active = running();
		if (active) return {
			runId: active.runId,
			status: active.status,
			reused: true
		};
		const flightKey = input.session ? `${workflow}\u0000${input.session}` : workflow;
		const pending = starting.get(flightKey);
		if (pending) return pending;
		const start = (async () => {
			const { statusBackend } = loadFactoryConfig().projects;
			if (!statusBackend && factory.backendKind === "delegate") throw new Error(`workflow ${workflow} needs a CLI backend: set projects.statusBackend in the factory config`);
			await assertModels(workflow);
			const appeared = running();
			if (appeared) return {
				runId: appeared.runId,
				status: appeared.status,
				reused: true
			};
			const { run } = factory.start(goal, void 0, {
				workflow,
				input
			});
			try {
				const started = factory.confirm(run.runId, statusBackend ? { backend: statusBackend } : {});
				return {
					runId: started.runId,
					status: started.status,
					reused: false
				};
			} catch (error) {
				factory.cancel(run.runId);
				throw error;
			}
		})();
		starting.set(flightKey, start);
		try {
			return await start;
		} finally {
			starting.delete(flightKey);
		}
	}
	/**
	* The runs this process runs, so it can report and answer them: the live ones it holds, and the files a run it
	* started left behind even before its owner was written to disk.
	*/
	function ownedRuns(owner) {
		const live = [...owner.runs.values()].map((run) => ({ run }));
		const ids = new Set(live.map(({ run }) => run.runId));
		return [...live, ...storedRuns().filter(({ run }) => !ids.has(run.runId) && run.ownerPid === process.pid)];
	}
	function projectRuns() {
		return storedRuns().filter(({ run }) => run.input?.projectId).map(({ run }) => ({
			run,
			createdAt: run.events[0]?.at ?? null
		}));
	}
	/** Every run file the viewer can read, from the given data dir and the registered data sources. */
	function storedRuns() {
		return allRunFiles().flatMap(({ file }) => {
			try {
				return [{ run: readJson(file) }];
			} catch {
				return [];
			}
		});
	}
}
function activeStatus(runs, workflow) {
	return runs.find((r) => r.run.workflow === workflow && IN_PROGRESS.has(r.run.status))?.run ?? null;
}
/** The live diagnostic run of one session: another session's run is never reused. */
function activeSessionRun(factory, sessionId) {
	return [...factory.runs.values()].find((run) => run.workflow === "session-diagnose" && run.input?.session === sessionId && IN_PROGRESS.has(run.status)) ?? null;
}
function latestStatus(runs, workflow) {
	return runs.filter((r) => r.run.workflow === workflow && r.run.status === "done").sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0] ?? null;
}
function readStatusFile(run) {
	const file = statusFileOf(run.state);
	if (!file) return null;
	try {
		return readJson(file);
	} catch {
		return null;
	}
}
function scan(factoryDir) {
	const marketplace = marketplaceDir();
	let head = "";
	try {
		head = execFileSync("git", [
			"-C",
			marketplace,
			"rev-parse",
			"HEAD"
		], {
			encoding: "utf8",
			stdio: [
				"ignore",
				"pipe",
				"pipe"
			]
		}).trim();
	} catch {
		head = "";
	}
	return scanMarketplace({
		specs: loadWorkflowSpecs(path.join(factoryDir, "workflows")),
		lock: readLock(),
		marketplace,
		head,
		exists: (name) => describeAgent(name) !== null
	});
}
/**
* A state-changing request must come from the viewer page itself: the custom header forces a CORS preflight, and
* the Origin, which browsers send on every cross-origin POST, must be one of the viewer's own hosts with its port.
*/
function isViewerAction(req, action, allowedHosts) {
	if (req.headers?.["x-factory-action"] !== action) return false;
	const origin = String(req.headers?.origin ?? "");
	if (!origin) return true;
	try {
		const parsed = new URL(origin);
		return (parsed.protocol === "http:" || parsed.protocol === "https:") && allowedHosts.has(parsed.host.toLowerCase());
	} catch {
		return false;
	}
}
/** How often the run stream reads the events; one SSE event per new run event, then close on a terminal status. */
var STREAM_INTERVAL_MS = 250;
function lastEventId(req) {
	const header = req.headers?.["last-event-id"];
	const value = Number(Array.isArray(header) ? header[0] : header);
	return Number.isInteger(value) && value > 0 ? value : 0;
}
/** `GET /api/runs/<id>/stream`: reads the owned in-memory run, else its file, and never invents an event. */
function streamRun(api, runId, req, res) {
	if (typeof res.write !== "function") {
		res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: "this server cannot stream a run" }));
		return;
	}
	res.writeHead(200, {
		"content-type": "text/event-stream; charset=utf-8",
		"cache-control": "no-cache",
		connection: "keep-alive"
	});
	res.write("retry: 250\n\n");
	const write = (chunk) => res.write?.(chunk);
	let sent = lastEventId(req);
	let closed = false;
	let timer;
	const finish = () => {
		if (closed) return;
		closed = true;
		if (timer) clearInterval(timer);
		res.end?.();
	};
	const tick = () => {
		if (closed) return;
		const snapshot = api.runEvents(runId);
		if (!snapshot) {
			write(`data: ${JSON.stringify({
				type: "stream_error",
				error: "run not found"
			})}\n\n`);
			finish();
			return;
		}
		for (let index = sent; index < snapshot.events.length; index += 1) {
			const event = snapshot.events[index];
			if (!event) continue;
			write(`id: ${index + 1}\ndata: ${JSON.stringify(event)}\n\n`);
		}
		sent = Math.max(sent, snapshot.events.length);
		if (ENDED_STATUS.has(snapshot.status)) finish();
	};
	timer = setInterval(tick, STREAM_INTERVAL_MS);
	timer.unref();
	res.on?.("close", finish);
	tick();
}
/** The viewer API; `allowedHosts` are the viewer's own `host:port` values, the only origins its actions accept. */
function apiMiddleware(api, allowedHosts) {
	return async (req, res, next) => {
		const url = new URL(req.url ?? "/", "http://localhost");
		const send = (status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
		if (req.method === "POST" && url.pathname === "/api/sessions/attach") {
			if (!isViewerAction(req, "attach-session", allowedHosts)) return send(403, { error: "attaching a session needs the viewer's own request" });
			try {
				const { tool, sessionId } = parseSessionRequest(await readBody(req));
				return send(200, await api.attachSession(tool, sessionId));
			} catch (error) {
				return send(400, { error: errorMessage(error) });
			}
		}
		if (req.method === "POST" && url.pathname === "/api/sessions/diagnose") {
			if (!isViewerAction(req, "run-session-diagnose", allowedHosts)) return send(403, { error: "starting a diagnostic needs the viewer's own request" });
			let request;
			try {
				request = parseSessionRequest(await readBody(req));
			} catch (error) {
				return send(400, { error: errorMessage(error) });
			}
			try {
				return send(200, await api.diagnoseSession(request.tool, request.sessionId));
			} catch (error) {
				return send(409, { error: errorMessage(error) });
			}
		}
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
			let request;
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
		if (req.method === "POST" && answerMatch?.[1] !== void 0) {
			if (!isViewerAction(req, "answer", allowedHosts)) return send(403, { error: "an answer needs the viewer's own request" });
			try {
				return send(200, api.answer(answerMatch[1], url.searchParams.get("question") ?? "", url.searchParams.get("answer") ?? ""));
			} catch (error) {
				return send(409, { error: errorMessage(error) });
			}
		}
		if (req.method === "POST" && url.pathname === "/api/agent-steps/approve") {
			if (!isViewerAction(req, "agent-steps", allowedHosts)) return send(403, { error: "approving a step needs the viewer's own request" });
			let request;
			try {
				request = parseAgentStepApproval(await readBody(req));
			} catch (error) {
				return send(400, { error: errorMessage(error) });
			}
			try {
				return send(200, { steps: api.approveAgentStep(request, "opencode") });
			} catch (error) {
				return send(400, { error: errorMessage(error) });
			}
		}
		if (req.method === "POST" && url.pathname === "/api/analysis/start") {
			if (!isViewerAction(req, "analysis-start", allowedHosts)) return send(403, { error: "starting an analysis needs the viewer's own request" });
			let request;
			try {
				request = parseAnalysisStart(await readBody(req));
				registeredProject(request.projectId);
				if (!loadedWorkflows().has(request.workflow)) throw new Error(`workflow ${request.workflow} is not installed`);
			} catch (error) {
				return send(400, { error: errorMessage(error) });
			}
			try {
				return send(200, await api.analysisStart(request));
			} catch (error) {
				const message = errorMessage(error);
				return send(/docker/i.test(message) ? 503 : 409, { error: message });
			}
		}
		if (req.method === "POST" && url.pathname === "/api/analysis/stop") {
			if (!isViewerAction(req, "analysis-stop", allowedHosts)) return send(403, { error: "stopping an analysis needs the viewer's own request" });
			let request;
			try {
				request = parseAnalysisStop(await readBody(req));
			} catch (error) {
				return send(400, { error: errorMessage(error) });
			}
			try {
				const stopped = await api.analysisStop(request.runId);
				return stopped ? send(200, stopped) : send(404, { error: `no analysis run ${request.runId}` });
			} catch (error) {
				return send(409, { error: errorMessage(error) });
			}
		}
		if (req.method !== "GET") return next();
		try {
			const streamMatch = url.pathname.match(/^\/api\/runs\/([^/]+)\/stream$/);
			if (streamMatch?.[1] !== void 0) return streamRun(api, streamMatch[1], req, res);
			if (url.pathname === "/api/sessions") {
				const tool = url.searchParams.get("tool");
				if (!isSessionTool(tool)) return send(400, { error: "tool must be codex or opencode" });
				return send(200, await api.sessions(tool));
			}
			if (url.pathname === "/api/sessions/measurements") {
				const tool = url.searchParams.get("tool");
				const sessionId = url.searchParams.get("session");
				if (!isSessionTool(tool) || !isSessionId(sessionId)) return send(400, { error: "tool must be codex or opencode and session a session id" });
				return send(200, await api.sessionMeasurements(tool, sessionId));
			}
			if (url.pathname === "/api/stale") return send(200, api.stale());
			if (url.pathname === "/api/pending") return send(200, api.pending());
			if (url.pathname === "/api/opencode-audit") {
				const host = String(req.headers?.host ?? "").toLowerCase();
				if (!allowedHosts.has(host)) return send(403, { error: "the OpenCode audit is only for the viewer's own host" });
				try {
					return send(200, api.opencodeAudit(url.searchParams.get("projectId") ?? "", url.searchParams.get("workflow") ?? ""));
				} catch (error) {
					return send(400, { error: errorMessage(error) });
				}
			}
			if (url.pathname === "/api/agent-steps") {
				const tool = url.searchParams.get("tool") ?? "opencode";
				if (!isMeasurementTool(tool)) return send(400, { error: "tool must be opencode or codex" });
				try {
					return send(200, { steps: api.agentSteps(url.searchParams.get("projectId") ?? "", url.searchParams.get("workflow") ?? "", tool) });
				} catch (error) {
					return send(400, { error: errorMessage(error) });
				}
			}
			if (url.pathname === "/api/analysis/consent") try {
				return send(200, await api.analysisConsent(url.searchParams.get("projectId") ?? ""));
			} catch (error) {
				return send(400, { error: errorMessage(error) });
			}
			if (url.pathname === "/api/analysis/run") return send(200, await api.analysisRun(url.searchParams.get("id") ?? ""));
			if (url.pathname === "/api/analysis/history") try {
				return send(200, await api.analysisHistory(url.searchParams.get("projectId") ?? "", url.searchParams.get("workflow") ?? ""));
			} catch (error) {
				return send(400, { error: errorMessage(error) });
			}
			if (url.pathname === "/api/workflows") return send(200, api.workflows());
			const checkMatch = url.pathname.match(/^\/api\/workflows\/([a-z][a-z0-9-]*)\/check$/);
			if (checkMatch?.[1] !== void 0) return send(200, api.checkWorkflow(checkMatch[1]));
			if (url.pathname === "/api/agents") return send(200, api.agents());
			if (url.pathname === "/api/config") return send(200, api.config());
			if (url.pathname === "/api/projects") return send(200, api.projects());
			if (url.pathname === "/api/models") {
				if (!isViewerAction(req, "models", allowedHosts)) return send(403, { error: "models needs the viewer's own request" });
				return send(200, await api.models());
			}
			const projectMatch = url.pathname.match(/^\/api\/projects\/([a-z0-9][a-z0-9-]*)\/status$/);
			if (projectMatch?.[1] !== void 0) {
				const status = api.projectStatus(projectMatch[1]);
				return status ? send(200, status) : send(404, { error: "no finished status run for this project" });
			}
			if (url.pathname === "/api/runs") {
				await api.ensureDemo();
				return send(200, api.runs());
			}
			const match = url.pathname.match(/^\/api\/runs\/([^/]+)$/);
			if (match?.[1] !== void 0) {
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
// src/viewer-routes.ts
var PREFIX = "/viewer";
var TYPES = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".ico": "image/x-icon",
	".json": "application/json"
};
function viewerUrlFor(publicUrl, runId) {
	return `${publicUrl.replace(/\/$/, "")}${PREFIX}/?run=${encodeURIComponent(runId)}`;
}
function allowedHostsFor(publicUrl, port) {
	const hosts = /* @__PURE__ */ new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
	hosts.add(new URL(publicUrl).host.toLowerCase());
	return hosts;
}
function staticFile(viewerDir, relativePath) {
	const root = path.resolve(viewerDir);
	const full = path.resolve(root, relativePath === "" ? "index.html" : relativePath);
	if (full !== root && !full.startsWith(root + path.sep)) return null;
	if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return null;
	return full;
}
/** Ends a request whose handler threw: a 500 when nothing was sent yet, otherwise the connection is dropped; the process keeps serving. */
function failRequest(res, error) {
	console.error(`request failed: ${error instanceof Error ? error.message : String(error)}`);
	if (res.headersSent) {
		res.destroy();
		return;
	}
	res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "internal error" }));
}
var POST_PATHS = [
	/^\/viewer\/api\/update$/,
	/^\/viewer\/api\/sync$/,
	/^\/viewer\/api\/projects$/,
	/^\/viewer\/api\/models$/,
	/^\/viewer\/api\/workflows\/run$/,
	/^\/viewer\/api\/runs\/[^/]+\/answer$/,
	/^\/viewer\/api\/sessions\/attach$/,
	/^\/viewer\/api\/sessions\/diagnose$/,
	/^\/viewer\/api\/agent-steps\/approve$/,
	/^\/viewer\/api\/analysis\/start$/,
	/^\/viewer\/api\/analysis\/stop$/
];
function viewerHandler({ viewerDir, dataDir, factoryDir, configFile, allowedHosts, factory, demo = false, serveStatic = true, sessionAdapters }) {
	const api = apiMiddleware(createDataApi({
		factoryDir,
		dataDir,
		configFile,
		demo,
		...factory ? { factory } : {},
		...sessionAdapters ? { sessionAdapters } : {}
	}), allowedHosts);
	const csp = cspMiddleware();
	return (req, res) => {
		const url = new URL(req.url ?? "/", "http://localhost");
		if (url.pathname !== PREFIX && !url.pathname.startsWith(`${PREFIX}/`)) return false;
		if (!allowedHosts.has(String(req.headers.host ?? "").toLowerCase())) {
			res.writeHead(403, { "content-type": "text/plain" }).end("forbidden host");
			return true;
		}
		if (req.method !== "GET" && !(req.method === "POST" && POST_PATHS.some((p) => p.test(url.pathname)))) {
			res.writeHead(405, { allow: "GET" }).end();
			return true;
		}
		if (url.pathname === PREFIX) {
			res.writeHead(302, { location: `${PREFIX}/${url.search}` }).end();
			return true;
		}
		let relative;
		try {
			relative = decodeURIComponent(url.pathname.slice(8));
		} catch {
			res.writeHead(400, { "content-type": "text/plain" }).end("malformed path");
			return true;
		}
		res.setHeader("x-content-type-options", "nosniff");
		res.setHeader("referrer-policy", "no-referrer");
		if (relative.startsWith("api/")) {
			req.url = `/${relative}${url.search}`;
			api(req, res, () => res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not found" })));
			return true;
		}
		if (!serveStatic) return false;
		if (!fs.existsSync(path.join(viewerDir, "index.html"))) {
			res.writeHead(503, { "content-type": "text/plain" }).end("viewer is not built; run the factory setup (node factory/setup.ts)");
			return true;
		}
		const file = staticFile(viewerDir, relative);
		if (!file) {
			res.writeHead(404, { "content-type": "text/plain" }).end("not found");
			return true;
		}
		const type = TYPES[path.extname(file)] ?? "application/octet-stream";
		res.setHeader("content-type", type);
		if (type.startsWith("text/html")) {
			res.setHeader("cache-control", "no-store");
			csp(req, res, () => {});
		}
		res.end(fs.readFileSync(file));
		return true;
	};
}
export { parseCli as _, defaultSessionAdapters as a, loadFactoryConfig as b, projectScopedInput as c, availableModels as d, cliExecutor as f, parseBackend as g, Factory as h, viewerUrlFor as i, projectsAction as l, hostExec as m, failRequest as n, startSessionIngest as o, cliModelId as p, viewerHandler as r, listProjects as s, allowedHostsFor as t, definedFields as u, marketplaceDir as v, homeEnvNote as x, errorMessage as y };
