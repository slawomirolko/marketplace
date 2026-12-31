import { a as Factory, r as hostExec, t as cliExecutor } from "./cli-backend.mjs";
import path from "node:path";
import fs from "node:fs";
// src/sandbox-entry.ts
var inputFile = process.env.SANDBOX_SCENARIO_FILE ?? "/run-input/scenario.json";
var resultFile = process.env.SANDBOX_RESULT_FILE ?? "/state/result.json";
var dataDir = process.env.SANDBOX_FACTORY_DATA ?? "/state/factory";
var workspace = process.env.SANDBOX_WORKSPACE ?? "/work/project";
var sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
var defaultAnswerFor = (question) => {
	if (question.allowed && question.allowed.length > 0) {
		if (question.multiple && question.allowed.includes("none")) return "none";
		for (const preferred of [
			"approve",
			"allow",
			"keep",
			"continue",
			"leave",
			"skip",
			"new",
			"extend",
			"fix",
			"yes",
			"run",
			"merge",
			"post",
			"stop"
		]) if (question.allowed.includes(preferred)) return preferred;
		return question.allowed[0];
	}
	return question.default ?? "sandbox";
};
var writeResult = (result) => {
	fs.mkdirSync(path.dirname(resultFile), { recursive: true });
	fs.writeFileSync(resultFile, `${JSON.stringify(result, null, 2)}\n`);
};
var main = async () => {
	const scenario = JSON.parse(fs.readFileSync(inputFile, "utf8"));
	const timeoutMs = scenario.timeoutMs ?? Number(process.env.SANDBOX_TIMEOUT_MS ?? 3e5);
	fs.mkdirSync(dataDir, { recursive: true });
	const factory = new Factory(dataDir, {
		backend: "cli",
		cli: "opencode",
		executors: {
			exec: hostExec,
			opencode: cliExecutor("opencode")
		}
	});
	const input = {
		...scenario.input ?? {},
		project: scenario.input?.project ?? workspace,
		cwd: scenario.input?.cwd ?? workspace
	};
	const runId = factory.start(scenario.goal, void 0, {
		workflow: scenario.workflow,
		input
	}).run.runId;
	factory.confirm(runId, {
		backend: {
			kind: "cli",
			cli: "opencode"
		},
		tierModels: {
			low: "stub/probe",
			medium: "stub/probe",
			high: "stub/probe"
		}
	});
	const deadline = Date.now() + timeoutMs;
	const answersUsed = {};
	const terminal = /* @__PURE__ */ new Set([
		"done",
		"failed",
		"stopped",
		"cancelled"
	]);
	for (;;) {
		const run = factory.get(runId);
		if (terminal.has(run.status)) {
			writeResult({
				ok: run.status === "done",
				run,
				answersUsed
			});
			return;
		}
		if (run.status === "waiting_for_user") {
			const question = run.pendingQuestion;
			if (!question) {
				writeResult({
					ok: false,
					error: "the run waits for a user answer without a pending question"
				});
				return;
			}
			const answer = scenario.answers?.[question.id] ?? scenario.answers?.[question.text] ?? defaultAnswerFor(question);
			if (answer === void 0) {
				writeResult({
					ok: false,
					error: `no sandbox answer for question ${question.id}: ${question.text}`,
					run,
					answersUsed
				});
				return;
			}
			factory.answer(runId, question.id, answer);
			answersUsed[question.id] = answer;
			continue;
		}
		if (run.status === "waiting_for_client") {
			writeResult({
				ok: false,
				error: `the run asked for delegate work at ${run.pendingWork?.nodePath ?? "unknown"}; the sandbox only runs the CLI backend`,
				run,
				answersUsed
			});
			return;
		}
		if (Date.now() > deadline) {
			factory.cancel(runId);
			writeResult({
				ok: false,
				error: `sandbox workflow timed out after ${timeoutMs} ms`,
				run: factory.get(runId),
				answersUsed
			});
			return;
		}
		await sleep(50);
	}
};
main().catch((error) => {
	writeResult({
		ok: false,
		error: error instanceof Error ? error.message : String(error)
	});
	process.exitCode = 1;
}).finally(() => {
	process.exit(process.exitCode ?? 0);
});
export {};
