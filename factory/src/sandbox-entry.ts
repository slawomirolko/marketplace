import fs from "node:fs";
import path from "node:path";
import { cliExecutor, hostExec } from "./cli-backend.ts";
import { Factory } from "./engine.ts";
import type { Run, RunInput } from "./types.ts";

interface SandboxScenarioInput {
  workflow: string;
  goal: string;
  input?: RunInput;
  answers?: Record<string, string>;
  timeoutMs?: number;
}

interface SandboxEntryResult {
  ok: boolean;
  error?: string;
  run?: Run;
  answersUsed?: Record<string, string>;
}

const inputFile = process.env.SANDBOX_SCENARIO_FILE ?? "/run-input/scenario.json";
const resultFile = process.env.SANDBOX_RESULT_FILE ?? "/state/result.json";
const dataDir = process.env.SANDBOX_FACTORY_DATA ?? "/state/factory";
const workspace = process.env.SANDBOX_WORKSPACE ?? "/work/project";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const defaultAnswerFor = (question: { allowed?: string[]; default?: string; multiple?: boolean }): string | undefined => {
  if (question.allowed && question.allowed.length > 0) {
    if (question.multiple && question.allowed.includes("none")) return "none";
    for (const preferred of ["approve", "allow", "keep", "continue", "leave", "skip", "new", "extend", "fix", "yes", "run", "merge", "post", "stop"]) {
      if (question.allowed.includes(preferred)) return preferred;
    }
    return question.allowed[0];
  }
  return question.default ?? "sandbox";
};

const writeResult = (result: SandboxEntryResult): void => {
  fs.mkdirSync(path.dirname(resultFile), { recursive: true });
  fs.writeFileSync(resultFile, `${JSON.stringify(result, null, 2)}\n`);
};

const main = async (): Promise<void> => {
  const scenario = JSON.parse(fs.readFileSync(inputFile, "utf8")) as SandboxScenarioInput;
  const timeoutMs = scenario.timeoutMs ?? Number(process.env.SANDBOX_TIMEOUT_MS ?? 300_000);
  fs.mkdirSync(dataDir, { recursive: true });
  const factory = new Factory(dataDir, {
    backend: "cli",
    cli: "opencode",
    executors: { exec: hostExec, opencode: cliExecutor("opencode") },
  });
  const input: RunInput = { ...(scenario.input ?? {}), project: scenario.input?.project ?? workspace, cwd: scenario.input?.cwd ?? workspace };
  const started = factory.start(scenario.goal, undefined, { workflow: scenario.workflow, input });
  const runId = started.run.runId;
  factory.confirm(runId, {
    backend: { kind: "cli", cli: "opencode" },
    tierModels: { low: "stub/probe", medium: "stub/probe", high: "stub/probe" },
  });
  const deadline = Date.now() + timeoutMs;
  const answersUsed: Record<string, string> = {};
  const terminal = new Set(["done", "failed", "stopped", "cancelled"]);
  for (;;) {
    const run = factory.get(runId);
    if (terminal.has(run.status)) {
      writeResult({ ok: run.status === "done", run, answersUsed });
      return;
    }
    if (run.status === "waiting_for_user") {
      const question = run.pendingQuestion;
      if (!question) {
        writeResult({ ok: false, error: "the run waits for a user answer without a pending question" });
        return;
      }
      const answer = scenario.answers?.[question.id] ?? scenario.answers?.[question.text] ?? defaultAnswerFor(question);
      if (answer === undefined) {
        writeResult({ ok: false, error: `no sandbox answer for question ${question.id}: ${question.text}`, run, answersUsed });
        return;
      }
      factory.answer(runId, question.id, answer);
      answersUsed[question.id] = answer;
      continue;
    }
    if (run.status === "waiting_for_client") {
      writeResult({ ok: false, error: `the run asked for delegate work at ${run.pendingWork?.nodePath ?? "unknown"}; the sandbox only runs the CLI backend`, run, answersUsed });
      return;
    }
    if (Date.now() > deadline) {
      factory.cancel(runId);
      writeResult({ ok: false, error: `sandbox workflow timed out after ${timeoutMs} ms`, run: factory.get(runId), answersUsed });
      return;
    }
    await sleep(50);
  }
};

main()
  .catch((error: unknown) => {
    writeResult({ ok: false, error: error instanceof Error ? error.message : String(error) });
    process.exitCode = 1;
  })
  .finally(() => {
    process.exit(process.exitCode ?? 0);
  });
