/**
 * The live run stream of the viewer: GET /viewer/api/runs/<id>/stream answers as text/event-stream, delivers a
 * step event while the run is still live, and closes once the run reaches a terminal status. A real HTTP server
 * serves viewerHandler; the CLI executor blocks on a gate so no model and no network are touched.
 */
import "./helpers/isolated-home.ts";
import "./helpers/no-turn-delay.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import { until } from "./helpers/poll.ts";
import { tempDir } from "./helpers/temp.ts";

const factoryDir = path.join(import.meta.dirname, "..");

/** A copy of config/factory.yaml without the top-level `section` and its indented lines (the supervisor would run after the test's run ends). */
function configWithout(section: string): string {
  const config = path.join(tempDir("factory-run-stream-config-"), "factory.yaml");
  const lines = fs.readFileSync(path.join(factoryDir, "config", "factory.yaml"), "utf8").split(/\r?\n/);
  const start = lines.indexOf(`${section}:`);
  assert.ok(start >= 0, `config/factory.yaml has a ${section} section`);
  const next = lines.findIndex((line, index) => index > start && /^\S/.test(line));
  fs.writeFileSync(config, [...lines.slice(0, start), ...(next < 0 ? [] : lines.slice(next))].join("\n"));
  return config;
}

const configFile = configWithout("supervisor");
process.env.FACTORY_CONFIG = configFile;

const workflows = tempDir("factory-run-stream-workflows-");
fs.writeFileSync(
  path.join(workflows, "stream.yaml"),
  `
name: stream
version: 1.0.0
roles: { worker: low }
entry: work
nodes:
  - id: work
    kind: llm
    role: worker
    prompt: "Work."
edges:
  - { from: work, to: END }
`,
);
process.env.FACTORY_WORKFLOWS_DIR = workflows;

const { Factory } = await import("../src/engine.ts");
const { viewerHandler } = await import("../src/viewer-routes.ts");

/** Opens the stream of one run and resolves with the live response. */
function openStream(port: number, runId: string): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: `/viewer/api/runs/${runId}/stream`, headers: { host: `127.0.0.1:${port}`, accept: "text/event-stream" } }, resolve).on("error", reject);
  });
}

test("streams node_started before the run ends", async () => {
  const dataDir = tempDir("factory-run-stream-data-");
  const gate = Promise.withResolvers<void>();
  const executor = async () => {
    await gate.promise;
    return { ok: true, text: "done", usageByModel: [] };
  };
  const factory = new Factory(dataDir, { backend: "cli", cli: "claude", executors: { claude: executor } });

  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const handle = viewerHandler({ viewerDir: factoryDir, dataDir, factoryDir, configFile, allowedHosts: new Set([`127.0.0.1:${port}`]), factory, serveStatic: false });
  server.on("request", (req, res) => {
    if (!handle(req, res)) {
      res.writeHead(404, { "content-type": "text/plain" }).end("not found");
    }
  });

  const { run } = factory.start("stream goal", undefined, { workflow: "stream" });
  try {
    const response = await openStream(port, run.runId);
    assert.equal(response.statusCode, 200, `the stream answers 200, got ${response.statusCode}`);
    assert.match(String(response.headers["content-type"]), /^text\/event-stream/, "the run stream is an event stream, not a JSON body");

    let text = "";
    let statusAtNodeStarted: string | null = null;
    let closed = false;
    const live = new Promise<void>((resolve) => {
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        text += chunk;
        if (statusAtNodeStarted === null && text.includes("node_started")) {
          statusAtNodeStarted = factory.get(run.runId).status;
          resolve();
        }
      });
    });
    const ended = new Promise<void>((resolve) => response.on("end", () => {
      closed = true;
      resolve();
    }));

    factory.confirm(run.runId);

    const first = await Promise.race([live.then(() => "streamed" as const), ended.then(() => "closed" as const)]);
    assert.equal(first, "streamed", `node_started never arrived before the stream closed: ${text}`);
    assert.equal(statusAtNodeStarted, "running", "the step event arrives while the run is still live");
    assert.match(text, /node_started/);
    assert.match(text, /stream\/work/, "the event names the running step");

    gate.resolve();
    await until(() => closed, "the stream to close after the run ended");
    assert.equal(factory.get(run.runId).status, "done");
  } finally {
    gate.resolve();
    factory.cancel(run.runId);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
