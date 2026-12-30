import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import tls from "node:tls";
import { z } from "zod";
import { contentText } from "./capture.ts";

/** One model answer the gateway returns for a captured provider request. */
export interface SandboxModelReply {
  content?: string;
  toolCalls?: { id?: string; name: string; arguments: Record<string, unknown> | string }[];
  finishReason?: string;
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number };
}

/** The git push policy of a gateway: whether a push reaches the bare repository or is rejected. */
export type SandboxGitPushPolicy = "accept" | "reject";

/** The pull-request policy of a gateway: whether a PR create succeeds or fails. */
export type SandboxPullRequestPolicy = "accept" | "fail";

export interface SandboxModelRequest {
  index: number;
  path: string;
  model: string;
  stream: boolean;
  requestBytes: number;
  systemChars: number;
  toolCount: number;
  tools: { name: string; description?: string; parameters?: unknown }[];
  messages: { role: string; content: unknown; toolCalls?: { id?: string; name: string; arguments: string }[] }[];
  body: Record<string, unknown>;
}

export type SandboxModelReplyFunction = (request: SandboxModelRequest) => SandboxModelReply;

export interface SandboxGatewayOptions {
  host: string;
  port?: number;
  stateDir: string;
  certDir: string;
  reposDir: string;
  modelReplies?: readonly SandboxModelReply[];
  modelReply?: SandboxModelReplyFunction;
  gitPush?: SandboxGitPushPolicy;
  pullRequest?: SandboxPullRequestPolicy;
}

interface SandboxPullRequest {
  number: number;
  title: string;
  head: string;
  base: string;
  url: string;
}

export interface SandboxGatewayRecord {
  kind: "model" | "git" | "github" | "denied" | "gateway";
  at: string;
  method?: string;
  path?: string;
  host?: string;
  status?: number;
  bytes?: number;
  systemChars?: number;
  toolCount?: number;
  model?: string;
  stream?: boolean;
  replyIndex?: number;
  action?: string;
  repo?: string;
  accepted?: boolean;
  title?: string;
  head?: string;
  base?: string;
  detail?: string;
}

export interface SandboxGatewayModelMetrics {
  requests: number;
  systemChars: number;
  toolCount: number;
  requestBytes: number;
  estimatedTokens: number;
}

export interface SandboxGatewayResult {
  model: SandboxGatewayModelMetrics;
  agentModel: SandboxGatewayModelMetrics;
  records: SandboxGatewayRecord[];
  pullRequests: { number: number; title: string; head: string; base: string; url: string }[];
  gitActions: { action: string; accepted: boolean; repo: string }[];
  denied: number;
}

export interface RunningSandboxGateway {
  host: string;
  port: number;
  url: string;
  certificateAuthority: string;
  close: () => Promise<void>;
  result: () => SandboxGatewayResult;
}

interface HttpTarget {
  host: string;
  path: string;
}

const MODEL_PATH = /(^|\/)chat\/completions$/;
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const JSON_OBJECT_SCHEMA = z.record(z.string(), z.unknown());
const MODEL_LIST_ID = "probe";
const DEFAULT_GITHUB_OWNER = "sandbox";
const DEFAULT_GITHUB_REPO = "project";
const DEFAULT_HEAD_BRANCH = "feature";
const DEFAULT_BASE_BRANCH = "main";
const DEFAULT_PULL_REQUEST_TITLE = "Sandbox pull request";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function parseJsonObject(text: string): Record<string, unknown> | null {
  if (!text) return {};
  try {
    const parsed = JSON_OBJECT_SCHEMA.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function refOf(value: unknown, fallback: string): string {
  if (typeof value === "string") return value;
  return isRecord(value) && typeof value.ref === "string" ? value.ref : fallback;
}

function isSafeHost(host: string): boolean {
  return /^[a-z0-9.-]+$/i.test(host) && host.length <= 253;
}

function stripPort(hostValue: string | undefined): string {
  if (!hostValue) return "";
  const value = hostValue.trim().toLowerCase();
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    return end >= 0 ? value.slice(1, end) : value;
  }
  return value.replace(/:\d+$/, "");
}

function readRequestBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("sandbox gateway request body is too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function writeJson(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
  res.end(text);
}

function writeText(res: http.ServerResponse, status: number, body: string): void {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

class SandboxCertificates {
  readonly dir: string;
  private readonly contexts = new Map<string, tls.SecureContext>();

  constructor(dir: string) {
    this.dir = path.resolve(dir);
    fs.mkdirSync(this.dir, { recursive: true });
    this.ensureAuthority();
  }

  get caFile(): string {
    return path.join(this.dir, "ca.crt");
  }

  private openssl(args: string[]): void {
    execFileSync("openssl", args, { stdio: ["ignore", "ignore", "pipe"], timeout: 30_000 });
  }

  private ensureAuthority(): void {
    const key = path.join(this.dir, "ca.key");
    const cert = this.caFile;
    if (fs.existsSync(key) && fs.existsSync(cert)) return;
    this.openssl(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "30", "-subj", "/CN=Factory Sandbox CA"]);
  }

  contextFor(host: string): tls.SecureContext {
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
      this.openssl(["req", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", csr, "-subj", `/CN=${name}`]);
      this.openssl(["x509", "-req", "-in", csr, "-CA", this.caFile, "-CAkey", path.join(this.dir, "ca.key"), "-CAcreateserial", "-out", cert, "-days", "30", "-extfile", ext]);
    }
    const context = tls.createSecureContext({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) });
    this.contexts.set(name, context);
    return context;
  }
}

function completionChunk(delta: Record<string, unknown>, finish: string | null, usage?: Record<string, number>): string {
  return `data: ${JSON.stringify({
    id: "chatcmpl-sandbox-gateway",
    object: "chat.completion.chunk",
    created: 1,
    model: "sandbox-model",
    choices: [{ index: 0, delta, finish_reason: finish }],
    ...(usage ? { usage } : {}),
  })}\n\n`;
}

interface ReplyToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

function toolCallArguments(value: Record<string, unknown> | string): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function replyToolCallsOf(reply: SandboxModelReply): ReplyToolCall[] {
  return (reply.toolCalls ?? []).map((call, index) => ({
    id: call.id ?? `call_${index + 1}`,
    type: "function",
    function: { name: call.name, arguments: toolCallArguments(call.arguments) },
  }));
}

function replyMessage(content: string, toolCalls: readonly ReplyToolCall[]): { content: string; toolCalls?: ReplyToolCall[] } {
  return { content, ...(toolCalls.length ? { toolCalls: [...toolCalls] } : {}) };
}

function pullRequestResponse(entry: SandboxPullRequest): Record<string, unknown> {
  return { number: entry.number, html_url: entry.url, state: "open", title: entry.title, head: { ref: entry.head }, base: { ref: entry.base } };
}

function usageOf(reply: SandboxModelReply, requestBytes: number): { prompt_tokens: number; completion_tokens: number; total_tokens: number } {
  const promptTokens = reply.usage?.promptTokens ?? Math.ceil(requestBytes / 4);
  const completionRaw = JSON.stringify(reply);
  const completionTokens = reply.usage?.completionTokens ?? Math.ceil(completionRaw.length / 4);
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: reply.usage?.totalTokens ?? promptTokens + completionTokens,
  };
}

class SandboxGateway {
  private readonly options: SandboxGatewayOptions;
  private readonly certs: SandboxCertificates;
  private readonly server: http.Server;
  private readonly inner: http.Server;
  private readonly sockets = new Set<net.Socket>();
  private readonly records: SandboxGatewayRecord[] = [];
  private readonly pullRequests: SandboxPullRequest[] = [];
  private readonly gitActions: { action: string; accepted: boolean; repo: string }[] = [];
  private replyIndex = 0;
  private readonly active = new Set<Promise<void>>();
  private boundPort = 0;
  private closed: Promise<void> | undefined;

  constructor(options: SandboxGatewayOptions) {
    this.options = options;
    this.certs = new SandboxCertificates(options.certDir);
    this.inner = http.createServer((req, res) => {
      this.track(this.handleInner(req, res).catch((error: unknown) => this.fail(res, error)));
    });
    this.inner.on("connection", (socket) => {
      this.sockets.add(socket);
      socket.on("close", () => this.sockets.delete(socket));
    });
    this.server = http.createServer((req, res) => {
      this.track(this.handleProxy(req, res).catch((error: unknown) => this.fail(res, error)));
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

  private track(promise: Promise<void>): void {
    this.active.add(promise);
    void promise.finally(() => this.active.delete(promise));
  }

  private record(entry: Omit<SandboxGatewayRecord, "at">): void {
    this.records.push({ at: new Date().toISOString(), ...entry });
  }

  private fail(res: http.ServerResponse, error: unknown): void {
    if (!res.headersSent) {
      writeJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
    } else {
      res.destroy();
    }
  }

  async listen(): Promise<RunningSandboxGateway> {
    await new Promise<void>((resolve, reject) => {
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
      result: () => this.result(),
    };
  }

  private close(): Promise<void> {
    if (this.closed) return this.closed;
    this.closed = (async () => {
      for (const socket of this.sockets) socket.destroy();
      this.server.closeAllConnections();
      this.inner.closeAllConnections();
      await Promise.allSettled([new Promise<void>((resolve) => this.server.close(() => resolve())), new Promise<void>((resolve) => this.inner.close(() => resolve()))]);
      await Promise.allSettled([...this.active]);
      const result = this.result();
      fs.mkdirSync(this.options.stateDir, { recursive: true });
      fs.writeFileSync(path.join(this.options.stateDir, "gateway.json"), `${JSON.stringify(result, null, 2)}\n`);
    })();
    return this.closed;
  }

  private result(): SandboxGatewayResult {
    const models = this.records.filter((record) => record.kind === "model");
    const agents = models.filter((record) => (record.toolCount ?? 0) > 0);
    const metrics = (list: SandboxGatewayRecord[]): SandboxGatewayModelMetrics => {
      const systemChars = list.reduce((sum, record) => sum + (record.systemChars ?? 0), 0);
      return {
        requests: list.length,
        systemChars,
        toolCount: list.length === 0 ? 0 : list.reduce((sum, record) => sum + (record.toolCount ?? 0), 0),
        requestBytes: list.reduce((sum, record) => sum + (record.bytes ?? 0), 0),
        estimatedTokens: Math.ceil(systemChars / 4),
      };
    };
    return {
      model: metrics(models),
      agentModel: metrics(agents),
      records: [...this.records],
      pullRequests: [...this.pullRequests],
      gitActions: [...this.gitActions],
      denied: this.records.filter((record) => record.kind === "denied").length,
    };
  }

  private targetFromRequest(req: http.IncomingMessage): HttpTarget {
    const rawUrl = req.url ?? "/";
    if (/^https?:\/\//i.test(rawUrl)) {
      const parsed = new URL(rawUrl);
      return { host: parsed.hostname.toLowerCase(), path: `${parsed.pathname}${parsed.search}` };
    }
    return { host: stripPort(req.headers.host), path: rawUrl };
  }

  private async handleProxy(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const target = this.targetFromRequest(req);
    await this.route(req, res, target);
  }

  private async handleInner(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const rawUrl = req.url ?? "/";
    const parsed = new URL(rawUrl, "http://sandbox.invalid");
    await this.route(req, res, { host: stripPort(req.headers.host), path: `${parsed.pathname}${parsed.search}` });
  }

  private async route(req: http.IncomingMessage, res: http.ServerResponse, target: HttpTarget): Promise<void> {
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
    this.record({ kind: "denied", method: req.method, path: target.path, host: target.host || undefined, detail: "external host is not simulated by the sandbox gateway" });
    writeJson(res, 403, { error: `the sandbox gateway does not allow ${target.host || "this host"}` });
  }

  private modelTools(raw: readonly unknown[]): SandboxModelRequest["tools"] {
    const tools: SandboxModelRequest["tools"] = [];
    for (const entry of raw) {
      if (!isRecord(entry)) continue;
      const toolFunction = isRecord(entry.function) ? entry.function : entry;
      if (typeof toolFunction.name !== "string") continue;
      tools.push({
        name: toolFunction.name,
        ...(typeof toolFunction.description === "string" ? { description: toolFunction.description } : {}),
        ...(toolFunction.parameters !== undefined ? { parameters: toolFunction.parameters } : {}),
      });
    }
    return tools;
  }

  private modelMessages(raw: readonly unknown[]): SandboxModelRequest["messages"] {
    const messages: SandboxModelRequest["messages"] = [];
    for (const entry of raw) {
      if (!isRecord(entry)) continue;
      const toolCalls = Array.isArray(entry.tool_calls)
        ? entry.tool_calls.flatMap((call) => {
            if (!isRecord(call) || !isRecord(call.function) || typeof call.function.name !== "string") return [];
            return [
              {
                ...(typeof call.id === "string" ? { id: call.id } : {}),
                name: call.function.name,
                arguments: typeof call.function.arguments === "string" ? call.function.arguments : JSON.stringify(call.function.arguments ?? {}),
              },
            ];
          })
        : [];
      messages.push({
        role: typeof entry.role === "string" ? entry.role : "unknown",
        content: entry.content,
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
      });
    }
    return messages;
  }

  private choiceOf(request: SandboxModelRequest): SandboxModelReply {
    if (this.options.modelReply) return this.options.modelReply(request);
    const replies = this.options.modelReplies ?? [];
    return replies[request.index] ?? { content: "ok" };
  }

  private async handleModel(req: http.IncomingMessage, res: http.ServerResponse, target: HttpTarget): Promise<void> {
    const method = (req.method ?? "GET").toUpperCase();
    const pathname = new URL(target.path, "http://sandbox.invalid").pathname;
    if (method === "GET" && pathname.endsWith("/models")) {
      this.record({ kind: "model", method: "GET", path: target.path, host: target.host || undefined, status: 200, bytes: 0, model: MODEL_LIST_ID });
      writeJson(res, 200, { object: "list", data: [{ id: MODEL_LIST_ID, object: "model", created: 0, owned_by: "stub" }] });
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
    const request: SandboxModelRequest = {
      index,
      path: target.path,
      model: typeof body.model === "string" ? body.model : "",
      stream,
      requestBytes: bodyBuffer.length,
      systemChars,
      toolCount: tools.length,
      tools,
      messages,
      body,
    };
    const reply = this.choiceOf(request);
    this.record({
      kind: "model",
      method: req.method,
      path: target.path,
      host: target.host || undefined,
      status: 200,
      bytes: bodyBuffer.length,
      systemChars,
      toolCount: tools.length,
      model: typeof body.model === "string" ? body.model : undefined,
      stream,
      replyIndex: index,
    });
    const usage = usageOf(reply, bodyBuffer.length);
    const toolCalls = replyToolCallsOf(reply);
    const message = replyMessage(reply.content ?? "", toolCalls);
    const finishReason = reply.finishReason ?? (message.toolCalls?.length ? "tool_calls" : "stop");
    const created = Math.floor(Date.now() / 1000);
    const modelName = typeof body.model === "string" ? body.model : "sandbox-model";
    if (!stream) {
      writeJson(res, 200, {
        id: "chatcmpl-sandbox-gateway",
        object: "chat.completion",
        created,
        model: modelName,
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: message.content,
              ...(message.toolCalls?.length ? { tool_calls: message.toolCalls } : {}),
            },
            finish_reason: finishReason,
          },
        ],
        usage,
      });
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    res.write(completionChunk({ role: "assistant", content: message.content }, null));
    for (const [index, call] of (message.toolCalls ?? []).entries()) {
      res.write(
        completionChunk(
          {
            tool_calls: [
              {
                index,
                id: call.id,
                type: call.type,
                function: call.function,
              },
            ],
          },
          null,
        ),
      );
    }
    res.write(completionChunk({}, finishReason, usage));
    res.write("data: [DONE]\n\n");
    res.end();
  }

  private async handleGit(req: http.IncomingMessage, res: http.ServerResponse, target: HttpTarget): Promise<void> {
    const body = await readRequestBody(req);
    const parsed = new URL(target.path, "http://sandbox.invalid");
    let pathname = parsed.pathname;
    if (pathname.startsWith("/git/")) pathname = pathname.slice("/git".length);
    const gitIndex = pathname.indexOf(".git/");
    const repoName = gitIndex >= 0 ? path.basename(pathname.slice(0, gitIndex)) + ".git" : (pathname.split("/").filter(Boolean)[0] ?? "project.git");
    const rest = gitIndex >= 0 ? pathname.slice(gitIndex + ".git".length) : `/${pathname.split("/").filter(Boolean).slice(1).join("/")}`;
    const query = parsed.search.replace(/^\?/, "");
    const isPush = rest.includes("git-receive-pack") || query.includes("service=git-receive-pack");
    const action = isPush ? "push" : "fetch";
    const repoDir = path.join(this.options.reposDir, repoName);
    if (!fs.existsSync(repoDir)) {
      this.record({ kind: "git", method: req.method, path: target.path, repo: repoName, action, accepted: false, status: 404, detail: `repository ${repoName} is missing` });
      writeText(res, 404, `repository ${repoName} is missing\n`);
      return;
    }
    if (isPush && this.options.gitPush === "reject") {
      this.record({ kind: "git", method: req.method, path: target.path, repo: repoName, action, accepted: false, status: 403, detail: "push rejected by sandbox gateway" });
      this.gitActions.push({ action, accepted: false, repo: repoName });
      writeText(res, 403, "[remote rejected] push rejected by sandbox gateway\n");
      return;
    }
    const env: NodeJS.ProcessEnv = {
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
      ...(typeof req.headers["git-protocol"] === "string" ? { HTTP_GIT_PROTOCOL: req.headers["git-protocol"] } : {}),
    };
    const gitBackend = spawn("git", ["http-backend"], { env, stdio: ["pipe", "pipe", "pipe"] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    gitBackend.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    gitBackend.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    gitBackend.stdin.end(body);
    const code = await new Promise<number | null>((resolve) => {
      gitBackend.once("error", () => resolve(-1));
      gitBackend.once("close", (exitCode) => resolve(exitCode));
    });
    const output = Buffer.concat(stdout);
    if (code !== 0) {
      const reason = Buffer.concat(stderr).toString("utf8").trim() || `git http-backend exited ${code ?? "killed"}`;
      this.record({ kind: "git", method: req.method, path: target.path, repo: repoName, action, accepted: false, status: 500, detail: reason });
      this.gitActions.push({ action, accepted: false, repo: repoName });
      writeText(res, 500, `${reason}\n`);
      return;
    }
    const separator = output.indexOf(Buffer.from("\r\n\r\n"));
    const separatorLength = separator >= 0 ? 4 : 2;
    const headerEnd = separator >= 0 ? separator : output.indexOf(Buffer.from("\n\n"));
    if (headerEnd < 0) {
      this.record({ kind: "git", method: req.method, path: target.path, repo: repoName, action, accepted: false, status: 500, detail: "git http-backend returned no headers" });
      writeText(res, 500, "git http-backend returned no headers\n");
      return;
    }
    const headersText = output.subarray(0, headerEnd).toString("utf8");
    const payload = output.subarray(headerEnd + separatorLength);
    let status = 200;
    const headers: Record<string, string | string[]> = {};
    for (const line of headersText.split(/\r?\n/)) {
      const colon = line.indexOf(":");
      if (colon < 0) continue;
      const name = line.slice(0, colon).trim().toLowerCase();
      const value = line.slice(colon + 1).trim();
      if (name === "status") status = Number.parseInt(value, 10) || 200;
      else headers[name] = value;
    }
    this.record({ kind: "git", method: req.method, path: target.path, repo: repoName, action, accepted: true, status });
    this.gitActions.push({ action, accepted: status < 400, repo: repoName });
    res.writeHead(status, headers);
    res.end(payload);
  }

  private async handleGithub(req: http.IncomingMessage, res: http.ServerResponse, target: HttpTarget): Promise<void> {
    const bodyBuffer = await readRequestBody(req);
    const method = (req.method ?? "GET").toUpperCase();
    const parsed = new URL(target.path, "http://sandbox.invalid");
    const pathname = parsed.pathname.startsWith("/github/") ? parsed.pathname.slice("/github".length) : parsed.pathname;
    const payload = parseJsonObject(bodyBuffer.toString("utf8"));
    if (!payload) {
      writeJson(res, 400, { message: "Invalid JSON request body" });
      return;
    }
    if (pathname === "/user" || pathname === "/user/") {
      this.record({ kind: "github", method, path: pathname, status: 200, detail: "user" });
      writeJson(res, 200, { login: "sandbox-user", id: 1, name: "Sandbox User" });
      return;
    }
    const pullRequestMatch = pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/pulls(?:\/(\d+))?\/?$/);
    if (pullRequestMatch) {
      const [, owner, repo, number] = pullRequestMatch;
      if (method === "POST" && number === undefined) {
        const title = typeof payload.title === "string" ? payload.title : DEFAULT_PULL_REQUEST_TITLE;
        const head = refOf(payload.head, DEFAULT_HEAD_BRANCH);
        const base = refOf(payload.base, DEFAULT_BASE_BRANCH);
        if (this.options.pullRequest === "fail") {
          this.record({ kind: "github", method, path: pathname, status: 422, title, head, base, accepted: false, detail: "pull request rejected by sandbox gateway" });
          writeJson(res, 422, { message: "Sandbox gateway rejected the pull request" });
          return;
        }
        const nextNumber = this.pullRequests.length + 1;
        const url = `https://github.com/${owner ?? DEFAULT_GITHUB_OWNER}/${repo ?? DEFAULT_GITHUB_REPO}/pull/${nextNumber}`;
        const created = { number: nextNumber, title, head, base, url };
        this.pullRequests.push(created);
        this.record({ kind: "github", method, path: pathname, status: 201, title, head, base, accepted: true, action: "pull-request" });
        writeJson(res, 201, pullRequestResponse(created));
        return;
      }
      if (method === "GET" && number !== undefined) {
        const requested = Number.parseInt(number, 10);
        const found = this.pullRequests.find((entry) => entry.number === requested);
        this.record({ kind: "github", method, path: pathname, status: found ? 200 : 404, action: "pull-request-read" });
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
        this.record({ kind: "github", method, path: pathname, status: 200, detail: "actions-runs" });
        writeJson(res, 200, { total_count: 0, workflow_runs: [] });
        return;
      }
      if (pathname.includes("/check-runs")) {
        this.record({ kind: "github", method, path: pathname, status: 200, detail: "check-runs" });
        writeJson(res, 200, { total_count: 0, check_runs: [] });
        return;
      }
      if (pathname.endsWith("/pulls")) {
        this.record({ kind: "github", method, path: pathname, status: 200, action: "pull-request-list" });
        writeJson(res, 200, this.pullRequests);
        return;
      }
      if (method === "GET") {
        this.record({ kind: "github", method, path: pathname, status: 200, detail: "repository" });
        writeJson(res, 200, { full_name: pathname.split("/").slice(2, 4).join("/"), html_url: webbase, default_branch: "main" });
        return;
      }
    }
    if (pathname === "/graphql") {
      this.record({ kind: "github", method, path: pathname, status: 200, detail: "graphql" });
      writeJson(res, 200, { data: {} });
      return;
    }
    this.record({ kind: "github", method, path: pathname, status: 404, detail: "unknown GitHub endpoint" });
    writeJson(res, 404, { message: "Not Found" });
  }

  private handleConnect(req: http.IncomingMessage, clientSocket: net.Socket, head: Buffer): void {
    const address = req.url ?? "";
    const host = stripPort(address).toLowerCase();
    if (!isSafeHost(host)) {
      this.record({ kind: "denied", method: "CONNECT", host, path: address, detail: "invalid CONNECT host" });
      clientSocket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      return;
    }
    clientSocket.on("error", () => undefined);
    try {
      const context = this.certs.contextFor(host);
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) clientSocket.unshift(head);
      const secure = new tls.TLSSocket(clientSocket, { isServer: true, secureContext: context });
      this.sockets.add(secure);
      secure.on("close", () => this.sockets.delete(secure));
      secure.on("error", () => secure.destroy());
      this.inner.emit("connection", secure);
    } catch (error) {
      this.record({ kind: "denied", method: "CONNECT", host, path: address, detail: error instanceof Error ? error.message : String(error) });
      clientSocket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    }
  }
}

export async function startSandboxGateway(options: SandboxGatewayOptions): Promise<RunningSandboxGateway> {
  return new SandboxGateway(options).listen();
}
