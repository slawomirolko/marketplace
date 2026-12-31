import { contentText } from "./capture.ts";
import type { SandboxModelReply, SandboxModelReplyFunction, SandboxModelRequest } from "./sandbox-gateway.ts";

interface HelloWorldOptions {
  file?: string;
  content?: string;
  branch?: string;
  base?: string;
  title?: string;
  slug?: string;
  planPath?: string;
}

interface JsonField {
  name: string;
  raw: string;
}

interface JsonOptions {
  file: string;
  content: string;
  branch: string;
  base: string;
  slug: string;
  planPath: string;
}

interface DriverState {
  planWritten: boolean;
  taskDone: boolean;
  pendingAction: "plan" | "commit" | "pr" | "merge" | "implement" | "task" | null;
  commit: string | null;
  prUrl: string | null;
  prNumber: number | null;
  actionFailed: string | null;
  actionDetail: string | null;
}

const DEFAULT_CONTENT = "Hello World\n";
const DEFAULT_SLUG = "hello-world";
const DEFAULT_BRANCH = "feature/sandbox-hello";
const FALSE_BOOLEANS = new Set(["changed", "opened", "resumed", "needed", "cleanup", "unchecked", "stale", "nostore", "required", "blocked", "fixed", "multiple", "fake", "skip"]);
const HAPPY_OPTIONS = [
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
  "FEEDBACK",
];
const READ_ONLY = /\bread[- ]only\b|\bchange no file\b|\bchange nothing\b|\bpost nothing\b|\bremove no file\b|\bwrites nothing\b|\bchange no code\b|\bnever stage or commit\b/i;
const SANDBOX_PROJECT = "sandbox/project";
const DEFAULT_PULL_REQUEST_URL = "https://github.com/sandbox/project/pull/1";
const FAILED_OPTIONS = ["incomplete", "fail", "failed", "blocked", "rejected", "unavailable"];

function lastUserText(request: SandboxModelRequest): string {
  const user = [...request.messages].reverse().find((message) => message.role === "user");
  return user ? contentText(user.content) : "";
}

function promptText(request: SandboxModelRequest): string {
  const system = request.messages
    .filter((message) => message.role === "system")
    .map((message) => contentText(message.content))
    .join("\n");
  return `${system}\n${lastUserText(request)}`;
}

function toolOutputs(request: SandboxModelRequest): string[] {
  return request.messages.filter((message) => message.role === "tool").map((message) => contentText(message.content));
}

function previousToolCalls(request: SandboxModelRequest): number {
  return request.messages.filter((message) => message.role === "assistant").reduce((sum, message) => sum + (message.toolCalls?.length ?? 0), 0);
}

function balancedObjectAt(text: string, open: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = open; index < text.length; index += 1) {
    const char = text[index];
    if (char === undefined) break;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(open, index + 1);
    }
  }
  return null;
}

function lastJsonShape(text: string): string | null {
  const shapes: string[] = [];
  const hints = /(?:```json\b|json\s+(?:block|object))/gi;
  let match: RegExpExecArray | null;
  while ((match = hints.exec(text))) {
    const after = match.index + match[0].length;
    const open = text.indexOf("{", after);
    if (open < 0 || open - after > 500) continue;
    const shape = balancedObjectAt(text, open);
    if (shape) shapes.push(shape);
  }
  const lastShape = shapes.at(-1);
  if (lastShape !== undefined) return lastShape;
  const fallback = /\{[\s\S]*\}/.exec(text);
  return fallback ? balancedObjectAt(text, fallback.index) : null;
}

function splitTopLevel(body: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (char === undefined) break;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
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

function topLevelFields(shape: string): JsonField[] {
  const body = shape.slice(1, -1);
  const fields: JsonField[] = [];
  for (const part of splitTopLevel(body)) {
    const match = /^\s*"([^"]+)"\s*:\s*([\s\S]*)$/.exec(part.trim());
    if (!match?.[1] || match[2] === undefined) continue;
    const raw = match[2].trim().replace(/,$/, "").trim();
    fields.push({ name: match[1], raw });
  }
  return fields;
}

function lineTemplate(prompt: string): string[] | null {
  const spans = [...prompt.matchAll(/`([^`\n]+)`/g)].map((match) => match[1]?.trim() ?? "").filter(Boolean);
  for (let index = spans.length - 1; index >= 0; index -= 1) {
    const span = spans[index];
    if (span === undefined || !span.includes("|")) continue;
    const parts = span
      .split(/\s+\|\s+/)
      .map((part) => part.trim())
      .filter(Boolean);
    if (parts.length < 2) continue;
    if (!parts.some((part) => /^<.*>$/.test(part) || part === "chunk" || part === "tests" || part === "dispute" || part === "result" || part.startsWith("cleanup") || part === "recommend")) continue;
    return parts;
  }
  return null;
}

function promptRoute(prompt: string): string | null {
  const match = /(?:the\s+)?route\s+is\s+([A-Za-z][A-Za-z0-9_-]*)/i.exec(prompt)?.[1];
  if (match) return match.toUpperCase();
  const input = /Input:\s*(?:a caller's local diff|the plan file)[\s\S]{0,200}?(PLAN|LOCAL|REVIEW|FEEDBACK)/i.exec(prompt)?.[1];
  return input ? input.toUpperCase() : null;
}

function chooseOption(options: string[], prompt: string): string {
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

function placeholderOptions(raw: string): string[] | null {
  const trimmed = raw.trim();
  const inner = /^"?(?:<([^>]*)>|([^"]*))"?$/.exec(trimmed);
  const text = inner?.[1] ?? inner?.[2] ?? trimmed;
  if (!text.includes("|") || /\s/.test(text)) return null;
  const options = text
    .split("|")
    .map((part) => part.trim())
    .filter(Boolean);
  return options.length > 1 && options.every((option) => /^[A-Za-z0-9_-]+$/.test(option)) ? options : null;
}

function chooseBoolean(name: string): boolean {
  return !FALSE_BOOLEANS.has(name.toLowerCase());
}

function planContent(slug: string, file: string, content: string): string {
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
    "",
  ].join("\n");
}

function parseToolResult(state: DriverState, request: SandboxModelRequest): void {
  if (!state.pendingAction) return;
  const outputs = toolOutputs(request);
  const text = outputs.slice(-1).join("\n");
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

function isListRaw(raw: string, lowerName: string): boolean {
  return raw.startsWith("[") || /^"<.*list.*>"$/i.test(raw) || (raw.startsWith('"') && /^\s*$/.test(raw.slice(1, -1) ?? "") && /s$/.test(lowerName));
}

function listValue(name: string, prompt: string, options: JsonOptions): unknown[] {
  const lowerName = name.toLowerCase();
  if (lowerName === "files" && /staged path|changed file|changed files|files changed|conventional commit|commit|push/i.test(prompt)) return [options.file];
  if (lowerName === "areas") return ["engine"];
  return [];
}

function isBooleanRaw(rawText: string): boolean {
  return /^<?true\b/i.test(rawText) || /^<?false\b/i.test(rawText) || /^<true\|false>$/i.test(rawText);
}

function chooseEnumOption(options: string[], prompt: string, state: DriverState): string {
  if (state.actionFailed) {
    for (const wanted of FAILED_OPTIONS) {
      const failed = options.find((option) => option.toLowerCase() === wanted);
      if (failed) return failed;
    }
  }
  return chooseOption(options, prompt);
}

function scalarValue(name: string, raw: string, rawText: string, prompt: string, state: DriverState, options: JsonOptions, optionsEnum: string[] | null): unknown {
  const lowerName = name.toLowerCase();
  switch (lowerName) {
    case "planfile":
      return options.planPath;
    case "path":
    case "worktreepath":
    case "resolveddir":
      return "/work/project";
    case "branch":
      return options.branch;
    case "base":
    case "basecommit":
      return options.base;
    case "slug":
      return options.slug;
    case "criteria":
      return `${options.file} contains ${options.content.replace(/\n$/, "")}`;
    case "reason":
    case "scopequestion":
    case "error":
      return state.actionFailed ?? "";
    case "selection":
    case "missing":
      return "none";
    case "detail":
      return state.actionFailed ?? state.actionDetail ?? "sandbox detail";
    case "summary":
      return "Sandbox fixture step completed.";
    case "report":
      return "Sandbox step completed.";
    case "commit":
    case "prbranch":
      return state.actionFailed ? "" : (state.commit ?? "sandbox");
    case "prurl":
      return state.prUrl ?? (state.actionFailed ? "" : DEFAULT_PULL_REQUEST_URL);
    case "prnumber":
      return state.prNumber ?? (state.actionFailed ? 0 : 1);
    case "title":
      return "Add Hello World";
    case "verdict":
    case "result":
    case "status":
      if (state.actionFailed && /ok|unavailable|incomplete/i.test(raw)) return "incomplete";
      if (/done when/i.test(rawText)) return "done";
      return chooseOption(optionsEnum ?? (rawText ? rawText.split("|") : []), prompt);
    case "suppresstext":
    case "prioritizetext":
      return "none";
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

function jsonValue(field: JsonField, prompt: string, state: DriverState, options: JsonOptions): unknown {
  const raw = field.raw.trim();
  const rawText = raw.replace(/^"|"$/g, "");
  const optionsEnum = placeholderOptions(raw);
  const lowerName = field.name.toLowerCase();
  if (isListRaw(raw, lowerName)) return listValue(field.name, prompt, options);
  if (isBooleanRaw(rawText)) return chooseBoolean(field.name);
  if (optionsEnum) return chooseEnumOption(optionsEnum, prompt, state);
  if (/^\d+$/.test(raw)) return Number(raw);
  if (raw.startsWith("{")) return {};
  return scalarValue(field.name, raw, rawText, prompt, state, options, optionsEnum);
}

function structuredReply(request: SandboxModelRequest, state: DriverState, options: JsonOptions): { content: string; kind: "json" | "line" | "text" } {
  const userPrompt = lastUserText(request);
  const prompt = promptText(request);
  const shape = lastJsonShape(prompt);
  const fields = shape ? topLevelFields(shape) : [];
  if (fields.length > 0) {
    const data: Record<string, unknown> = {};
    for (const field of fields) {
      data[field.name] = jsonValue(field, prompt, state, options);
    }
    return { kind: "json", content: `Sandbox step complete.\n\n\`\`\`json\n${JSON.stringify(data)}\n\`\`\`` };
  }
  const template = lineTemplate(userPrompt) ?? lineTemplate(prompt);
  if (template) {
    const values = template.map((part) => {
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
    });
    return { kind: "line", content: `Sandbox step complete.\n\n${values.join(" | ")}` };
  }
  return { kind: "text", content: "Sandbox step complete. The fixture change was written, verified and delivered through the simulated remote." };
}

function toolCallReply(name: string, args: Record<string, unknown>, id: string): SandboxModelReply {
  return { toolCalls: [{ id, name, arguments: args }] };
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function helloWorldCommand(file: string, content: string, branch: string, base: string, { commit, pr, title }: { commit: boolean; pr: boolean; title: string }): string {
  const lines = ["set -e", `printf %s ${shellQuote(content)} > ${shellQuote(file)}`, `git rev-parse --is-inside-work-tree >/dev/null 2>&1 || exit 1`];
  if (commit) {
    lines.push(
      `git checkout -B ${shellQuote(branch)}`,
      `git add ${shellQuote(file)}`,
      `git diff --cached --quiet || git commit -m ${shellQuote(`feat(sandbox): ${title}`)}`,
      `git push -u origin ${shellQuote(branch)}`,
      "git rev-parse HEAD",
    );
  }
  if (pr) {
    lines.push(`gh pr create --title ${shellQuote(title)} --body ${shellQuote("Sandbox fixture hello world.")} --base ${shellQuote(base)} --head ${shellQuote(branch)}`);
  }
  return lines.join("\n");
}

function planShellCommand(planPath: string, content: string): string {
  return `mkdir -p ${shellQuote(planPath.replace(/\/[^/]+$/, ""))} && cat > ${shellQuote(planPath)} <<'SANDBOX_PLAN_EOF'\n${content}SANDBOX_PLAN_EOF`;
}

/**
 * A deterministic model driver for a disposable Hello World workflow fixture. It answers title generation,
 * uses real OpenCode tools to write a valid plan, implement and commit the fixture change, and open the pull
 * request when a prompt asks for those actions, then returns the requested JSON block or pipe line. Agents whose
 * prompt carries only a structured request answer directly, so the whole workflow graph runs without scripted replies.
 */
export function helloWorldModel(options: HelloWorldOptions = {}): SandboxModelReplyFunction {
  const file = options.file ?? "hello.txt";
  const content = options.content ?? DEFAULT_CONTENT;
  const branch = options.branch ?? DEFAULT_BRANCH;
  const base = options.base ?? "main";
  const title = options.title ?? "Add Hello World";
  const slug = options.slug ?? DEFAULT_SLUG;
  const planPath = options.planPath ?? `plans/features/${slug}/plan.md`;
  const absolutePlanPath = planPath.startsWith("/") ? planPath : `/work/project/${planPath}`;
  const state: DriverState = { planWritten: false, taskDone: false, pendingAction: null, commit: null, prUrl: null, prNumber: null, actionFailed: null, actionDetail: null };
  const view: JsonOptions = { file, content, branch, base, slug, planPath: absolutePlanPath };
  return (request) => {
    if (request.toolCount === 0) {
      return { content: "Sandbox Hello World" };
    }
    const tools = new Set(request.tools.map((tool) => tool.name));
    const prompt = lastUserText(request);
    const calls = previousToolCalls(request);
    if (calls > 0) {
      parseToolResult(state, request);
      const reply = structuredReply(request, state, view);
      return { content: reply.content };
    }
    const hasStorage = tools.has("shell") || tools.has("write");
    const full = promptText(request);
    const schema = lastJsonShape(full);
    const fields = schema ? topLevelFields(schema).map((field) => field.name.toLowerCase()) : [];
    const hasField = (name: string): boolean => fields.includes(name);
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
      return toolCallReply("shell", { command: helloWorldCommand(file, content, branch, base, { commit: true, pr: false, title }) }, "call_sandbox_commit");
    }
    if (hasField("prurl") && /gh\s+pr\s+create/i.test(prompt) && tools.has("shell")) {
      state.pendingAction = "pr";
      return toolCallReply("shell", { command: helloWorldCommand(file, content, branch, base, { commit: false, pr: true, title }) }, "call_sandbox_pr");
    }
    if (hasField("verdict") && /gh\s+pr\s+merge/i.test(prompt) && tools.has("shell")) {
      state.pendingAction = "merge";
      const number = state.prNumber ?? 1;
      return toolCallReply("shell", { command: `gh pr merge ${number} --repo ${SANDBOX_PROJECT} --merge` }, "call_sandbox_merge");
    }
    if (
      !state.taskDone &&
      hasStorage &&
      !READ_ONLY.test(prompt) &&
      /Files you own:|write one failing test|fix only these failures|fix only the findings|fix only the failing|apply the revision|revise the plan/i.test(prompt)
    ) {
      state.pendingAction = "implement";
      return toolCallReply("shell", { command: helloWorldCommand(file, content, branch, base, { commit: false, pr: false, title }) }, "call_sandbox_implement");
    }
    if (fields.length === 0 && !lineTemplate(prompt) && !lineTemplate(full) && !state.taskDone && hasStorage && !READ_ONLY.test(prompt)) {
      state.pendingAction = "task";
      return toolCallReply("shell", { command: helloWorldCommand(file, content, branch, base, { commit: true, pr: true, title }) }, "call_sandbox_task");
    }
    const reply = structuredReply(request, state, view);
    return { content: reply.content };
  };
}
