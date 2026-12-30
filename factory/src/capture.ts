import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

/** The project inputs one analysis stage mirrors and the environment fingerprint hashes, relative to the project. */
const MIRROR_INPUTS = ["AGENTS.md", "opencode.json", ".opencode/agents", ".opencode/memory", ".agents/skills"] as const;

/** One mirrored input file with the project-relative path the fingerprint and `changedFiles` report. */
export interface MirrorFile {
  path: string;
  file: string;
}

const relativePath = (root: string, file: string): string => path.relative(root, file).split(path.sep).join("/");

function filesUnder(root: string, file: string): MirrorFile[] {
  if (!fs.existsSync(file)) return [];
  const stat = fs.lstatSync(file);
  if (stat.isSymbolicLink()) return [{ path: relativePath(root, file), file }];
  if (stat.isFile()) return [{ path: relativePath(root, file), file }];
  return fs
    .readdirSync(file)
    .flatMap((name) => filesUnder(root, path.join(file, name)))
    .sort((left, right) => left.path.localeCompare(right.path));
}

/** The mirrored inputs the project has: `AGENTS.md`, `opencode.json`, `.opencode/agents`, `.opencode/memory` and `.agents/skills`. */
export function mirrorInputs(projectDir: string): string[] {
  const root = path.resolve(projectDir);
  return MIRROR_INPUTS.filter((relative) => fs.existsSync(path.join(root, relative)));
}

/** Every file behind `mirrorInputs`, in path order, so the fingerprint and `changedFiles` read one list. */
export function mirrorFiles(projectDir: string): MirrorFile[] {
  const root = path.resolve(projectDir);
  return mirrorInputs(root)
    .flatMap((relative) => filesUnder(root, path.join(root, relative)))
    .sort((left, right) => left.path.localeCompare(right.path));
}

/** Copies the mirrored inputs of a project into a stage mirror, keeping their project-relative paths. */
export function mirrorProject(projectDir: string, mirrorDir: string): void {
  const root = path.resolve(projectDir);
  for (const relative of mirrorInputs(root)) {
    const target = path.join(mirrorDir, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(path.join(root, relative), target, { recursive: true });
  }
}

export interface OpenCodeBinary {
  path: string;
  executable: boolean;
}

function executable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The installed OpenCode: `OPENCODE_BIN`, then `PATH`, then the documented `~/.opencode/bin/opencode`. */
export function openCodeBinary(): OpenCodeBinary {
  const configured = process.env.OPENCODE_BIN;
  if (configured) return { path: configured, executable: executable(configured) };
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, "opencode");
    if (executable(candidate)) return { path: candidate, executable: true };
  }
  const installed = path.join(os.homedir(), ".opencode", "bin", "opencode");
  return { path: installed, executable: executable(installed) };
}

/** The `opencode --version` line, or `opencode: absent` when the binary is missing or does not answer. */
export function openCodeVersion(): string {
  const binary = openCodeBinary();
  if (!binary.executable) return "opencode: absent";
  try {
    const version = execFileSync(binary.path, ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 20_000 }).trim();
    return version || "opencode: absent";
  } catch {
    return "opencode: absent";
  }
}

export interface RecordedRequest {
  method: string | undefined;
  url: string | undefined;
  body: string;
}

/** What one captured completion request holds: the system message the prefix costs, the tools and the raw body. */
export interface CapturedRequest {
  systemChars: number;
  toolCount: number;
  requestBytes: number;
}

export interface CaptureStub {
  port: number;
  requests: RecordedRequest[];
  close: () => Promise<void>;
}

interface ChatRequest {
  messages?: { role?: string; content?: unknown }[];
  tools?: unknown[];
}

export const contentText = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => (typeof part === "string" ? part : String((part as { text?: unknown } | null)?.text ?? ""))).join("\n");
};

const completionChunk = (delta: Record<string, unknown>, finish: string | null, usage?: Record<string, number>): string =>
  `data: ${JSON.stringify({
    id: "chatcmpl-capture-stub",
    object: "chat.completion.chunk",
    created: 1,
    model: "probe",
    choices: [{ index: 0, delta, finish_reason: finish }],
    ...(usage ? { usage } : {}),
  })}\n\n`;

/**
 * The local OpenAI-compatible capture stub: it records every request body and answers the chat completion with one
 * streamed turn, because OpenCode ends a run whose stream carries no `finish_reason`.
 */
export function startCaptureStub(): Promise<CaptureStub> {
  const requests: RecordedRequest[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      requests.push({ method: request.method, url: request.url, body: Buffer.concat(chunks).toString("utf8") });
      if (request.method === "GET" && request.url?.includes("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ object: "list", data: [{ id: "probe", object: "model", created: 0, owned_by: "stub" }] }));
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      response.write(completionChunk({ role: "assistant", content: "" }, null));
      response.write(completionChunk({ content: "pong" }, null));
      response.write(completionChunk({}, "stop", { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }));
      response.write("data: [DONE]\n\n");
      response.end();
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve({
        port: (server.address() as AddressInfo).port,
        requests,
        close: () => new Promise<void>((closed) => server.close(() => closed())),
      });
    });
  });
}

/** The last captured request that carries tool schemas, with the system message length, the tool count and the body size. */
export function capturedRequest(requests: readonly RecordedRequest[]): CapturedRequest | null {
  const measured: { request: RecordedRequest; parsed: ChatRequest }[] = [];
  for (const request of requests) {
    let parsed: ChatRequest;
    try {
      parsed = JSON.parse(request.body) as ChatRequest;
    } catch {
      continue;
    }
    if (Array.isArray(parsed.tools) && parsed.tools.length > 0) measured.push({ request, parsed });
  }
  const last = measured.at(-1);
  if (!last) return null;
  const system = last.parsed.messages?.find((message) => message.role === "system")?.content;
  return {
    systemChars: contentText(system).length,
    toolCount: last.parsed.tools?.length ?? 0,
    requestBytes: Buffer.byteLength(last.request.body, "utf8"),
  };
}

/** The log line that reports a configured MCP server failed to start, or null when the run started them. */
export function mcpStartFailure(log: string): string | null {
  for (const line of log.split(/\r?\n/)) {
    if (/mcp/i.test(line) && /fail/i.test(line)) return line.trim();
  }
  return null;
}

/** Writes the `stub` provider that points the mirror OpenCode at the capture stub of this stage. */
export function writeStubProvider(mirrorDir: string, port: number): void {
  const file = path.join(mirrorDir, "opencode.json");
  let config: Record<string, unknown> = {};
  if (fs.existsSync(file)) config = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  config.provider = {
    stub: {
      npm: "@ai-sdk/openai-compatible",
      name: "Capture stub",
      options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "capture-stub" },
      models: { probe: { name: "probe" } },
    },
  };
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
}
