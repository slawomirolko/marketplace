import fs from "node:fs";
import path from "node:path";
import Mustache from "mustache";
import { planFiles, planFilesProblem } from "./plan-files.ts";
import { homeDataDir } from "./paths.ts";
import { aggregateMeasurements, isSessionId, isSessionTool, readMeasurements } from "./sessions.ts";
import { evaluateWhen, withEach } from "./when.ts";
import { workflowsDir } from "./workflows.ts";
import type { Operation } from "./types.ts";

/** Passes on; `with.note` (a template over input, state and answers) is its output, for a readable note on a normal end. */
const pass: Operation = async ({ args, state, input, answers }) => {
  const note = typeof args?.note === "string" ? Mustache.render(args.note, withEach({ state, input, answers })).trim() : "verify passed";
  return { state: { passed: true }, output: note };
};

function readState(state: Record<string, unknown>, dotted: string): unknown {
  return dotted.split(".").reduce<unknown>((value, key) => (value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined), state);
}

const listNext: Operation = async ({ state, args, nodeId }) => {
  if (typeof args.over !== "string") throw new Error("with.over must be a state path");
  const list = readState(state, args.over);
  if (!Array.isArray(list)) throw new Error(`state.${args.over} is not a list`);
  const previous = nodeId ? (state[nodeId] as { index?: number; done?: boolean } | undefined) : undefined;
  const index = previous?.index === undefined || previous.done ? 0 : previous.index + 1;
  const done = index >= list.length;
  return { state: { index, number: index + 1, total: list.length, item: done ? null : list[index], done }, metrics: { index, total: list.length }, output: done ? `All ${list.length} items handled.` : `Item ${index + 1} of ${list.length}.` };
};

/** Appends one item built from state paths to this node's list; `restartWhen` starts a new list, for example at the first question of a batch. */
const listAppend: Operation = async ({ state, args, nodeId }) => {
  if (!args.values || typeof args.values !== "object" || Array.isArray(args.values)) throw new Error("with.values must map names to state paths");
  const restart = typeof args.restartWhen === "string" && evaluateWhen(args.restartWhen, state);
  const previous = restart || !nodeId ? [] : ((state[nodeId] as { items?: unknown[] } | undefined)?.items ?? []);
  const item = { number: previous.length + 1, ...Object.fromEntries(Object.entries(args.values).map(([name, dotted]) => [name, readState(state, String(dotted))])) };
  const items = [...previous, item];
  return { state: { items, count: items.length }, metrics: { count: items.length }, output: `${items.length} items collected.` };
};

/** Counts the items of a list per value (or per the `by` field of each item), most frequent first; ties keep first-seen order. */
const listCount: Operation = async ({ state, args }) => {
  if (typeof args.over !== "string") throw new Error("with.over must be a state path");
  const list = readState(state, args.over);
  if (!Array.isArray(list)) throw new Error(`state.${args.over} is not a list`);
  const by = typeof args.by === "string" ? args.by : undefined;
  const tally = new Map<string, number>();
  for (const item of list) {
    const value = String(by && item && typeof item === "object" ? (item as Record<string, unknown>)[by] : item);
    tally.set(value, (tally.get(value) ?? 0) + 1);
  }
  const counts = [...tally].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count);
  return { state: { counts, total: list.length }, metrics: { total: list.length, values: counts.length }, output: `${list.length} items, ${counts.length} distinct values.` };
};

/** Keeps the items of a fixed list whose `id` is named in the `ids` state list; when `ids` is not a list, keeps every item. */
const listPick: Operation = async ({ state, args }) => {
  if (!Array.isArray(args.items)) throw new Error("with.items must be a list");
  if (typeof args.ids !== "string") throw new Error("with.ids must be a state path");
  const ids = readState(state, args.ids);
  const items = Array.isArray(ids) ? args.items.filter((item) => ids.includes((item as { id?: unknown }).id)) : args.items;
  return { state: { items, count: items.length }, metrics: { count: items.length }, output: `${items.length} of ${args.items.length} items picked.` };
};

const NODE_PROGRAM = "{{node}}";

/** The program of `with.command`: `{{node}}` (this Node binary) or a literal name, never a template over state. */
function execProgram(template: unknown): string {
  const text = String(template);
  if (text === NODE_PROGRAM) {
    return process.execPath;
  }
  if (text.includes("{{")) {
    throw new Error("with.command[0] must be {{node}} or a literal program");
  }
  return text;
}

/** A rendered value may not turn into an option: it starts with "-" only when its template does. */
function checkedArgument(template: unknown, rendered: string, index: number): string {
  if (rendered.startsWith("-") && !String(template).startsWith("-")) {
    throw new Error(`with.command argument ${index} ${JSON.stringify(rendered)} starts with "-" but its template does not`);
  }
  return rendered;
}

function checkedCwd(rendered: string): string {
  if (!path.isAbsolute(rendered) || !fs.existsSync(rendered) || !fs.statSync(rendered).isDirectory()) {
    throw new Error(`with.cwd ${JSON.stringify(rendered)} is not an absolute existing folder`);
  }
  return rendered;
}

/**
 * Runs one command without a shell. `with.command` is a list: the program (`{{node}}` for this Node binary,
 * or a literal name) and Mustache templates over input, state and answers for the arguments. A rendered
 * argument may start with "-" only when its template does. `with.cwd` sets the directory (an absolute
 * existing folder), `with.okCodes` the accepted exit codes (default [0]) and `with.parse: json` parses stdout.
 * The templates also see `{{runId}}` and `{{home}}` (the factory home, FACTORY_HOME_DIR or ~/.skill-factory),
 * for a work folder of the run outside every repository.
 */
const builtinExec: Operation = async ({ args, state, input, answers, exec, cwd, runId }) => {
  if (!Array.isArray(args.command) || args.command.length === 0) throw new Error("with.command must be a non-empty list");
  if (!exec) throw new Error("this factory process has no host exec");
  const view = { ...withEach({ state, input, answers }), node: process.execPath, home: homeDataDir(), runId: runId ?? "" };
  const render = (template: unknown) => Mustache.render(String(template), view, {}, { escape: (value: unknown) => String(value) });
  const [programTemplate, ...argumentTemplates] = args.command;
  const command = execProgram(programTemplate);
  const rest = argumentTemplates.map((template, index) => checkedArgument(template, render(template), index + 1));
  const okCodes = Array.isArray(args.okCodes) ? args.okCodes.map(Number) : [0];
  const result = await exec(command, rest, { cwd: typeof args.cwd === "string" ? checkedCwd(render(args.cwd)) : cwd });
  const stdout = result.stdout.trim();
  if (!okCodes.includes(Number(result.code))) throw new Error(`command exited ${result.code}: ${result.stderr.trim().slice(-300)}`);
  const json = args.parse === "json" && stdout ? (JSON.parse(stdout) as unknown) : null;
  return { state: { code: result.code, stdout: stdout.slice(0, 20_000), json }, metrics: { code: Number(result.code) }, output: stdout.split(/\r?\n/)[0]?.slice(0, 200) ?? "" };
};

/** Adds the values of the `from` state list to this node's list once each; a value already kept is never removed, even when a later `from` list leaves it out. */
const listMerge: Operation = async ({ state, args, nodeId }) => {
  if (typeof args.from !== "string") throw new Error("with.from must be a state path");
  const incoming = readState(state, args.from);
  const previous = (nodeId ? (state[nodeId] as { items?: unknown[] } | undefined)?.items : undefined) ?? [];
  const items = [...previous];
  for (const value of Array.isArray(incoming) ? incoming : []) if (!items.includes(value)) items.push(value);
  const added = items.length - previous.length;
  return { state: { items, count: items.length, added }, metrics: { count: items.length, added }, output: `${added} added, ${items.length} kept.` };
};

/** A verdict value that counts as a pass; every other recorded verdict is a failure. */
const PASS_VERDICTS = ["pass", "verified"];

function verdictOf(key: string, value: unknown): { key: string; verdict: string; detail: string } | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.verdict !== "string") return null;
  return { key, verdict: record.verdict.trim().toLowerCase(), detail: typeof record.detail === "string" ? record.detail.trim() : "" };
}

/**
 * Reads the `verdict` of every parsed result under `with.over` and reports whether all of them passed.
 * `over` may name one parsed line (`{phase, verdict, detail}`), a list of them, or the per-agent map of a
 * multi-agent step. A missing or empty set is never a pass: no evidence means NOT VERIFIED. Each visit
 * counts its own `attempt`, so a workflow can retry exactly once and then stop.
 */
const verdicts: Operation = async ({ state, args, nodeId }) => {
  if (typeof args.over !== "string") throw new Error("with.over must be a state path");
  const value = readState(state, args.over);
  const entries: { key: string; verdict: string; detail: string }[] = [];
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      const entry = verdictOf(String(index), item);
      if (entry) entries.push(entry);
    });
  } else if (value !== null && typeof value === "object") {
    const single = verdictOf(args.over, value);
    if (single) entries.push(single);
    else for (const [key, item] of Object.entries(value)) {
      const entry = verdictOf(key, item);
      if (entry) entries.push(entry);
    }
  }
  const pass = Array.isArray(args.pass) ? args.pass.map((item) => String(item).trim().toLowerCase()) : PASS_VERDICTS;
  const previous = nodeId ? (state[nodeId] as { attempt?: number } | undefined) : undefined;
  const attempt = (previous?.attempt ?? 0) + 1;
  const failures = entries.filter((entry) => !pass.includes(entry.verdict));
  const all = entries.length > 0 && failures.length === 0;
  const summary = entries.length === 0
    ? "no verdict was recorded"
    : failures.length === 0
      ? `${entries.length} verdict(s) passed`
      : failures.map((failure) => `${failure.key}: ${failure.verdict}${failure.detail ? ` (${failure.detail})` : ""}`).join("; ");
  return {
    state: { attempt, total: entries.length, passed: entries.length - failures.length, failed: failures.length, all, failures, summary },
    metrics: { attempt, total: entries.length, failed: failures.length },
    output: all ? `All ${entries.length} verdict(s) passed.` : `Not verified on attempt ${attempt}: ${summary}.`,
  };
};

/** Counts consecutive visits on which `when` holds; a visit where it does not hold resets the count, and the visit after the count reached `limit` starts again from zero. */
const streak: Operation = async ({ state, args, nodeId }) => {
  if (typeof args.when !== "string") throw new Error("with.when must be a condition");
  if (typeof args.limit !== "number" || args.limit < 1) throw new Error("with.limit must be a positive number");
  const previous = nodeId ? (state[nodeId] as { count?: number; reached?: boolean } | undefined) : undefined;
  const base = previous?.reached ? 0 : (previous?.count ?? 0);
  const count = evaluateWhen(args.when, state) ? base + 1 : 0;
  const reached = count >= args.limit;
  return { state: { count, reached }, metrics: { count }, output: reached ? `Streak ${count} reached the limit ${args.limit}.` : `Streak ${count}.` };
};

/** The aggregation step of the session diagnostic: reads one session's measurements from the store and never zero-fills. */
const sessionReport: Operation = async ({ input, dataDir }) => {
  const session = input.session;
  const tool = input.sessionTool;
  if (!isSessionId(session)) throw new Error("input.session must be a session id of eight to sixty-four letters, digits, underscores or hyphens");
  if (!isSessionTool(tool)) throw new Error("input.sessionTool must be codex or opencode");
  if (!dataDir) throw new Error("this factory process has no data folder for session measurements");
  const aggregate = aggregateMeasurements(readMeasurements(dataDir, tool, session));
  const value = (counter: number | null) => (counter === null ? "unknown" : String(counter));
  const output = `${aggregate.requests} request(s) in ${tool} session ${session}: input ${value(aggregate.inputTokens)}, output ${value(aggregate.outputTokens)}, reasoning ${value(aggregate.reasoningTokens)}, cache read ${value(aggregate.cacheReadTokens)}, cache write ${value(aggregate.cacheWriteTokens)}, cost ${value(aggregate.costUsd)}.`;
  return { state: aggregate, metrics: { requests: aggregate.requests }, output };
};

/** Renders every `with:` value of the audit unescaped, so an absolute project path keeps its slashes; the audit loads on the first run, so the ops module stays free of its cycle. */
const opencodeAudit: Operation = async ({ args, state, input, answers }) => {
  if (typeof args.project !== "string" || typeof args.workflow !== "string") throw new Error("with.project and with.workflow must be templates");
  const view = withEach({ state, input, answers });
  const render = (template: string) => Mustache.render(template, view, {}, { escape: (value: unknown) => String(value) });
  const { auditOpenCode } = await import("./opencode-audit.ts");
  const audit = auditOpenCode({ projectDir: render(args.project), workflow: render(args.workflow), workflowsDir: workflowsDir() });
  return {
    state: audit,
    metrics: { total: audit.total, fixedTokens: audit.fixedTokens, memoryTokens: audit.memoryTokens },
    output: `${audit.total} estimated tokens: ${audit.fixedTokens} fixed + ${audit.memoryTokens} memory, ${audit.onDemandTokens} on demand, in ${audit.blocks.length} blocks.`,
  };
};

/** Reads the two audits the `with:` values name and reports the saving between them. */
const opencodeCompare: Operation = async ({ args, state }) => {
  const { compareAudits } = await import("./opencode-audit.ts");
  const read = (name: unknown) => {
    const value = readState(state, String(name));
    if (value === null || typeof value !== "object") throw new Error(`state.${String(name)} is not a recorded audit`);
    return value as Parameters<typeof compareAudits>[0];
  };
  const comparison = compareAudits(read(args.before), read(args.after));
  return { state: comparison, metrics: { savedTokens: comparison.savedTokens }, output: `${comparison.beforeTokens} -> ${comparison.afterTokens} estimated tokens (${comparison.savedPercent}%).` };
};

/** Checks the plan and its click-path preview before the approval question; an unready plan fails the step with the exact gap. */
const planFilesCheck: Operation = async ({ args, state, input, answers }) => {
  if (typeof args.plan !== "string" || !args.plan) throw new Error("with.plan must name the plan file");
  const plan = Mustache.render(args.plan, withEach({ state, input, answers }), {}, { escape: (value: unknown) => String(value) });
  const files = planFiles(plan);
  if (!files.ok) throw new Error(planFilesProblem(plan, files));
  return { state: files, metrics: { steps: files.steps, arrows: files.arrows }, output: `Plan ready: ${files.steps} preview steps${files.hasUi ? "" : " (no UI change)"}.` };
};

export const OPERATIONS: Record<string, Operation> = {
  "builtin.exec": builtinExec,
  "builtin.pass": pass,
  "builtin.sessionReport": sessionReport,
  "builtin.opencodeAudit": opencodeAudit,
  "builtin.opencodeCompare": opencodeCompare,
  "builtin.planFiles": planFilesCheck,
  "builtin.count": async ({ state, nodeId }) => {
    const count = ((nodeId ? (state[nodeId] as { count?: number } | undefined)?.count : 0) ?? 0) + 1;
    return { state: { count }, metrics: { count }, output: `Round ${count}.` };
  },
  "builtin.stop": async ({ args, state, input, answers }) => {
    throw new Error(Mustache.render(String(args.reason ?? "stopped by the user"), withEach({ state, input, answers })).trim());
  },
  "builtin.values": async ({ args }) => {
    if (!Array.isArray(args.values)) throw new Error("with.values must be a list");
    return { state: { values: args.values }, metrics: { values: args.values.length }, output: `${args.values.length} values.` };
  },
  "builtin.gate": async ({ state, input, args }) => {
    const when = String(args.when);
    const enabled = evaluateWhen(when, { ...state, input, switches: input.switches ?? {} });
    const required = args.required === true;
    const skipped = `Subgraph ${String(args.subgraph)} skipped: switch off (${when} is false).${required ? " WARNING: required step switched off; the source agent says it must never be skipped." : ""}`;
    return { state: { enabled, required }, metrics: { enabled: enabled ? 1 : 0, requiredOff: required && !enabled ? 1 : 0 }, output: enabled ? `Subgraph ${String(args.subgraph)} runs (${when}).` : skipped };
  },
  "list.next": listNext,
  "list.append": listAppend,
  "list.count": listCount,
  "list.pick": listPick,
  "list.merge": listMerge,
  "builtin.streak": streak,
  "builtin.verdicts": verdicts,
};

export function operationNamed(name: string): Operation | undefined {
  return OPERATIONS[name];
}
