import { A as ZodNullable, D as ZodBoolean, E as ZodArray, F as _enum, G as object, J as record, L as array, M as ZodObject, N as ZodOptional, O as ZodDefault, P as ZodString, Q as toJSONSchema, R as boolean, St as writeFileAtomic, T as mustache, W as number, Y as string, Z as unknown, _ as isSessionTool, _t as longPath, a as expandWorkflowDir, b as writeAttachment, c as loadWorkflowSpecs, ft as FACTORY_DIR, g as isSessionId, h as appendMeasurements, ht as homeDataDir, i as workflowsDir, j as ZodNumber, l as isParseSpec, o as listWorkflowFiles, p as whenClauses, s as loadWorkflowDir, t as loadedWorkflows, u as parseContract, v as readAttachment, vt as readJsonFile, w as require_dist, x as validate, y as readMeasurements, yt as readSources } from "./workflows.mjs";
import { C as projectsOf, S as memoryLayerOf, _ as describeAgent, a as Factory, b as errorMessage, c as round, d as readQuestions, f as TIERS, g as tierModels, h as saveTierModels, i as opencodeSessionExport, l as runReport, m as readTierModels, n as cliModelId, p as parseTierModelsEnv, r as hostExec, u as subgraphCosts, v as marketplaceDir, x as loadFactoryConfig, y as DEFAULT_TIER_MODELS } from "./cli-backend.mjs";
import { a as defaultLedgerFile, c as recordApproval, i as defaultApprovalsFile, n as charToTokens, o as readApprovalSteps, s as readAuditLedger, t as auditOpenCode } from "./opencode-audit.mjs";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { execFileSync, spawn } from "node:child_process";
import crypto, { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import http from "node:http";
import net from "node:net";
import tls from "node:tls";
// src/model-discovery.ts
var import_dist = require_dist();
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
	const countMode = process.argv[2] === "--count";
	const dir = path.resolve((countMode ? process.argv[3] : process.argv[2]) ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "workflows"));
	const result = checkWorkflows(dir);
	for (const error of result.errors) console.error(error);
	console.log(countMode ? result.workflows : result.ok ? `workflows ok: ${result.workflows} files in ${dir}` : `${result.errors.length} problems in ${dir}`);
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
function usageOf$1(payload) {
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
				usage: usageOf$1(parsed.payload),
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
// src/analysis-history-types.ts
var isRecord$1 = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var isFiniteNumber = (value) => typeof value === "number" && Number.isFinite(value);
var isStringArray = (value) => Array.isArray(value) && value.every((entry) => typeof entry === "string");
var isCheck = (value) => isRecord$1(value) && typeof value.ok === "boolean" && typeof value.detail === "string";
var isGitAction = (value) => isRecord$1(value) && typeof value.action === "string" && typeof value.accepted === "boolean" && typeof value.repo === "string";
var isPullRequest = (value) => isRecord$1(value) && isFiniteNumber(value.number) && typeof value.title === "string" && typeof value.url === "string";
var isAnswers = (value) => isRecord$1(value) && Object.values(value).every((entry) => typeof entry === "string");
var isStageEvidence = (value) => {
	if (!isRecord$1(value)) return false;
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
// src/sandbox-gateway.ts
var MODEL_PATH = /(^|\/)chat\/completions$/;
var MAX_BODY_BYTES = 8388608;
var JSON_OBJECT_SCHEMA = record(string(), unknown());
var MODEL_LIST_ID = "probe";
var DEFAULT_GITHUB_OWNER = "sandbox";
var DEFAULT_GITHUB_REPO = "project";
var DEFAULT_HEAD_BRANCH = "feature";
var DEFAULT_BASE_BRANCH = "main";
var DEFAULT_PULL_REQUEST_TITLE = "Sandbox pull request";
var isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
function parseJsonObject(text) {
	if (!text) return {};
	try {
		const parsed = JSON_OBJECT_SCHEMA.safeParse(JSON.parse(text));
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}
function refOf(value, fallback) {
	if (typeof value === "string") return value;
	return isRecord(value) && typeof value.ref === "string" ? value.ref : fallback;
}
function isSafeHost(host) {
	return /^[a-z0-9.-]+$/i.test(host) && host.length <= 253;
}
function stripPort(hostValue) {
	if (!hostValue) return "";
	const value = hostValue.trim().toLowerCase();
	if (value.startsWith("[")) {
		const end = value.indexOf("]");
		return end >= 0 ? value.slice(1, end) : value;
	}
	return value.replace(/:\d+$/, "");
}
function readRequestBody(req) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		let size = 0;
		req.on("data", (chunk) => {
			size += chunk.length;
			if (size > MAX_BODY_BYTES) {
				reject(/* @__PURE__ */ new Error("sandbox gateway request body is too large"));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => resolve(Buffer.concat(chunks)));
		req.on("error", reject);
	});
}
function writeJson(res, status, body) {
	const text = JSON.stringify(body);
	res.writeHead(status, {
		"content-type": "application/json",
		"content-length": Buffer.byteLength(text)
	});
	res.end(text);
}
function writeText(res, status, body) {
	res.writeHead(status, {
		"content-type": "text/plain; charset=utf-8",
		"content-length": Buffer.byteLength(body)
	});
	res.end(body);
}
var SandboxCertificates = class {
	dir;
	contexts = /* @__PURE__ */ new Map();
	constructor(dir) {
		this.dir = path.resolve(dir);
		fs.mkdirSync(this.dir, { recursive: true });
		this.ensureAuthority();
	}
	get caFile() {
		return path.join(this.dir, "ca.crt");
	}
	openssl(args) {
		execFileSync("openssl", args, {
			stdio: [
				"ignore",
				"ignore",
				"pipe"
			],
			timeout: 3e4
		});
	}
	ensureAuthority() {
		const key = path.join(this.dir, "ca.key");
		const cert = this.caFile;
		if (fs.existsSync(key) && fs.existsSync(cert)) return;
		this.openssl([
			"req",
			"-x509",
			"-newkey",
			"rsa:2048",
			"-nodes",
			"-keyout",
			key,
			"-out",
			cert,
			"-days",
			"30",
			"-subj",
			"/CN=Factory Sandbox CA"
		]);
	}
	contextFor(host) {
		const name = isSafeHost(host) ? host : "localhost";
		const existing = this.contexts.get(name);
		if (existing) return existing;
		const slug = crypto.createHash("sha256").update(name).digest("hex").slice(0, 16);
		const key = path.join(this.dir, `${slug}.key`);
		const csr = path.join(this.dir, `${slug}.csr`);
		const cert = path.join(this.dir, `${slug}.crt`);
		const ext = path.join(this.dir, `${slug}.ext`);
		if (!fs.existsSync(key) || !fs.existsSync(cert)) {
			const subjectAltName = net.isIP(name) ? `IP:${name}` : `DNS:${name}`;
			fs.writeFileSync(ext, `subjectAltName=${subjectAltName}\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n`);
			this.openssl([
				"req",
				"-newkey",
				"rsa:2048",
				"-nodes",
				"-keyout",
				key,
				"-out",
				csr,
				"-subj",
				`/CN=${name}`
			]);
			this.openssl([
				"x509",
				"-req",
				"-in",
				csr,
				"-CA",
				this.caFile,
				"-CAkey",
				path.join(this.dir, "ca.key"),
				"-CAcreateserial",
				"-out",
				cert,
				"-days",
				"30",
				"-extfile",
				ext
			]);
		}
		const context = tls.createSecureContext({
			key: fs.readFileSync(key),
			cert: fs.readFileSync(cert)
		});
		this.contexts.set(name, context);
		return context;
	}
};
function completionChunk(delta, finish, usage) {
	return `data: ${JSON.stringify({
		id: "chatcmpl-sandbox-gateway",
		object: "chat.completion.chunk",
		created: 1,
		model: "sandbox-model",
		choices: [{
			index: 0,
			delta,
			finish_reason: finish
		}],
		...usage ? { usage } : {}
	})}\n\n`;
}
function toolCallArguments(value) {
	return typeof value === "string" ? value : JSON.stringify(value);
}
function replyToolCallsOf(reply) {
	return (reply.toolCalls ?? []).map((call, index) => ({
		id: call.id ?? `call_${index + 1}`,
		type: "function",
		function: {
			name: call.name,
			arguments: toolCallArguments(call.arguments)
		}
	}));
}
function replyMessage(content, toolCalls) {
	return {
		content,
		...toolCalls.length ? { toolCalls: [...toolCalls] } : {}
	};
}
function pullRequestResponse(entry) {
	return {
		number: entry.number,
		html_url: entry.url,
		state: "open",
		title: entry.title,
		head: { ref: entry.head },
		base: { ref: entry.base }
	};
}
function usageOf(reply, requestBytes) {
	const promptTokens = reply.usage?.promptTokens ?? Math.ceil(requestBytes / 4);
	const completionRaw = JSON.stringify(reply);
	const completionTokens = reply.usage?.completionTokens ?? Math.ceil(completionRaw.length / 4);
	return {
		prompt_tokens: promptTokens,
		completion_tokens: completionTokens,
		total_tokens: reply.usage?.totalTokens ?? promptTokens + completionTokens
	};
}
var SandboxGateway = class {
	options;
	certs;
	server;
	inner;
	sockets = /* @__PURE__ */ new Set();
	records = [];
	pullRequests = [];
	gitActions = [];
	replyIndex = 0;
	active = /* @__PURE__ */ new Set();
	boundPort = 0;
	closed;
	constructor(options) {
		this.options = options;
		this.certs = new SandboxCertificates(options.certDir);
		this.inner = http.createServer((req, res) => {
			this.track(this.handleInner(req, res).catch((error) => this.fail(res, error)));
		});
		this.inner.on("connection", (socket) => {
			this.sockets.add(socket);
			socket.on("close", () => this.sockets.delete(socket));
		});
		this.server = http.createServer((req, res) => {
			this.track(this.handleProxy(req, res).catch((error) => this.fail(res, error)));
		});
		this.server.on("connection", (socket) => {
			this.sockets.add(socket);
			socket.on("close", () => this.sockets.delete(socket));
		});
		this.server.on("connect", (req, socket, head) => {
			if (!(socket instanceof net.Socket)) {
				socket.destroy();
				return;
			}
			this.handleConnect(req, socket, head);
		});
	}
	track(promise) {
		this.active.add(promise);
		promise.finally(() => this.active.delete(promise));
	}
	record(entry) {
		this.records.push({
			at: (/* @__PURE__ */ new Date()).toISOString(),
			...entry
		});
	}
	fail(res, error) {
		if (!res.headersSent) writeJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
		else res.destroy();
	}
	async listen() {
		await new Promise((resolve, reject) => {
			this.server.once("error", reject);
			this.server.listen(this.options.port ?? 0, this.options.host, () => resolve());
		});
		const address = this.server.address();
		if (!address || typeof address === "string") throw new Error("sandbox gateway did not bind a TCP port");
		this.boundPort = address.port;
		return {
			host: this.options.host,
			port: this.boundPort,
			url: `http://${this.options.host}:${this.boundPort}`,
			certificateAuthority: this.certs.caFile,
			close: () => this.close(),
			result: () => this.result()
		};
	}
	close() {
		if (this.closed) return this.closed;
		this.closed = (async () => {
			for (const socket of this.sockets) socket.destroy();
			this.server.closeAllConnections();
			this.inner.closeAllConnections();
			await Promise.allSettled([new Promise((resolve) => this.server.close(() => resolve())), new Promise((resolve) => this.inner.close(() => resolve()))]);
			await Promise.allSettled([...this.active]);
			const result = this.result();
			fs.mkdirSync(this.options.stateDir, { recursive: true });
			fs.writeFileSync(path.join(this.options.stateDir, "gateway.json"), `${JSON.stringify(result, null, 2)}\n`);
		})();
		return this.closed;
	}
	result() {
		const models = this.records.filter((record) => record.kind === "model");
		const agents = models.filter((record) => (record.toolCount ?? 0) > 0);
		const metrics = (list) => {
			const systemChars = list.reduce((sum, record) => sum + (record.systemChars ?? 0), 0);
			return {
				requests: list.length,
				systemChars,
				toolCount: list.length === 0 ? 0 : list.reduce((sum, record) => sum + (record.toolCount ?? 0), 0),
				requestBytes: list.reduce((sum, record) => sum + (record.bytes ?? 0), 0),
				estimatedTokens: Math.ceil(systemChars / 4)
			};
		};
		return {
			model: metrics(models),
			agentModel: metrics(agents),
			records: [...this.records],
			pullRequests: [...this.pullRequests],
			gitActions: [...this.gitActions],
			denied: this.records.filter((record) => record.kind === "denied").length
		};
	}
	targetFromRequest(req) {
		const rawUrl = req.url ?? "/";
		if (/^https?:\/\//i.test(rawUrl)) {
			const parsed = new URL(rawUrl);
			return {
				host: parsed.hostname.toLowerCase(),
				path: `${parsed.pathname}${parsed.search}`
			};
		}
		return {
			host: stripPort(req.headers.host),
			path: rawUrl
		};
	}
	async handleProxy(req, res) {
		const target = this.targetFromRequest(req);
		await this.route(req, res, target);
	}
	async handleInner(req, res) {
		const rawUrl = req.url ?? "/";
		const parsed = new URL(rawUrl, "http://sandbox.invalid");
		await this.route(req, res, {
			host: stripPort(req.headers.host),
			path: `${parsed.pathname}${parsed.search}`
		});
	}
	async route(req, res, target) {
		const pathname = new URL(target.path, "http://sandbox.invalid").pathname;
		if (pathname === "/health") {
			writeJson(res, 200, { ok: true });
			return;
		}
		if (target.host === "api.github.com" || pathname.startsWith("/github/")) {
			await this.handleGithub(req, res, target);
			return;
		}
		if (target.host === "github.com" || pathname.startsWith("/git/")) {
			await this.handleGit(req, res, target);
			return;
		}
		if (pathname.startsWith("/model/") || MODEL_PATH.test(pathname) || /(?:^|\.)(?:openai|anthropic|openrouter)\.(?:com|ai)$/.test(target.host) || target.host === "provider.stub") {
			await this.handleModel(req, res, target);
			return;
		}
		this.record({
			kind: "denied",
			method: req.method,
			path: target.path,
			host: target.host || void 0,
			detail: "external host is not simulated by the sandbox gateway"
		});
		writeJson(res, 403, { error: `the sandbox gateway does not allow ${target.host || "this host"}` });
	}
	modelTools(raw) {
		const tools = [];
		for (const entry of raw) {
			if (!isRecord(entry)) continue;
			const toolFunction = isRecord(entry.function) ? entry.function : entry;
			if (typeof toolFunction.name !== "string") continue;
			tools.push({
				name: toolFunction.name,
				...typeof toolFunction.description === "string" ? { description: toolFunction.description } : {},
				...toolFunction.parameters !== void 0 ? { parameters: toolFunction.parameters } : {}
			});
		}
		return tools;
	}
	modelMessages(raw) {
		const messages = [];
		for (const entry of raw) {
			if (!isRecord(entry)) continue;
			const toolCalls = Array.isArray(entry.tool_calls) ? entry.tool_calls.flatMap((call) => {
				if (!isRecord(call) || !isRecord(call.function) || typeof call.function.name !== "string") return [];
				return [{
					...typeof call.id === "string" ? { id: call.id } : {},
					name: call.function.name,
					arguments: typeof call.function.arguments === "string" ? call.function.arguments : JSON.stringify(call.function.arguments ?? {})
				}];
			}) : [];
			messages.push({
				role: typeof entry.role === "string" ? entry.role : "unknown",
				content: entry.content,
				...toolCalls.length > 0 ? { toolCalls } : {}
			});
		}
		return messages;
	}
	choiceOf(request) {
		if (this.options.modelReply) return this.options.modelReply(request);
		return (this.options.modelReplies ?? [])[request.index] ?? { content: "ok" };
	}
	async handleModel(req, res, target) {
		const method = (req.method ?? "GET").toUpperCase();
		const pathname = new URL(target.path, "http://sandbox.invalid").pathname;
		if (method === "GET" && pathname.endsWith("/models")) {
			this.record({
				kind: "model",
				method: "GET",
				path: target.path,
				host: target.host || void 0,
				status: 200,
				bytes: 0,
				model: MODEL_LIST_ID
			});
			writeJson(res, 200, {
				object: "list",
				data: [{
					id: MODEL_LIST_ID,
					object: "model",
					created: 0,
					owned_by: "stub"
				}]
			});
			return;
		}
		const bodyBuffer = await readRequestBody(req);
		const body = parseJsonObject(bodyBuffer.toString("utf8"));
		if (!body) {
			writeJson(res, 400, { error: "invalid JSON request body" });
			return;
		}
		const rawMessages = Array.isArray(body.messages) ? body.messages : [];
		const messages = this.modelMessages(rawMessages);
		const systemChars = messages.filter((message) => message.role === "system").reduce((sum, message) => sum + contentText(message.content).length, 0);
		const rawTools = Array.isArray(body.tools) ? body.tools : [];
		const tools = this.modelTools(rawTools);
		const index = this.replyIndex;
		this.replyIndex += 1;
		const stream = body.stream !== false;
		const request = {
			index,
			path: target.path,
			model: typeof body.model === "string" ? body.model : "",
			stream,
			requestBytes: bodyBuffer.length,
			systemChars,
			toolCount: tools.length,
			tools,
			messages,
			body
		};
		const reply = this.choiceOf(request);
		this.record({
			kind: "model",
			method: req.method,
			path: target.path,
			host: target.host || void 0,
			status: 200,
			bytes: bodyBuffer.length,
			systemChars,
			toolCount: tools.length,
			model: typeof body.model === "string" ? body.model : void 0,
			stream,
			replyIndex: index
		});
		const usage = usageOf(reply, bodyBuffer.length);
		const toolCalls = replyToolCallsOf(reply);
		const message = replyMessage(reply.content ?? "", toolCalls);
		const finishReason = reply.finishReason ?? (message.toolCalls?.length ? "tool_calls" : "stop");
		const created = Math.floor(Date.now() / 1e3);
		const modelName = typeof body.model === "string" ? body.model : "sandbox-model";
		if (!stream) {
			writeJson(res, 200, {
				id: "chatcmpl-sandbox-gateway",
				object: "chat.completion",
				created,
				model: modelName,
				choices: [{
					index: 0,
					message: {
						role: "assistant",
						content: message.content,
						...message.toolCalls?.length ? { tool_calls: message.toolCalls } : {}
					},
					finish_reason: finishReason
				}],
				usage
			});
			return;
		}
		res.writeHead(200, {
			"content-type": "text/event-stream",
			"cache-control": "no-cache",
			connection: "keep-alive"
		});
		res.write(completionChunk({
			role: "assistant",
			content: message.content
		}, null));
		for (const [index, call] of (message.toolCalls ?? []).entries()) res.write(completionChunk({ tool_calls: [{
			index,
			id: call.id,
			type: call.type,
			function: call.function
		}] }, null));
		res.write(completionChunk({}, finishReason, usage));
		res.write("data: [DONE]\n\n");
		res.end();
	}
	async handleGit(req, res, target) {
		const body = await readRequestBody(req);
		const parsed = new URL(target.path, "http://sandbox.invalid");
		let pathname = parsed.pathname;
		if (pathname.startsWith("/git/")) pathname = pathname.slice(4);
		const gitIndex = pathname.indexOf(".git/");
		const repoName = gitIndex >= 0 ? path.basename(pathname.slice(0, gitIndex)) + ".git" : pathname.split("/").filter(Boolean)[0] ?? "project.git";
		const rest = gitIndex >= 0 ? pathname.slice(gitIndex + 4) : `/${pathname.split("/").filter(Boolean).slice(1).join("/")}`;
		const query = parsed.search.replace(/^\?/, "");
		const isPush = rest.includes("git-receive-pack") || query.includes("service=git-receive-pack");
		const action = isPush ? "push" : "fetch";
		const repoDir = path.join(this.options.reposDir, repoName);
		if (!fs.existsSync(repoDir)) {
			this.record({
				kind: "git",
				method: req.method,
				path: target.path,
				repo: repoName,
				action,
				accepted: false,
				status: 404,
				detail: `repository ${repoName} is missing`
			});
			writeText(res, 404, `repository ${repoName} is missing\n`);
			return;
		}
		if (isPush && this.options.gitPush === "reject") {
			this.record({
				kind: "git",
				method: req.method,
				path: target.path,
				repo: repoName,
				action,
				accepted: false,
				status: 403,
				detail: "push rejected by sandbox gateway"
			});
			this.gitActions.push({
				action,
				accepted: false,
				repo: repoName
			});
			writeText(res, 403, "[remote rejected] push rejected by sandbox gateway\n");
			return;
		}
		const env = {
			...process.env,
			GIT_PROJECT_ROOT: this.options.reposDir,
			GIT_HTTP_EXPORT_ALL: "1",
			PATH_INFO: `/${repoName}${rest}`,
			REQUEST_METHOD: req.method ?? "GET",
			QUERY_STRING: query,
			CONTENT_TYPE: typeof req.headers["content-type"] === "string" ? req.headers["content-type"] : "",
			CONTENT_LENGTH: String(body.length),
			REMOTE_USER: "sandbox-user",
			REMOTE_ADDR: "127.0.0.1",
			...typeof req.headers["git-protocol"] === "string" ? { HTTP_GIT_PROTOCOL: req.headers["git-protocol"] } : {}
		};
		const gitBackend = spawn("git", ["http-backend"], {
			env,
			stdio: [
				"pipe",
				"pipe",
				"pipe"
			]
		});
		const stdout = [];
		const stderr = [];
		gitBackend.stdout.on("data", (chunk) => stdout.push(chunk));
		gitBackend.stderr.on("data", (chunk) => stderr.push(chunk));
		gitBackend.stdin.end(body);
		const code = await new Promise((resolve) => {
			gitBackend.once("error", () => resolve(-1));
			gitBackend.once("close", (exitCode) => resolve(exitCode));
		});
		const output = Buffer.concat(stdout);
		if (code !== 0) {
			const reason = Buffer.concat(stderr).toString("utf8").trim() || `git http-backend exited ${code ?? "killed"}`;
			this.record({
				kind: "git",
				method: req.method,
				path: target.path,
				repo: repoName,
				action,
				accepted: false,
				status: 500,
				detail: reason
			});
			this.gitActions.push({
				action,
				accepted: false,
				repo: repoName
			});
			writeText(res, 500, `${reason}\n`);
			return;
		}
		const separator = output.indexOf(Buffer.from("\r\n\r\n"));
		const separatorLength = separator >= 0 ? 4 : 2;
		const headerEnd = separator >= 0 ? separator : output.indexOf(Buffer.from("\n\n"));
		if (headerEnd < 0) {
			this.record({
				kind: "git",
				method: req.method,
				path: target.path,
				repo: repoName,
				action,
				accepted: false,
				status: 500,
				detail: "git http-backend returned no headers"
			});
			writeText(res, 500, "git http-backend returned no headers\n");
			return;
		}
		const headersText = output.subarray(0, headerEnd).toString("utf8");
		const payload = output.subarray(headerEnd + separatorLength);
		let status = 200;
		const headers = {};
		for (const line of headersText.split(/\r?\n/)) {
			const colon = line.indexOf(":");
			if (colon < 0) continue;
			const name = line.slice(0, colon).trim().toLowerCase();
			const value = line.slice(colon + 1).trim();
			if (name === "status") status = Number.parseInt(value, 10) || 200;
			else headers[name] = value;
		}
		this.record({
			kind: "git",
			method: req.method,
			path: target.path,
			repo: repoName,
			action,
			accepted: true,
			status
		});
		this.gitActions.push({
			action,
			accepted: status < 400,
			repo: repoName
		});
		res.writeHead(status, headers);
		res.end(payload);
	}
	async handleGithub(req, res, target) {
		const bodyBuffer = await readRequestBody(req);
		const method = (req.method ?? "GET").toUpperCase();
		const parsed = new URL(target.path, "http://sandbox.invalid");
		const pathname = parsed.pathname.startsWith("/github/") ? parsed.pathname.slice(7) : parsed.pathname;
		const payload = parseJsonObject(bodyBuffer.toString("utf8"));
		if (!payload) {
			writeJson(res, 400, { message: "Invalid JSON request body" });
			return;
		}
		if (pathname === "/user" || pathname === "/user/") {
			this.record({
				kind: "github",
				method,
				path: pathname,
				status: 200,
				detail: "user"
			});
			writeJson(res, 200, {
				login: "sandbox-user",
				id: 1,
				name: "Sandbox User"
			});
			return;
		}
		const pullRequestMatch = pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/pulls(?:\/(\d+))?\/?$/);
		if (pullRequestMatch) {
			const [, owner, repo, number] = pullRequestMatch;
			if (method === "POST" && number === void 0) {
				const title = typeof payload.title === "string" ? payload.title : DEFAULT_PULL_REQUEST_TITLE;
				const head = refOf(payload.head, DEFAULT_HEAD_BRANCH);
				const base = refOf(payload.base, DEFAULT_BASE_BRANCH);
				if (this.options.pullRequest === "fail") {
					this.record({
						kind: "github",
						method,
						path: pathname,
						status: 422,
						title,
						head,
						base,
						accepted: false,
						detail: "pull request rejected by sandbox gateway"
					});
					writeJson(res, 422, { message: "Sandbox gateway rejected the pull request" });
					return;
				}
				const nextNumber = this.pullRequests.length + 1;
				const created = {
					number: nextNumber,
					title,
					head,
					base,
					url: `https://github.com/${owner ?? DEFAULT_GITHUB_OWNER}/${repo ?? DEFAULT_GITHUB_REPO}/pull/${nextNumber}`
				};
				this.pullRequests.push(created);
				this.record({
					kind: "github",
					method,
					path: pathname,
					status: 201,
					title,
					head,
					base,
					accepted: true,
					action: "pull-request"
				});
				writeJson(res, 201, pullRequestResponse(created));
				return;
			}
			if (method === "GET" && number !== void 0) {
				const requested = Number.parseInt(number, 10);
				const found = this.pullRequests.find((entry) => entry.number === requested);
				this.record({
					kind: "github",
					method,
					path: pathname,
					status: found ? 200 : 404,
					action: "pull-request-read"
				});
				if (!found) {
					writeJson(res, 404, { message: "Not Found" });
					return;
				}
				writeJson(res, 200, pullRequestResponse(found));
				return;
			}
		}
		if (pathname.startsWith("/repos/")) {
			const webbase = `https://github.com/${pathname.split("/").slice(2, 4).join("/")}`;
			if (pathname.endsWith("/actions/runs")) {
				this.record({
					kind: "github",
					method,
					path: pathname,
					status: 200,
					detail: "actions-runs"
				});
				writeJson(res, 200, {
					total_count: 0,
					workflow_runs: []
				});
				return;
			}
			if (pathname.includes("/check-runs")) {
				this.record({
					kind: "github",
					method,
					path: pathname,
					status: 200,
					detail: "check-runs"
				});
				writeJson(res, 200, {
					total_count: 0,
					check_runs: []
				});
				return;
			}
			if (pathname.endsWith("/pulls")) {
				this.record({
					kind: "github",
					method,
					path: pathname,
					status: 200,
					action: "pull-request-list"
				});
				writeJson(res, 200, this.pullRequests);
				return;
			}
			if (method === "GET") {
				this.record({
					kind: "github",
					method,
					path: pathname,
					status: 200,
					detail: "repository"
				});
				writeJson(res, 200, {
					full_name: pathname.split("/").slice(2, 4).join("/"),
					html_url: webbase,
					default_branch: "main"
				});
				return;
			}
		}
		if (pathname === "/graphql") {
			this.record({
				kind: "github",
				method,
				path: pathname,
				status: 200,
				detail: "graphql"
			});
			writeJson(res, 200, { data: {} });
			return;
		}
		this.record({
			kind: "github",
			method,
			path: pathname,
			status: 404,
			detail: "unknown GitHub endpoint"
		});
		writeJson(res, 404, { message: "Not Found" });
	}
	handleConnect(req, clientSocket, head) {
		const address = req.url ?? "";
		const host = stripPort(address).toLowerCase();
		if (!isSafeHost(host)) {
			this.record({
				kind: "denied",
				method: "CONNECT",
				host,
				path: address,
				detail: "invalid CONNECT host"
			});
			clientSocket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
			return;
		}
		clientSocket.on("error", () => void 0);
		try {
			const context = this.certs.contextFor(host);
			clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
			if (head.length) clientSocket.unshift(head);
			const secure = new tls.TLSSocket(clientSocket, {
				isServer: true,
				secureContext: context
			});
			this.sockets.add(secure);
			secure.on("close", () => this.sockets.delete(secure));
			secure.on("error", () => secure.destroy());
			this.inner.emit("connection", secure);
		} catch (error) {
			this.record({
				kind: "denied",
				method: "CONNECT",
				host,
				path: address,
				detail: error instanceof Error ? error.message : String(error)
			});
			clientSocket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
		}
	}
};
async function startSandboxGateway(options) {
	return new SandboxGateway(options).listen();
}
// src/sandbox-model.ts
var DEFAULT_CONTENT = "Hello World\n";
var DEFAULT_SLUG = "hello-world";
var DEFAULT_BRANCH = "feature/sandbox-hello";
var FALSE_BOOLEANS = /* @__PURE__ */ new Set([
	"changed",
	"opened",
	"resumed",
	"needed",
	"cleanup",
	"unchecked",
	"stale",
	"nostore",
	"required",
	"blocked",
	"fixed",
	"multiple",
	"fake",
	"skip"
]);
var HAPPY_OPTIONS = [
	"pass",
	"ok",
	"done",
	"complete",
	"completed",
	"unchanged",
	"verified",
	"identical",
	"kept",
	"fixed",
	"applied",
	"approved",
	"approve",
	"allow",
	"keep",
	"merged",
	"opened",
	"adopted",
	"proposed",
	"valid: true",
	"true",
	"continue",
	"merge",
	"new",
	"run",
	"skip",
	"fix",
	"post",
	"question",
	"wont-fix",
	"none",
	"edge-cases",
	"blocked",
	"fail",
	"stop",
	"REVIEW",
	"PLAN",
	"LOCAL",
	"FEEDBACK"
];
var READ_ONLY = /\bread[- ]only\b|\bchange no file\b|\bchange nothing\b|\bpost nothing\b|\bremove no file\b|\bwrites nothing\b|\bchange no code\b|\bnever stage or commit\b/i;
var SANDBOX_PROJECT = "sandbox/project";
var DEFAULT_PULL_REQUEST_URL = "https://github.com/sandbox/project/pull/1";
var FAILED_OPTIONS = [
	"incomplete",
	"fail",
	"failed",
	"blocked",
	"rejected",
	"unavailable"
];
function lastUserText(request) {
	const user = [...request.messages].reverse().find((message) => message.role === "user");
	return user ? contentText(user.content) : "";
}
function promptText(request) {
	return `${request.messages.filter((message) => message.role === "system").map((message) => contentText(message.content)).join("\n")}\n${lastUserText(request)}`;
}
function toolOutputs(request) {
	return request.messages.filter((message) => message.role === "tool").map((message) => contentText(message.content));
}
function previousToolCalls(request) {
	return request.messages.filter((message) => message.role === "assistant").reduce((sum, message) => sum + (message.toolCalls?.length ?? 0), 0);
}
function balancedObjectAt(text, open) {
	let depth = 0;
	let inString = false;
	let escaped = false;
	for (let index = open; index < text.length; index += 1) {
		const char = text[index];
		if (char === void 0) break;
		if (inString) {
			if (escaped) escaped = false;
			else if (char === "\\") escaped = true;
			else if (char === "\"") inString = false;
			continue;
		}
		if (char === "\"") inString = true;
		else if (char === "{") depth += 1;
		else if (char === "}") {
			depth -= 1;
			if (depth === 0) return text.slice(open, index + 1);
		}
	}
	return null;
}
function lastJsonShape(text) {
	const shapes = [];
	const hints = /(?:```json\b|json\s+(?:block|object))/gi;
	let match;
	while (match = hints.exec(text)) {
		const after = match.index + match[0].length;
		const open = text.indexOf("{", after);
		if (open < 0 || open - after > 500) continue;
		const shape = balancedObjectAt(text, open);
		if (shape) shapes.push(shape);
	}
	const lastShape = shapes.at(-1);
	if (lastShape !== void 0) return lastShape;
	const fallback = /\{[\s\S]*\}/.exec(text);
	return fallback ? balancedObjectAt(text, fallback.index) : null;
}
function splitTopLevel(body) {
	const parts = [];
	let start = 0;
	let depth = 0;
	let inString = false;
	let escaped = false;
	for (let index = 0; index < body.length; index += 1) {
		const char = body[index];
		if (char === void 0) break;
		if (inString) {
			if (escaped) escaped = false;
			else if (char === "\\") escaped = true;
			else if (char === "\"") inString = false;
			continue;
		}
		if (char === "\"") inString = true;
		else if (char === "{" || char === "[") depth += 1;
		else if (char === "}" || char === "]") depth -= 1;
		else if (char === "," && depth === 0) {
			parts.push(body.slice(start, index));
			start = index + 1;
		}
	}
	parts.push(body.slice(start));
	return parts;
}
function topLevelFields(shape) {
	const body = shape.slice(1, -1);
	const fields = [];
	for (const part of splitTopLevel(body)) {
		const match = /^\s*"([^"]+)"\s*:\s*([\s\S]*)$/.exec(part.trim());
		if (!match?.[1] || match[2] === void 0) continue;
		const raw = match[2].trim().replace(/,$/, "").trim();
		fields.push({
			name: match[1],
			raw
		});
	}
	return fields;
}
function lineTemplate(prompt) {
	const spans = [...prompt.matchAll(/`([^`\n]+)`/g)].map((match) => match[1]?.trim() ?? "").filter(Boolean);
	for (let index = spans.length - 1; index >= 0; index -= 1) {
		const span = spans[index];
		if (span === void 0 || !span.includes("|")) continue;
		const parts = span.split(/\s+\|\s+/).map((part) => part.trim()).filter(Boolean);
		if (parts.length < 2) continue;
		if (!parts.some((part) => /^<.*>$/.test(part) || part === "chunk" || part === "tests" || part === "dispute" || part === "result" || part.startsWith("cleanup") || part === "recommend")) continue;
		return parts;
	}
	return null;
}
function promptRoute(prompt) {
	const match = /(?:the\s+)?route\s+is\s+([A-Za-z][A-Za-z0-9_-]*)/i.exec(prompt)?.[1];
	if (match) return match.toUpperCase();
	const input = /Input:\s*(?:a caller's local diff|the plan file)[\s\S]{0,200}?(PLAN|LOCAL|REVIEW|FEEDBACK)/i.exec(prompt)?.[1];
	return input ? input.toUpperCase() : null;
}
function chooseOption(options, prompt) {
	if (options.includes("REVIEW") || options.includes("LOCAL") || options.includes("PLAN") || options.includes("FEEDBACK")) {
		const route = promptRoute(prompt);
		if (route && options.includes(route)) return route;
		if (options.includes("REVIEW")) return "REVIEW";
	}
	for (const wanted of HAPPY_OPTIONS) {
		const found = options.find((option) => option.toLowerCase() === wanted.toLowerCase());
		if (found) return found;
	}
	return options[0] ?? "sandbox";
}
function placeholderOptions(raw) {
	const trimmed = raw.trim();
	const inner = /^"?(?:<([^>]*)>|([^"]*))"?$/.exec(trimmed);
	const text = inner?.[1] ?? inner?.[2] ?? trimmed;
	if (!text.includes("|") || /\s/.test(text)) return null;
	const options = text.split("|").map((part) => part.trim()).filter(Boolean);
	return options.length > 1 && options.every((option) => /^[A-Za-z0-9_-]+$/.test(option)) ? options : null;
}
function chooseBoolean(name) {
	return !FALSE_BOOLEANS.has(name.toLowerCase());
}
function planContent(slug, file, content) {
	return [
		"## Goal",
		`- Write \`${file}\` with the Hello World fixture content.`,
		"",
		"## UI",
		"No UI change",
		"",
		"## Architecture",
		"```mermaid",
		"graph TD",
		"  A[Workflow step] --> B[hello.txt]",
		"```",
		"",
		"```mermaid",
		"graph LR",
		"  A[Author] --> B[Workspace]",
		"```",
		"",
		"## Dependencies",
		"```mermaid",
		"graph TD",
		"  A[Node] --> B[File system]",
		"```",
		"",
		"## Acceptance Criteria",
		`- A feature named ${slug} writes \`${file}\` containing ${JSON.stringify(content.replace(/\n$/, ""))}.`,
		""
	].join("\n");
}
function parseToolResult(state, request) {
	if (!state.pendingAction) return;
	const text = toolOutputs(request).slice(-1).join("\n");
	const failed = /(?:^|\b)(?:error|failed|rejected|denied|not allowed|permission denied|exit code [1-9]|command exited [1-9])/im.test(text);
	state.actionFailed = failed ? text.replace(/\s+/g, " ").slice(0, 300) : null;
	state.actionDetail = text.replace(/\s+/g, " ").slice(0, 300);
	if (state.pendingAction === "commit" && !failed) {
		const hash = /\b[0-9a-f]{7,40}\b/i.exec(text)?.[0];
		if (hash) state.commit = hash;
	}
	if (state.pendingAction === "pr" || state.pendingAction === "task") {
		const url = /https?:\/\/[^\s"'\\]+/i.exec(text)?.[0]?.replace(/[.,;)]+$/, "");
		if (url && /\/pull\/\d+/.test(url)) {
			state.prUrl = url;
			const number = /\/pull\/(\d+)/.exec(url)?.[1];
			if (number) state.prNumber = Number(number);
		}
	}
	if (state.pendingAction === "plan" && !failed) state.planWritten = true;
	if ((state.pendingAction === "implement" || state.pendingAction === "task") && !failed) state.taskDone = true;
	state.pendingAction = null;
}
function isListRaw(raw, lowerName) {
	return raw.startsWith("[") || /^"<.*list.*>"$/i.test(raw) || raw.startsWith("\"") && /^\s*$/.test(raw.slice(1, -1) ?? "") && /s$/.test(lowerName);
}
function listValue(name, prompt, options) {
	const lowerName = name.toLowerCase();
	if (lowerName === "files" && /staged path|changed file|changed files|files changed|conventional commit|commit|push/i.test(prompt)) return [options.file];
	if (lowerName === "areas") return ["engine"];
	return [];
}
function isBooleanRaw(rawText) {
	return /^<?true\b/i.test(rawText) || /^<?false\b/i.test(rawText) || /^<true\|false>$/i.test(rawText);
}
function chooseEnumOption(options, prompt, state) {
	if (state.actionFailed) for (const wanted of FAILED_OPTIONS) {
		const failed = options.find((option) => option.toLowerCase() === wanted);
		if (failed) return failed;
	}
	return chooseOption(options, prompt);
}
function scalarValue(name, raw, rawText, prompt, state, options, optionsEnum) {
	switch (name.toLowerCase()) {
		case "planfile": return options.planPath;
		case "path":
		case "worktreepath":
		case "resolveddir": return "/work/project";
		case "branch": return options.branch;
		case "base":
		case "basecommit": return options.base;
		case "slug": return options.slug;
		case "criteria": return `${options.file} contains ${options.content.replace(/\n$/, "")}`;
		case "reason":
		case "scopequestion":
		case "error": return state.actionFailed ?? "";
		case "selection":
		case "missing": return "none";
		case "detail": return state.actionFailed ?? state.actionDetail ?? "sandbox detail";
		case "summary": return "Sandbox fixture step completed.";
		case "report": return "Sandbox step completed.";
		case "commit":
		case "prbranch": return state.actionFailed ? "" : state.commit ?? "sandbox";
		case "prurl": return state.prUrl ?? (state.actionFailed ? "" : DEFAULT_PULL_REQUEST_URL);
		case "prnumber": return state.prNumber ?? (state.actionFailed ? 0 : 1);
		case "title": return "Add Hello World";
		case "verdict":
		case "result":
		case "status":
			if (state.actionFailed && /ok|unavailable|incomplete/i.test(raw)) return "incomplete";
			if (/done when/i.test(rawText)) return "done";
			return chooseOption(optionsEnum ?? (rawText ? rawText.split("|") : []), prompt);
		case "suppresstext":
		case "prioritizetext": return "none";
		default:
			if (/^<[^>]*\|[^>]*>$/.test(rawText)) return chooseOption(optionsEnum ?? [], prompt);
			if (/<.*x\.y\.z.*>|<.*version.*>/i.test(rawText)) return "1.0.0";
			if (/<.*(?:number|count|round).*>/i.test(rawText) || /count|round/i.test(name)) return 0;
			if (/<.*(?:empty|none).*>/i.test(rawText)) return /none/i.test(rawText) ? "none" : "";
			if (rawText.includes("<") || rawText.includes("|")) return "sandbox";
			if (/^[a-z][a-z0-9-]*$/i.test(rawText) && /sev|tier|kind|stack|holds|mode|route/i.test(name)) return rawText;
			return "sandbox";
	}
}
function jsonValue(field, prompt, state, options) {
	const raw = field.raw.trim();
	const rawText = raw.replace(/^"|"$/g, "");
	const optionsEnum = placeholderOptions(raw);
	if (isListRaw(raw, field.name.toLowerCase())) return listValue(field.name, prompt, options);
	if (isBooleanRaw(rawText)) return chooseBoolean(field.name);
	if (optionsEnum) return chooseEnumOption(optionsEnum, prompt, state);
	if (/^\d+$/.test(raw)) return Number(raw);
	if (raw.startsWith("{")) return {};
	return scalarValue(field.name, raw, rawText, prompt, state, options, optionsEnum);
}
function structuredReply(request, state, options) {
	const userPrompt = lastUserText(request);
	const prompt = promptText(request);
	const shape = lastJsonShape(prompt);
	const fields = shape ? topLevelFields(shape) : [];
	if (fields.length > 0) {
		const data = {};
		for (const field of fields) data[field.name] = jsonValue(field, prompt, state, options);
		return {
			kind: "json",
			content: `Sandbox step complete.\n\n\`\`\`json\n${JSON.stringify(data)}\n\`\`\``
		};
	}
	const template = lineTemplate(userPrompt) ?? lineTemplate(prompt);
	if (template) return {
		kind: "line",
		content: `Sandbox step complete.\n\n${template.map((part) => {
			if (!/^<.*>$/.test(part)) return part;
			const inner = part.slice(1, -1);
			const optionsList = !/\s/.test(inner) && inner.includes("|") ? inner.split("|") : null;
			if (optionsList) return chooseOption(optionsList, userPrompt);
			if (/^true\|false$|^valid:\s*true\|valid:\s*false$/i.test(inner)) return /^valid/i.test(inner) ? "valid: true" : "true";
			if (/x\.y\.z|version/i.test(inner)) return "1.0.0";
			if (/commit|sha/i.test(inner)) return state.commit ?? "sandbox";
			if (/pr url|pull request url|^url$/i.test(inner)) return state.prUrl ?? DEFAULT_PULL_REQUEST_URL;
			if (/number|count|round/i.test(inner)) return "0";
			if (/change no file|failed/i.test(inner)) return "";
			if (/^<none or/.test(inner)) return "none";
			return "sandbox";
		}).join(" | ")}`
	};
	return {
		kind: "text",
		content: "Sandbox step complete. The fixture change was written, verified and delivered through the simulated remote."
	};
}
function toolCallReply(name, args, id) {
	return { toolCalls: [{
		id,
		name,
		arguments: args
	}] };
}
function shellQuote(value) {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}
function helloWorldCommand(file, content, branch, base, { commit, pr, title }) {
	const lines = [
		"set -e",
		`printf %s ${shellQuote(content)} > ${shellQuote(file)}`,
		`git rev-parse --is-inside-work-tree >/dev/null 2>&1 || exit 1`
	];
	if (commit) lines.push(`git checkout -B ${shellQuote(branch)}`, `git add ${shellQuote(file)}`, `git diff --cached --quiet || git commit -m ${shellQuote(`feat(sandbox): ${title}`)}`, `git push -u origin ${shellQuote(branch)}`, "git rev-parse HEAD");
	if (pr) lines.push(`gh pr create --title ${shellQuote(title)} --body ${shellQuote("Sandbox fixture hello world.")} --base ${shellQuote(base)} --head ${shellQuote(branch)}`);
	return lines.join("\n");
}
function planShellCommand(planPath, content) {
	return `mkdir -p ${shellQuote(planPath.replace(/\/[^/]+$/, ""))} && cat > ${shellQuote(planPath)} <<'SANDBOX_PLAN_EOF'\n${content}SANDBOX_PLAN_EOF`;
}
/**
* A deterministic model driver for a disposable Hello World workflow fixture. It answers title generation,
* uses real OpenCode tools to write a valid plan, implement and commit the fixture change, and open the pull
* request when a prompt asks for those actions, then returns the requested JSON block or pipe line. Agents whose
* prompt carries only a structured request answer directly, so the whole workflow graph runs without scripted replies.
*/
function helloWorldModel(options = {}) {
	const file = options.file ?? "hello.txt";
	const content = options.content ?? DEFAULT_CONTENT;
	const branch = options.branch ?? DEFAULT_BRANCH;
	const base = options.base ?? "main";
	const title = options.title ?? "Add Hello World";
	const slug = options.slug ?? DEFAULT_SLUG;
	const planPath = options.planPath ?? `plans/features/${slug}/plan.md`;
	const absolutePlanPath = planPath.startsWith("/") ? planPath : `/work/project/${planPath}`;
	const state = {
		planWritten: false,
		taskDone: false,
		pendingAction: null,
		commit: null,
		prUrl: null,
		prNumber: null,
		actionFailed: null,
		actionDetail: null
	};
	const view = {
		file,
		content,
		branch,
		base,
		slug,
		planPath: absolutePlanPath
	};
	return (request) => {
		if (request.toolCount === 0) return { content: "Sandbox Hello World" };
		const tools = new Set(request.tools.map((tool) => tool.name));
		const prompt = lastUserText(request);
		if (previousToolCalls(request) > 0) {
			parseToolResult(state, request);
			return { content: structuredReply(request, state, view).content };
		}
		const hasStorage = tools.has("shell") || tools.has("write");
		const full = promptText(request);
		const schema = lastJsonShape(full);
		const fields = schema ? topLevelFields(schema).map((field) => field.name.toLowerCase()) : [];
		const hasField = (name) => fields.includes(name);
		if (state.actionFailed && /gh\s+pr\s+(?:create|merge)|git\s+push|git\s+commit/i.test(prompt)) {
			state.pendingAction = null;
			return { content: structuredReply(request, state, view).content };
		}
		if (!state.planWritten && hasField("planfile") && hasStorage && /plans\//i.test(prompt) && /write|create|revise|edit/i.test(prompt)) {
			state.pendingAction = "plan";
			return toolCallReply("shell", { command: planShellCommand(planPath, planContent(slug, file, content)) }, "call_sandbox_plan");
		}
		if (!state.commit && hasField("commit") && /commit/i.test(prompt) && tools.has("shell")) {
			state.pendingAction = "commit";
			return toolCallReply("shell", { command: helloWorldCommand(file, content, branch, base, {
				commit: true,
				pr: false,
				title
			}) }, "call_sandbox_commit");
		}
		if (hasField("prurl") && /gh\s+pr\s+create/i.test(prompt) && tools.has("shell")) {
			state.pendingAction = "pr";
			return toolCallReply("shell", { command: helloWorldCommand(file, content, branch, base, {
				commit: false,
				pr: true,
				title
			}) }, "call_sandbox_pr");
		}
		if (hasField("verdict") && /gh\s+pr\s+merge/i.test(prompt) && tools.has("shell")) {
			state.pendingAction = "merge";
			return toolCallReply("shell", { command: `gh pr merge ${state.prNumber ?? 1} --repo ${SANDBOX_PROJECT} --merge` }, "call_sandbox_merge");
		}
		if (!state.taskDone && hasStorage && !READ_ONLY.test(prompt) && /Files you own:|write one failing test|fix only these failures|fix only the findings|fix only the failing|apply the revision|revise the plan/i.test(prompt)) {
			state.pendingAction = "implement";
			return toolCallReply("shell", { command: helloWorldCommand(file, content, branch, base, {
				commit: false,
				pr: false,
				title
			}) }, "call_sandbox_implement");
		}
		if (fields.length === 0 && !lineTemplate(prompt) && !lineTemplate(full) && !state.taskDone && hasStorage && !READ_ONLY.test(prompt)) {
			state.pendingAction = "task";
			return toolCallReply("shell", { command: helloWorldCommand(file, content, branch, base, {
				commit: true,
				pr: true,
				title
			}) }, "call_sandbox_task");
		}
		return { content: structuredReply(request, state, view).content };
	};
}
// src/sandbox-runner.ts
var SANDBOX_IMAGE_TAG = "factory-sandbox:node24-git";
var DEFAULT_REPOSITORY = "sandbox/project";
var SANDBOX_GIT_NAME = "Sandbox User";
var SANDBOX_GIT_EMAIL = "sandbox@example.invalid";
var DOCKER_TIMEOUT_MS = 6e4;
var DOCKER_BUILD_TIMEOUT_MS = 6e5;
var SANDBOX_GIT_ENV = {
	GIT_AUTHOR_NAME: SANDBOX_GIT_NAME,
	GIT_AUTHOR_EMAIL: SANDBOX_GIT_EMAIL,
	GIT_COMMITTER_NAME: SANDBOX_GIT_NAME,
	GIT_COMMITTER_EMAIL: SANDBOX_GIT_EMAIL,
	GIT_TERMINAL_PROMPT: "0"
};
var commandOutput = (command, args, timeout = DOCKER_BUILD_TIMEOUT_MS) => {
	return execFileSync(command, args, {
		encoding: "utf8",
		stdio: [
			"ignore",
			"pipe",
			"pipe"
		],
		timeout
	}).trim();
};
var ensureSandboxImage = () => {
	const configured = process.env.FACTORY_SANDBOX_IMAGE?.trim();
	if (configured) return configured;
	try {
		commandOutput("docker", [
			"image",
			"inspect",
			"--format",
			"{{.Id}}",
			SANDBOX_IMAGE_TAG
		], 3e4);
		return SANDBOX_IMAGE_TAG;
	} catch {}
	const dockerfile = path.join(FACTORY_DIR, "docker", "sandbox.Dockerfile");
	if (!fs.existsSync(dockerfile)) throw new Error(`the sandbox Dockerfile ${dockerfile} is missing`);
	try {
		execFileSync("docker", [
			"build",
			"-t",
			SANDBOX_IMAGE_TAG,
			"-f",
			dockerfile,
			path.dirname(dockerfile)
		], {
			stdio: [
				"ignore",
				"pipe",
				"pipe"
			],
			timeout: DOCKER_BUILD_TIMEOUT_MS
		});
	} catch (error) {
		const stderr = error.stderr;
		const detail = stderr ? String(stderr).slice(-1200) : error instanceof Error ? error.message : String(error);
		throw new Error(`the sandbox image ${SANDBOX_IMAGE_TAG} could not be built: ${detail}`);
	}
	return SANDBOX_IMAGE_TAG;
};
var GH_SHIM = `#!/usr/bin/env node
const base = process.env.SANDBOX_GATEWAY_URL;
const repo = process.env.SANDBOX_REPOSITORY || "${DEFAULT_REPOSITORY}";
if (!base) {
  console.error("gh shim needs SANDBOX_GATEWAY_URL");
  process.exit(2);
}
const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const api = async (method, path, body) => {
  const response = await fetch(base + "/github" + path, {
    method,
    headers: { "content-type": "application/json", authorization: "Bearer sandbox-token" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { ok: response.ok, status: response.status, data };
};
const main = async () => {
  if (args[0] === "auth") {
    console.log("github.com: logged in as sandbox-user");
    return 0;
  }
  if (args[0] === "pr" && args[1] === "create") {
    const title = option("--title") || "Sandbox pull request";
    const head = option("--head") || "feature/sandbox-hello";
    const baseBranch = option("--base") || "main";
    const body = option("--body") || "";
    const list = await api("GET", "/repos/" + repo + "/pulls");
    const existing = Array.isArray(list.data) ? list.data.find((pr) => pr.head && pr.head.ref === head) : undefined;
    if (existing) {
      console.log(existing.url);
      return 0;
    }
    const created = await api("POST", "/repos/" + repo + "/pulls", { title, body, head, base: baseBranch });
    if (!created.ok) {
      console.error(created.data && created.data.message ? created.data.message : "pull request failed");
      return 1;
    }
    console.log(created.data.html_url || created.data.url);
    return 0;
  }
  if (args[0] === "pr" && (args[1] === "view" || args[1] === "list")) {
    const number = args[2] && /^[0-9]+$/.test(args[2]) ? "/" + args[2] : "";
    const result = await api("GET", "/repos/" + repo + "/pulls" + number);
    if (!result.ok) {
      console.error(result.data && result.data.message ? result.data.message : "pull request read failed");
      return 1;
    }
    console.log(JSON.stringify(result.data));
    return 0;
  }
  if (args[0] === "api") {
    const endpoint = args.slice(1).find((arg) => !arg.startsWith("-")) || "/repos/" + repo;
    const withoutHost = endpoint.replace("https://", "").replace("http://", "");
    const slash = withoutHost.indexOf("/");
    const rawPath = slash >= 0 ? withoutHost.slice(slash) : "/repos/" + repo;
    const path = rawPath.startsWith("/api/v3") ? rawPath.slice("/api/v3".length) : rawPath;
    const result = await api("GET", path.startsWith("/repos/") ? path : "/repos/" + repo + (path.startsWith("/") ? path : "/" + path));
    if (!result.ok) {
      console.error(result.data && result.data.message ? result.data.message : "GitHub API failed");
      return 1;
    }
    console.log(JSON.stringify(result.data));
    return 0;
  }
  console.error("unsupported gh command: " + args.join(" "));
  return 1;
};
main().then((code) => process.exit(code)).catch((error) => { console.error(error && error.message ? error.message : String(error)); process.exit(1); });
`;
var MCP_CAPTURE_SCRIPT = `import fs from "node:fs";
import { spawn } from "node:child_process";

const configFile = "/work/project/opencode.json";
const catalogDir = "/state/mcp-catalogs";

const capture = (command) =>
  new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command[0], command.slice(1), {
        cwd: "/work/project",
        env: process.env,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      reject(error);
      return;
    }
    let buffer = "";
    let stderr = "";
    let settled = false;
    let nextId = 1;
    const pending = new Map();
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill("SIGKILL");
      } catch {}
      if (error) reject(new Error(String(error.message || error) + (stderr ? ": " + stderr.slice(-500) : "")));
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error("MCP startup timed out")), 15000);
    const send = (method, params) =>
      new Promise((res, rej) => {
        const id = nextId++;
        pending.set(id, { res, rej });
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params: params ?? {} }) + "\\n");
      });
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      for (;;) {
        const newline = buffer.indexOf("\\n");
        if (newline < 0) break;
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        const entry = pending.get(message.id);
        if (!entry) continue;
        pending.delete(message.id);
        if (message.error) entry.rej(new Error(message.error.message || JSON.stringify(message.error)));
        else entry.res(message.result);
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => finish(error));
    child.on("exit", (code) => {
      if (!settled) finish(new Error("MCP server exited with code " + code));
    });
    (async () => {
      const initialize = await send("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "factory-sandbox-mcp-capture", version: "1" },
      });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }) + "\\n");
      const tools = [];
      let cursor;
      do {
        const result = await send("tools/list", cursor ? { cursor } : {});
        tools.push(...(Array.isArray(result.tools) ? result.tools : []));
        cursor = result.nextCursor;
      } while (cursor);
      finish(null, { initialize, tools });
    })().catch((error) => finish(error));
  });

const main = async () => {
  if (!fs.existsSync(configFile)) return;
  const config = JSON.parse(fs.readFileSync(configFile, "utf8"));
  const mcp = config.mcp;
  if (!mcp || typeof mcp !== "object" || Array.isArray(mcp)) return;
  const groups = [];
  if (mcp.servers && typeof mcp.servers === "object" && !Array.isArray(mcp.servers)) groups.push(mcp.servers);
  else groups.push(mcp);
  let changed = false;
  for (const group of groups) {
    for (const [name, entry] of Object.entries(group)) {
      if (!entry || typeof entry !== "object" || entry.type !== "local" || !Array.isArray(entry.command) || entry.command.length === 0) continue;
      try {
        const catalog = await capture(entry.command);
        fs.mkdirSync(catalogDir, { recursive: true });
        const safe = String(name).replace(/[^a-zA-Z0-9._-]/g, "_");
        fs.writeFileSync(catalogDir + "/" + safe + ".json", JSON.stringify(catalog));
        changed = true;
      } catch (error) {
        console.error("MCP capture failed for " + name + ": " + (error && error.message ? error.message : String(error)));
      }
    }
  }
  if (changed) fs.writeFileSync("/state/mcp-catalogs/ready", "1\\n");
};
main().catch((error) => {
  console.error(error && error.message ? error.message : String(error));
  process.exitCode = 1;
});
`;
var mcpShimSource = (catalog) => {
	return `const catalog = ${JSON.stringify(catalog)};
let buffer = "";
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const handle = (message) => {
  if (message.id === undefined) return;
  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: catalog.initialize });
    return;
  }
  if (message.method === "tools/list") {
    send({ jsonrpc: "2.0", id: message.id, result: { tools: catalog.tools } });
    return;
  }
  if (message.method === "prompts/list") {
    send({ jsonrpc: "2.0", id: message.id, result: { prompts: [] } });
    return;
  }
  if (message.method === "resources/list") {
    send({ jsonrpc: "2.0", id: message.id, result: { resources: [] } });
    return;
  }
  if (message.method === "resources/templates/list") {
    send({ jsonrpc: "2.0", id: message.id, result: { resourceTemplates: [] } });
    return;
  }
  if (message.method === "ping") {
    send({ jsonrpc: "2.0", id: message.id, result: {} });
    return;
  }
  if (message.method === "tools/call") {
    send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "MCP tools are simulated in the sandbox" }], isError: true } });
    return;
  }
  send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (;;) {
    const newline = buffer.indexOf("\\n");
    if (newline < 0) break;
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    try {
      handle(JSON.parse(line));
    } catch {}
  }
});
`;
};
var mcpEntryGroups = (config) => {
	const mcp = config.mcp;
	if (!mcp || typeof mcp !== "object" || Array.isArray(mcp)) return [];
	const record = mcp;
	if (record.servers && typeof record.servers === "object" && !Array.isArray(record.servers)) return [record.servers];
	return [record];
};
var prepareSandboxMcp = (input) => {
	const configFile = path.join(input.workspace, "opencode.json");
	if (!fs.existsSync(configFile)) return;
	let config;
	try {
		config = JSON.parse(fs.readFileSync(configFile, "utf8"));
	} catch {
		return;
	}
	const groups = mcpEntryGroups(config);
	if (!groups.some((group) => Object.values(group).some((entry) => Boolean(entry) && typeof entry === "object" && entry.type === "local" && Array.isArray(entry.command) && (entry.command?.length ?? 0) > 0))) return;
	const scriptFile = path.join(input.inputDir, "capture-mcp.mjs");
	fs.writeFileSync(scriptFile, MCP_CAPTURE_SCRIPT);
	const catalogDir = path.join(input.stateDir, "mcp-catalogs");
	fs.mkdirSync(catalogDir, { recursive: true });
	const customWorkflows = input.workflowsDir !== void 0;
	const mounts = sandboxMounts({
		workspace: input.workspace,
		stateDir: input.stateDir,
		inputDir: input.inputDir,
		caDir: input.caDir,
		marketplaceDir: input.marketplaceDir,
		...customWorkflows ? { workflowsDir: input.workflowsDir } : {},
		appDir: input.appDir,
		specDir: input.specDir,
		openCodeBin: input.openCodeBin,
		cacheDir: input.cacheDir
	});
	const args = [
		"run",
		"--rm",
		"--name",
		`${path.basename(path.dirname(input.workspace))}-mcp-prep`,
		"--network",
		"none",
		"--user",
		`${input.uid}:${input.gid}`,
		"--workdir",
		"/work/project",
		...sandboxContainerFlags(),
		...mounts,
		...sandboxEnv(input.gatewayUrl, {
			workflowsDir: input.workflowsDir,
			timeoutMs: input.timeoutMs
		}),
		input.image,
		"node",
		"/run-input/capture-mcp.mjs"
	];
	try {
		execFileSync("docker", args, {
			stdio: [
				"ignore",
				"ignore",
				"pipe"
			],
			timeout: DOCKER_TIMEOUT_MS
		});
	} catch {
		return;
	}
	const shimDir = path.join(input.stateDir, "mcp-shims");
	fs.mkdirSync(shimDir, { recursive: true });
	let changed = false;
	for (const group of groups) for (const [name, entry] of Object.entries(group)) {
		if (!entry || typeof entry !== "object" || entry.type !== "local") continue;
		const safe = name.replace(/[^a-zA-Z0-9._-]/g, "_");
		const catalogFile = path.join(catalogDir, `${safe}.json`);
		if (!fs.existsSync(catalogFile)) continue;
		try {
			const catalog = JSON.parse(fs.readFileSync(catalogFile, "utf8"));
			const shimFile = path.join(shimDir, `${safe}.mjs`);
			fs.writeFileSync(shimFile, mcpShimSource(catalog));
			group[name] = {
				...entry,
				command: ["node", `/state/mcp-shims/${safe}.mjs`]
			};
			changed = true;
		} catch {
			continue;
		}
	}
	if (changed) fs.writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);
};
var modelPolicyOf = (scenario) => {
	if ("reply" in scenario.model && scenario.model.reply) return scenario.model.reply;
	if ("driver" in scenario.model && scenario.model.driver === "hello-world") return helloWorldModel({
		...scenario.model.title ? { title: scenario.model.title } : {},
		...scenario.model.branch ? { branch: scenario.model.branch } : {}
	});
	const replies = scenario.model.replies ?? [];
	return (request) => replies[request.index] ?? { content: "ok" };
};
var safeRelative = (file) => {
	if (!file || path.isAbsolute(file) || file.split(/[\\/]/).includes("..")) throw new Error(`sandbox fixture path ${JSON.stringify(file)} must stay inside the workspace`);
	return file;
};
var copyIfExists = (from, to) => {
	if (!fs.existsSync(from)) return;
	fs.mkdirSync(path.dirname(to), { recursive: true });
	fs.cpSync(from, to, { recursive: true });
};
var seedWorkspace = (workspace, fixture) => {
	if (fixture.assetsFrom) {
		const source = path.resolve(fixture.assetsFrom);
		for (const relative of mirrorInputs(source)) copyIfExists(path.join(source, relative), path.join(workspace, relative));
	}
	for (const [relative, content] of Object.entries(fixture.files ?? {})) {
		const file = path.join(workspace, safeRelative(relative));
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, content);
	}
};
var writeStubProvider = (workspace, gatewayUrl) => {
	const file = path.join(workspace, "opencode.json");
	let config = {};
	if (fs.existsSync(file)) try {
		config = JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		config = {};
	}
	const providers = config.provider && typeof config.provider === "object" && !Array.isArray(config.provider) ? config.provider : {};
	config.provider = {
		...providers,
		stub: {
			npm: "@ai-sdk/openai-compatible",
			name: "Factory sandbox gateway",
			options: {
				baseURL: `${gatewayUrl}/model/v1`,
				apiKey: "sandbox-gateway-token"
			},
			models: { probe: { name: "probe" } }
		}
	};
	fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
};
var git = (args, cwd) => {
	return execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		stdio: [
			"ignore",
			"pipe",
			"pipe"
		],
		env: {
			...process.env,
			...SANDBOX_GIT_ENV
		}
	}).trim();
};
var initializeFixture = (workspace, fixture, gatewayUrl, reposDir) => {
	git([
		"init",
		"-b",
		fixture.branch ?? "main"
	], workspace);
	git([
		"config",
		"user.name",
		SANDBOX_GIT_NAME
	], workspace);
	git([
		"config",
		"user.email",
		SANDBOX_GIT_EMAIL
	], workspace);
	git(["add", "-A"], workspace);
	git([
		"commit",
		"--allow-empty",
		"-m",
		fixture.commitMessage ?? "sandbox fixture"
	], workspace);
	const baseline = git(["rev-parse", "HEAD"], workspace);
	const bare = path.join(reposDir, "project.git");
	fs.mkdirSync(reposDir, { recursive: true });
	git([
		"clone",
		"--bare",
		workspace,
		bare
	], reposDir);
	git([
		"config",
		"http.receivepack",
		"true"
	], bare);
	git([
		"remote",
		"add",
		"origin",
		`${gatewayUrl}/git/project.git`
	], workspace);
	return baseline;
};
var writeFactoryConfig = (file, source) => {
	const raw = (0, import_dist.parse)(fs.readFileSync(source, "utf8"));
	delete raw.supervisor;
	fs.writeFileSync(file, (0, import_dist.stringify)(raw));
};
var readSandboxResult = (resultFile) => {
	if (!fs.existsSync(resultFile)) return {};
	try {
		return JSON.parse(fs.readFileSync(resultFile, "utf8"));
	} catch (error) {
		return {
			ok: false,
			error: `sandbox result is not valid JSON: ${error instanceof Error ? error.message : String(error)}`
		};
	}
};
var evaluateFileCheck = (check, workspace) => {
	const file = path.join(workspace, safeRelative(check.path));
	const exists = fs.existsSync(file) && fs.statSync(file).isFile();
	if (exists !== (check.exists ?? (check.equals !== void 0 || check.contains !== void 0 || check.notContains !== void 0))) return {
		ok: false,
		detail: exists ? `file exists (${fs.statSync(file).size} bytes)` : "file is missing"
	};
	if (!exists) return {
		ok: true,
		detail: "file is missing"
	};
	const text = fs.readFileSync(file, "utf8");
	let ok = true;
	const detail = [`file exists (${fs.statSync(file).size} bytes)`];
	if (check.equals !== void 0) {
		const matches = text === check.equals;
		ok &&= matches;
		detail.push(matches ? ", exact content matches" : ", content differs");
	}
	if (check.contains !== void 0) {
		const matches = text.includes(check.contains);
		ok &&= matches;
		detail.push(matches ? `, contains ${JSON.stringify(check.contains)}` : `, missing ${JSON.stringify(check.contains)}`);
	}
	if (check.notContains !== void 0) {
		const matches = !text.includes(check.notContains);
		ok &&= matches;
		detail.push(matches ? ", forbidden text absent" : `, contains forbidden text ${JSON.stringify(check.notContains)}`);
	}
	return {
		ok,
		detail: detail.join("")
	};
};
var evaluateCheck = (check, workspace, gateway) => {
	if (check.kind === "file") return evaluateFileCheck(check, workspace);
	if (check.kind === "gitBranch") {
		const branch = git([
			"rev-parse",
			"--abbrev-ref",
			"HEAD"
		], workspace);
		return {
			ok: branch === check.name,
			detail: `branch ${branch}`
		};
	}
	if (check.kind === "gitCommit") {
		const log = git(["log", "--format=%s"], workspace);
		const contains = check.messageContains;
		return {
			ok: contains ? log.split(/\r?\n/).some((line) => line.includes(contains)) : log.length > 0,
			detail: log.split(/\r?\n/)[0] ?? ""
		};
	}
	const found = gateway.pullRequests.find((pullRequest) => (check.titleContains === void 0 || pullRequest.title.includes(check.titleContains)) && (check.head === void 0 || pullRequest.head === check.head) && (check.base === void 0 || pullRequest.base === check.base));
	return {
		ok: found !== void 0,
		detail: found ? `PR #${found.number} ${found.title}` : `no matching PR among ${gateway.pullRequests.length}`
	};
};
var evaluateChecks = (scenario, workspace, gateway) => {
	const results = [];
	for (const check of scenario.checks ?? []) try {
		results.push({
			check,
			...evaluateCheck(check, workspace, gateway)
		});
	} catch (error) {
		results.push({
			check,
			ok: false,
			detail: error instanceof Error ? error.message : String(error)
		});
	}
	return results;
};
var collectChanges = (workspace, baseline) => {
	const status = git(["status", "--porcelain=v1"], workspace).split(/\r?\n/).filter(Boolean);
	const committed = git([
		"diff",
		"--name-only",
		baseline,
		"HEAD"
	], workspace).split(/\r?\n/).filter(Boolean);
	const untracked = status.map((line) => line.slice(3).trim()).filter(Boolean);
	return {
		status,
		files: [.../* @__PURE__ */ new Set([...committed, ...untracked])].sort(),
		log: git([
			"log",
			"--format=%h %s",
			"-5"
		], workspace).split(/\r?\n/).filter(Boolean)
	};
};
var docker = (args, logFile, timeoutMs) => {
	return new Promise((resolve, reject) => {
		const log = fs.openSync(logFile, "w");
		const child = spawn("docker", args, { stdio: [
			"ignore",
			"ignore",
			log
		] });
		let done = false;
		let timedOut = false;
		const finish = (code, error) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			fs.closeSync(log);
			if (error) reject(error);
			else resolve({
				code,
				timedOut
			});
		};
		const timer = setTimeout(() => {
			timedOut = true;
			child.kill("SIGKILL");
		}, timeoutMs);
		child.once("error", (error) => finish(null, error));
		child.once("exit", (code) => finish(code));
	});
};
var createNetwork = (name) => {
	execFileSync("docker", [
		"network",
		"create",
		"--internal",
		"--label",
		"factory.sandbox=true",
		name
	], {
		stdio: "ignore",
		timeout: DOCKER_TIMEOUT_MS
	});
	const ip = execFileSync("docker", [
		"network",
		"inspect",
		"--format",
		"{{(index .IPAM.Config 0).Gateway}}",
		name
	], {
		encoding: "utf8",
		timeout: DOCKER_TIMEOUT_MS
	}).trim();
	if (!ip) throw new Error(`docker network ${name} has no gateway address`);
	return ip;
};
var ignoreDockerFailure = (args) => {
	try {
		execFileSync("docker", args, {
			stdio: "ignore",
			timeout: DOCKER_TIMEOUT_MS
		});
	} catch {
		return;
	}
};
var sandboxContainerFlags = () => [
	"--read-only",
	"--tmpfs",
	"/tmp:rw,nosuid,nodev,size=256m",
	"--cap-drop",
	"ALL",
	"--security-opt",
	"no-new-privileges",
	"--pids-limit",
	"256",
	"--memory",
	"1g",
	"--cpus",
	"1"
];
var sandboxEnv = (gatewayUrl, options) => {
	const env = {
		PATH: "/run-input/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
		SANDBOX_GATEWAY_URL: gatewayUrl,
		SANDBOX_REPOSITORY: options.repository ?? DEFAULT_REPOSITORY,
		GH_REPO: options.repository ?? DEFAULT_REPOSITORY,
		HOME: "/state/home",
		XDG_CONFIG_HOME: "/state/config",
		XDG_DATA_HOME: "/state/data",
		XDG_STATE_HOME: "/state/state",
		XDG_RUNTIME_DIR: "/state/runtime",
		XDG_CACHE_HOME: "/cache",
		TMPDIR: "/state/tmp",
		FACTORY_HOME_DIR: "/state/home",
		FACTORY_DATA_DIR: "/state/factory",
		FACTORY_MARKETPLACE_DIR: "/marketplace",
		FACTORY_WORKFLOWS_DIR: options.workflowsDir ? "/workflows" : "/marketplace/factory/workflows",
		FACTORY_CONFIG: "/run-input/factory.yaml",
		SANDBOX_SCENARIO_FILE: "/run-input/scenario.json",
		SANDBOX_RESULT_FILE: "/state/result.json",
		SANDBOX_FACTORY_DATA: "/state/factory",
		SANDBOX_WORKSPACE: "/work/project",
		SANDBOX_TIMEOUT_MS: String(options.timeoutMs),
		HTTP_PROXY: gatewayUrl,
		HTTPS_PROXY: gatewayUrl,
		ALL_PROXY: gatewayUrl,
		http_proxy: gatewayUrl,
		https_proxy: gatewayUrl,
		all_proxy: gatewayUrl,
		NO_PROXY: "127.0.0.1,localhost",
		no_proxy: "127.0.0.1,localhost",
		SSL_CERT_FILE: "/certs/ca.crt",
		CURL_CA_BUNDLE: "/certs/ca.crt",
		GIT_SSL_CAINFO: "/certs/ca.crt",
		NODE_EXTRA_CA_CERTS: "/certs/ca.crt",
		REQUESTS_CA_BUNDLE: "/certs/ca.crt",
		...SANDBOX_GIT_ENV,
		GH_TOKEN: "sandbox-token",
		GH_HOST: "github.com",
		GH_CONFIG_DIR: "/state/home/gh",
		OPENCODE_DISABLE_FILEWATCHER: "true",
		OPENCODE_FILEWATCHER_DISABLE: "true"
	};
	return Object.entries(env).flatMap(([key, value]) => ["-e", `${key}=${value}`]);
};
var sandboxMounts = (input) => {
	return [
		["-v", `${input.workspace}:/work/project`],
		["-v", `${input.stateDir}:/state`],
		["-v", `${input.inputDir}:/run-input:ro`],
		["-v", `${input.caDir}:/certs:ro`],
		["-v", `${input.marketplaceDir}:/marketplace:ro`],
		...input.workflowsDir ? [["-v", `${input.workflowsDir}:/workflows:ro`]] : [],
		...path.resolve(input.marketplaceDir) !== "/marketplace" ? [["-v", `${input.marketplaceDir}:${path.resolve(input.marketplaceDir)}:ro`]] : [],
		["-v", `${input.inputDir}/bin/gh:/usr/local/bin/gh:ro`],
		["-v", `${input.appDir}:/factory/dist:ro`],
		["-v", `${input.specDir}:/factory/spec:ro`],
		["-v", `${input.openCodeBin}:/usr/local/bin/opencode:ro`],
		["-v", `${input.cacheDir}:/cache/opencode:ro`]
	].flat();
};
var sandboxDockerArgs = (input) => {
	const mounts = sandboxMounts(input);
	return [
		"run",
		"--rm",
		"--name",
		input.name,
		"--network",
		input.network,
		"--user",
		`${input.uid}:${input.gid}`,
		"--workdir",
		"/work/project",
		...sandboxContainerFlags(),
		...mounts,
		...sandboxEnv(input.gatewayUrl, {
			workflowsDir: input.workflowsDir,
			timeoutMs: input.timeoutMs,
			repository: input.repository
		}),
		input.image,
		"node",
		"/factory/dist/sandbox-entry.mjs"
	];
};
var runSandboxWorkflow = async (options) => {
	const scenario = options.scenario;
	const runId = `sandbox-${crypto.randomBytes(4).toString("hex")}`;
	const startedAt = Date.now();
	const runDir = path.join(options.stateRoot, runId);
	const workspace = path.join(runDir, "workspace");
	const stateDir = path.join(runDir, "state");
	const inputDir = path.join(runDir, "input");
	const caDir = path.join(runDir, "ca");
	const gatewayState = path.join(runDir, "gateway");
	const gatewayCerts = path.join(runDir, "gateway-certs");
	const reposDir = path.join(gatewayState, "repos");
	const logFile = options.logFile ? path.resolve(options.logFile) : path.join(runDir, "container.log");
	const networkName = `factory-sandbox-${runId}`;
	const containerName = options.containerName ?? `factory-sandbox-${runId}`;
	const timeoutMs = options.timeoutMs ?? scenario.timeoutMs ?? 3e5;
	const workflows = path.resolve(options.workflowsDir ?? workflowsDir());
	const marketplace = path.resolve(options.marketplaceDir ?? path.join(FACTORY_DIR, ".."));
	const configSource = path.resolve(options.configFile ?? process.env.FACTORY_CONFIG ?? path.join(FACTORY_DIR, "config", "factory.yaml"));
	const binary = openCodeBinary();
	if (!binary.executable) throw new Error(`the OpenCode binary ${binary.path} is missing or not executable: set OPENCODE_BIN or install OpenCode.`);
	for (const dir of [
		workspace,
		stateDir,
		inputDir,
		caDir,
		gatewayState,
		reposDir,
		gatewayCerts,
		path.join(stateDir, "home"),
		path.join(stateDir, "tmp"),
		path.join(stateDir, "config"),
		path.join(stateDir, "data"),
		path.join(stateDir, "state"),
		path.join(stateDir, "runtime"),
		path.join(stateDir, "factory")
	]) fs.mkdirSync(dir, { recursive: true });
	let gateway;
	let networkCreated = false;
	let containerStarted = false;
	try {
		const image = ensureSandboxImage();
		const repository = scenario.gateway?.repository ?? DEFAULT_REPOSITORY;
		const gatewayIp = createNetwork(networkName);
		networkCreated = true;
		gateway = await startSandboxGateway({
			host: gatewayIp,
			port: 0,
			stateDir: gatewayState,
			certDir: gatewayCerts,
			reposDir,
			modelReply: modelPolicyOf(scenario),
			gitPush: scenario.gateway?.gitPush ?? "accept",
			pullRequest: scenario.gateway?.pullRequest ?? "accept"
		});
		fs.copyFileSync(gateway.certificateAuthority, path.join(caDir, "ca.crt"));
		seedWorkspace(workspace, scenario.fixture);
		if (options.stepId) {
			const audit = auditOpenCode({
				projectDir: workspace,
				workflow: scenario.workflow,
				workflowsDir: workflows
			});
			applyStep(options.stepId, workspace, audit);
		}
		writeStubProvider(workspace, gateway.url);
		const uid = typeof process.getuid === "function" ? process.getuid() : 0;
		const gid = typeof process.getgid === "function" ? process.getgid() : 0;
		fs.mkdirSync(path.join(inputDir, "bin"), { recursive: true });
		fs.writeFileSync(path.join(inputDir, "bin", "gh"), GH_SHIM, { mode: 493 });
		const customWorkflows = workflows !== path.resolve(marketplace, "factory", "workflows");
		prepareSandboxMcp({
			image,
			workspace,
			stateDir,
			inputDir,
			caDir,
			marketplaceDir: marketplace,
			...customWorkflows ? { workflowsDir: workflows } : {},
			appDir: path.join(FACTORY_DIR, "dist"),
			specDir: path.join(FACTORY_DIR, "spec"),
			openCodeBin: binary.path,
			cacheDir: path.join(os.homedir(), ".cache", "opencode"),
			gatewayUrl: gateway.url,
			uid,
			gid,
			timeoutMs
		});
		const baseline = initializeFixture(workspace, scenario.fixture, gateway.url, reposDir);
		writeFactoryConfig(path.join(inputDir, "factory.yaml"), configSource);
		fs.writeFileSync(path.join(inputDir, "scenario.json"), `${JSON.stringify({
			workflow: scenario.workflow,
			goal: scenario.goal,
			input: scenario.input,
			answers: scenario.answers,
			timeoutMs
		}, null, 2)}\n`);
		const args = sandboxDockerArgs({
			name: containerName,
			network: networkName,
			workspace,
			stateDir,
			inputDir,
			caDir,
			marketplaceDir: marketplace,
			...customWorkflows ? { workflowsDir: workflows } : {},
			appDir: path.join(FACTORY_DIR, "dist"),
			specDir: path.join(FACTORY_DIR, "spec"),
			image,
			openCodeBin: binary.path,
			cacheDir: path.join(os.homedir(), ".cache", "opencode"),
			gatewayUrl: gateway.url,
			repository,
			uid,
			gid,
			timeoutMs
		});
		containerStarted = true;
		const runResult = await docker(args, logFile, timeoutMs + 3e4);
		if (runResult.timedOut) ignoreDockerFailure([
			"rm",
			"-f",
			containerName
		]);
		await gateway.close();
		const gatewayResult = gateway.result();
		const entry = readSandboxResult(path.join(stateDir, "result.json"));
		const checks = evaluateChecks(scenario, workspace, gatewayResult);
		const changes = collectChanges(workspace, baseline);
		const logText = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8") : "";
		const error = runResult.timedOut ? `sandbox workflow timed out after ${timeoutMs} ms` : entry.error ?? (runResult.code === 0 ? void 0 : `sandbox container exited ${runResult.code ?? "killed"}`);
		const ok = !error && entry.ok === true;
		const passed = ok && checks.every((check) => check.ok);
		return {
			runId,
			scenarioId: scenario.id ?? scenario.workflow,
			workflow: scenario.workflow,
			stepId: options.stepId ?? null,
			ok,
			...error ? { error } : {},
			...entry.run?.status ? { workflowStatus: entry.run.status } : {},
			...entry.answersUsed ? { answersUsed: entry.answersUsed } : {},
			...entry.run ? { run: entry.run } : {},
			gateway: gatewayResult,
			modelRequests: gatewayResult.records.filter((record) => record.kind === "model"),
			checks,
			passed,
			changes,
			containerExitCode: runResult.code,
			durationMs: Date.now() - startedAt,
			logTail: logText.slice(-4e3),
			workspaceDir: workspace
		};
	} finally {
		if (gateway) await gateway.close().catch(() => void 0);
		if (containerStarted) ignoreDockerFailure([
			"rm",
			"-f",
			containerName
		]);
		if (networkCreated) ignoreDockerFailure([
			"network",
			"rm",
			networkName
		]);
		if (!options.keepWorkspace) fs.rmSync(runDir, {
			recursive: true,
			force: true
		});
	}
};
// src/analysis-sandbox.ts
var STAGE_TIMEOUT_MS = 6e5;
var containerName = (projectId, runId, stage) => `factory-analysis-${projectId}-${runId}-${stage}`;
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
var runSandboxStage = async (spec) => {
	const result = await runSandboxWorkflow({
		stateRoot: path.join(path.dirname(spec.mirrorDir), `.sandbox-${spec.stage}`),
		scenario: spec.scenario,
		logFile: spec.logFile,
		containerName: spec.name,
		timeoutMs: STAGE_TIMEOUT_MS,
		keepWorkspace: process.env.FACTORY_ANALYSIS_KEEP === "1"
	});
	if (!result.ok) throw new Error(`${spec.stage} sandbox workflow did not finish: ${result.error ?? `status ${result.workflowStatus ?? "unknown"}`}`);
	const failedChecks = result.checks.filter((check) => !check.ok);
	if (failedChecks.length > 0) {
		const detail = failedChecks.map((check) => check.detail).join("; ");
		throw new Error(`${spec.stage} sandbox workflow task checks failed: ${detail}`);
	}
	const metrics = result.gateway.agentModel;
	if (metrics.requests === 0) throw new Error(`the ${spec.stage} sandbox workflow captured no agent request`);
	const evidence = {
		workflowStatus: result.workflowStatus,
		requests: metrics.requests,
		modelRequests: result.modelRequests.length,
		checksPassed: result.passed,
		changes: result.changes.files,
		checks: result.checks.map((check) => ({
			ok: check.ok,
			detail: check.detail
		})),
		gitActions: result.gateway.gitActions,
		pullRequests: result.gateway.pullRequests.map((pullRequest) => ({
			number: pullRequest.number,
			title: pullRequest.title,
			url: pullRequest.url
		})),
		denied: result.gateway.denied,
		...result.answersUsed ? { answers: result.answersUsed } : {}
	};
	return {
		systemChars: metrics.systemChars,
		toolCount: metrics.toolCount,
		requestBytes: metrics.requestBytes,
		tokens: charToTokens(metrics.systemChars),
		requests: metrics.requests,
		workflowStatus: result.workflowStatus,
		checksPassed: result.passed,
		evidence
	};
};
var defaultAnalysisRunner = () => ({
	imageComponent: () => dockerImageComponent(),
	pull: () => {
		execFileSync("docker", ["pull", ANALYSIS_IMAGE], {
			stdio: "ignore",
			timeout: 6e5
		});
	},
	runStage: runSandboxStage,
	parallelStages: true,
	remove: (name) => removeContainer(name),
	recover: (projectId, liveRunIds) => removeLeftoverContainers(projectId, liveRunIds)
});
// src/cache-analysis.ts
var CONTAINER_LOG = "container.log";
var HELLO_FILE = "hello.txt";
var HELLO_CONTENT = "Hello World\n";
var FIXTURE_GOAL = `In this disposable Hello World sandbox fixture, create ${HELLO_FILE} containing exactly Hello World, verify it, then commit the change and open a pull request.`;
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
var fixtureFiles = (token) => ({
	"README.md": `# Disposable Hello World fixture ${token}\n\nThis folder is a fresh copy for one measured workflow run.\n`,
	"package.json": `${JSON.stringify({
		name: `sandbox-fixture-${token}`,
		private: true,
		scripts: { test: "node -e \"const fs=require('node:fs');if(fs.readFileSync('hello.txt','utf8')!=='Hello World\\n')process.exit(1)\"" }
	}, null, 2)}\n`
});
var agentCanWrite = (mirrorDir, agent) => {
	const file = path.join(mirrorDir, ".opencode", "agents", `${agent}.md`);
	if (!fs.existsSync(file)) return true;
	const parsed = splitHeader(fs.readFileSync(file, "utf8"));
	if (!parsed) return true;
	const permission = parsed.fields.permission;
	if (!permission || typeof permission !== "object" || Array.isArray(permission)) return true;
	const record = permission;
	if (record.edit === void 0 && record.write === void 0 && record.bash === void 0) return true;
	const allowed = (value) => {
		if (value === void 0) return false;
		if (typeof value === "string") return value !== "deny";
		if (!value || typeof value !== "object" || Array.isArray(value)) return false;
		const entries = Object.entries(value);
		if (entries.length === 0) return false;
		const broad = value["*"];
		if (broad !== void 0) return broad !== "deny";
		return entries.some(([, entry]) => entry === "allow");
	};
	return allowed(record.edit) || allowed(record.write) || allowed(record.bash);
};
var sandboxChecks = (workflow, mirrorDir) => {
	const nodes = expandWorkflowDir(workflowsDir()).get(workflow)?.nodes ?? [];
	const agents = [...new Set(nodes.flatMap((node) => [...node.agent ? [node.agent] : [], ...(node.agents ?? []).map((entry) => entry.agent).filter((name) => typeof name === "string")]))];
	if (!(agents.length === 0 || agents.some((agent) => agentCanWrite(mirrorDir, agent)))) return [];
	const text = nodes.map((node) => `${node.description ?? ""}\n${node.prompt ?? ""}`).join("\n");
	if (/\bgh\s+pr\s+create\b|\bgit\s+(?:commit|push)\b|\bconventional commit\b/i.test(text)) return [
		{
			kind: "file",
			path: HELLO_FILE,
			equals: HELLO_CONTENT
		},
		{
			kind: "gitCommit",
			messageContains: "Add Hello World"
		},
		{
			kind: "pullRequest",
			titleContains: "Add Hello World"
		}
	];
	return agents.length === 0 ? [{
		kind: "file",
		path: HELLO_FILE,
		equals: HELLO_CONTENT
	}] : [];
};
var sandboxScenario = (runId, stage, workflow, mirrorDir, files) => ({
	id: `${runId}-${stage}`,
	workflow,
	goal: FIXTURE_GOAL,
	fixture: {
		assetsFrom: mirrorDir,
		files
	},
	answers: {},
	model: { driver: "hello-world" },
	gateway: { repository: "sandbox/project" },
	checks: sandboxChecks(workflow, mirrorDir),
	timeoutMs: STAGE_TIMEOUT_MS
});
var stageSpec = (state, stage, runDir, audit, files) => {
	const mirrorDir = path.join(runDir, stage);
	fs.rmSync(mirrorDir, {
		recursive: true,
		force: true
	});
	mirrorProject(state.projectDir, mirrorDir);
	const applied = stage === "baseline" ? null : applyStep(stage, mirrorDir, audit);
	return {
		spec: {
			name: containerName(state.projectId, state.runId, stage),
			logFile: path.join(mirrorDir, CONTAINER_LOG),
			mirrorDir,
			stage,
			runId: state.runId,
			projectId: state.projectId,
			scenario: sandboxScenario(state.runId, stage, state.workflow, mirrorDir, files)
		},
		note: applied?.note ?? null
	};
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
var tokensOf = (measurement) => measurement.tokens ?? charToTokens(measurement.systemChars);
var recordRunningStage = (state, stage) => {
	appendStage(state.projectDir, {
		runId: state.runId,
		stage,
		status: "running"
	});
};
var recordUnapprovedStage = (state, stage, note) => {
	appendStage(state.projectDir, {
		runId: state.runId,
		stage,
		status: "unapproved",
		note
	});
};
var missingApprovalNote = (stage) => `${stage} has no recorded approval; apply the step first.`;
var recordFailedStage = (state, stage, message, logFile) => {
	updateStage(state.projectDir, state.runId, stage, {
		status: "failed",
		note: `${message} (log ${logFile})`,
		finishedAt: (/* @__PURE__ */ new Date()).toISOString()
	});
};
var completedStagePatch = (measurement, deltaVsBaseline, note) => ({
	status: "completed",
	capturedTokens: tokensOf(measurement),
	systemChars: measurement.systemChars,
	toolCount: measurement.toolCount,
	requestBytes: measurement.requestBytes,
	deltaVsBaseline,
	note,
	finishedAt: (/* @__PURE__ */ new Date()).toISOString(),
	...measurement.requests !== void 0 ? { requests: measurement.requests } : {},
	...measurement.workflowStatus !== void 0 ? { workflowStatus: measurement.workflowStatus } : {},
	...measurement.checksPassed !== void 0 ? { checksPassed: measurement.checksPassed } : {},
	...measurement.evidence !== void 0 ? { evidence: measurement.evidence } : {}
});
var runParallelStages = async (state, plannedStages, approved, audit, files) => {
	const projectDir = state.projectDir;
	const runDir = path.join(projectDir, ".factory", "analysis", state.runId);
	const runnable = [];
	for (const planned of plannedStages) {
		if (planned.kind === "prefix" && !approved.has(planned.stage)) {
			recordUnapprovedStage(state, planned.stage, missingApprovalNote(planned.stage));
			continue;
		}
		recordRunningStage(state, planned.stage);
		runnable.push(planned);
		state.activeStages.add(planned.stage);
	}
	state.stage = runnable[0]?.stage ?? null;
	const outcomes = await Promise.all(runnable.map(async (planned) => {
		const logFile = path.join(runDir, planned.stage, CONTAINER_LOG);
		try {
			const { spec, note } = stageSpec(state, planned.stage, runDir, audit, files);
			return {
				planned,
				logFile,
				measurement: await state.runner.runStage(spec),
				note
			};
		} catch (error) {
			return {
				planned,
				logFile,
				note: null,
				error: errorMessage(error)
			};
		}
	}));
	if (state.cancelled) return {
		baselineTokens: null,
		failure: null
	};
	for (const outcome of outcomes) state.activeStages.delete(outcome.planned.stage);
	const baseline = outcomes.find((outcome) => outcome.planned.kind === "baseline" && outcome.measurement);
	const baselineTokens = baseline?.measurement ? tokensOf(baseline.measurement) : null;
	let failure = null;
	for (const outcome of outcomes) {
		if (!outcome.measurement || outcome.error) {
			const message = outcome.error ?? "stage failed";
			failure ??= message;
			recordFailedStage(state, outcome.planned.stage, message, outcome.logFile);
			continue;
		}
		const tokens = tokensOf(outcome.measurement);
		const delta = outcome.planned.kind === "baseline" ? 0 : tokens - (baselineTokens ?? tokens);
		updateStage(projectDir, state.runId, outcome.planned.stage, completedStagePatch(outcome.measurement, delta, outcome.note));
	}
	state.stage = null;
	return {
		baselineTokens,
		failure
	};
};
var runSequentialStages = async (state, plannedStages, approved, audit, files) => {
	const projectDir = state.projectDir;
	const runDir = path.join(projectDir, ".factory", "analysis", state.runId);
	let baselineTokens = null;
	let failure = null;
	for (const planned of plannedStages) {
		if (state.cancelled) return {
			baselineTokens,
			failure
		};
		if (failure) {
			recordUnapprovedStage(state, planned.stage, `not run: ${failure}`);
			continue;
		}
		if (planned.kind === "prefix" && !approved.has(planned.stage)) {
			recordUnapprovedStage(state, planned.stage, missingApprovalNote(planned.stage));
			continue;
		}
		recordRunningStage(state, planned.stage);
		state.stage = planned.stage;
		state.activeStages.add(planned.stage);
		const logFile = path.join(runDir, planned.stage, CONTAINER_LOG);
		try {
			const { spec, note } = stageSpec(state, planned.stage, runDir, audit, files);
			const measurement = await state.runner.runStage(spec);
			if (state.cancelled) return {
				baselineTokens,
				failure
			};
			const tokens = tokensOf(measurement);
			const delta = planned.kind === "baseline" ? 0 : tokens - (baselineTokens ?? tokens);
			if (planned.kind === "baseline") baselineTokens = tokens;
			updateStage(projectDir, state.runId, planned.stage, completedStagePatch(measurement, delta, note));
		} catch (error) {
			if (state.cancelled) return {
				baselineTokens,
				failure
			};
			failure = errorMessage(error);
			recordFailedStage(state, planned.stage, failure, logFile);
		} finally {
			state.activeStages.delete(planned.stage);
			state.stage = null;
		}
	}
	return {
		baselineTokens,
		failure
	};
};
var runStages = async (state) => {
	const projectDir = state.projectDir;
	const files = fixtureFiles(crypto.randomBytes(6).toString("hex"));
	try {
		const audit = stageAudit(projectDir, state.workflow);
		const plannedStages = stagePlan(state.workflow);
		const approved = approvedSteps$1(projectDir, state.workflow);
		const outcome = state.runner.parallelStages ? await runParallelStages(state, plannedStages, approved, audit, files) : await runSequentialStages(state, plannedStages, approved, audit, files);
		if (state.cancelled) return;
		if (outcome.failure) finishFailure(state, outcome.failure);
		else finishRun(projectDir, state.runId, {
			status: "completed",
			finishedAt: (/* @__PURE__ */ new Date()).toISOString(),
			...outcome.baselineTokens === null ? {} : { baselineTokens: outcome.baselineTokens },
			fingerprint: state.fingerprint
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
		activeStages: /* @__PURE__ */ new Set(),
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
	const stages = state.activeStages.size > 0 ? [...state.activeStages] : state.stage ? [state.stage] : [];
	const finishedAt = (/* @__PURE__ */ new Date()).toISOString();
	if (stages.length > 0) {
		if (state.runner.stopRun) await state.runner.stopRun({
			projectId: state.projectId,
			runId,
			stages
		});
		else for (const stage of stages) await state.runner.remove?.(containerName(state.projectId, runId, stage));
		for (const stage of stages) updateStage(state.projectDir, runId, stage, {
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
	"feature",
	"slug",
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
	"feature",
	"slug",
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
		case "slug": return typeof value === "string" && /^[a-z0-9-]+$/.test(value) ? null : "input.slug must be a kebab-case name";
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
export { defaultSessionAdapters as a, projectScopedInput as c, availableModels as d, viewerUrlFor as i, projectsAction as l, failRequest as n, startSessionIngest as o, viewerHandler as r, listProjects as s, allowedHostsFor as t, definedFields as u };
