/** The MCP tool descriptions promise only what the factory does. */
import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { capturedErrors } from "./helpers/console.ts";
import { tempDir } from "./helpers/temp.ts";
import { Factory } from "../src/engine.ts";
import { createFactoryTools } from "../src/tools.ts";

async function toolDescription(name: string): Promise<string> {
  const factory = new Factory(tempDir("factory-tools-"), { backend: "delegate" });
  const server = createFactoryTools(factory, "http://127.0.0.1:7340").buildServer();
  const client = new Client({ name: "tools-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    const { tools } = await client.listTools();
    return tools.find((tool) => tool.name === name)?.description ?? "";
  } finally {
    await client.close();
    await server.close();
  }
}

test("factory_submit asks for the token numbers instead of promising to read them from the child session", async () => {
  const description = await toolDescription("factory_submit");
  assert.doesNotMatch(description, /reads the exact token usage/);
  assert.match(description, /token numbers/);
});

test("factory_start names no workflow itself and lists the inputs each workflow YAML declares", async () => {
  const description = await toolDescription("factory_start");
  const [generic = "", ...perWorkflow] = description.split("\nInputs by workflow:\n");
  assert.doesNotMatch(generic, /olko-/);
  assert.match(perWorkflow.join(""), /^- olko-review: repo, owner\/name, and pr, the PR number/m);
  assert.match(perWorkflow.join(""), /^- olko-marketplace-skill-sync: project, the absolute path of the local project/m);
  assert.match(perWorkflow.join(""), /^- olko-claude-sync: target and targetName/m);
});

test("factory_start accepts the feature request and slug of the feature workflow", async () => {
  const factory = new Factory(tempDir("factory-tools-"), { backend: "delegate" });
  const server = createFactoryTools(factory, "http://127.0.0.1:7340").buildServer();
  const client = new Client({ name: "tools-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    const result = await client.callTool({ name: "factory_start", arguments: { goal: "Add JSON output", workflow: "olko-software-factory-feature", input: { feature: "Add JSON output to the validator", slug: "validate-workflows-json" } } });
    assert.notEqual(result.isError, true);
    const runId = JSON.parse(String((result.content as { text?: string }[])[0]?.text)).runId as string;
    const run = factory.get(runId);
    assert.equal(run.input?.feature, "Add JSON output to the validator");
    assert.equal(run.input?.slug, "validate-workflows-json");
  } finally {
    await client.close();
    await server.close();
  }
});

test("a tool call that fails is counted in the metrics and logged with the tool name", async () => {
  const factory = new Factory(tempDir("factory-tools-"), { backend: "delegate" });
  const tools = createFactoryTools(factory, "http://127.0.0.1:7340");
  const server = tools.buildServer();
  const client = new Client({ name: "tools-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  let lines: string[];
  try {
    lines = await capturedErrors(async () => {
      const result = await client.callTool({ name: "factory_cancel", arguments: { runId: "r-missing" } });
      assert.equal(result.isError, true);
    });
  } finally {
    await client.close();
    await server.close();
  }
  assert.equal(tools.metrics().failedCalls, 1);
  assert.deepEqual(lines.filter((line) => line.includes("factory_cancel")), ["tool factory_cancel failed: unknown runId r-missing"]);
});

test("factory_confirm refuses a CLI run whose tier model the CLI does not list", async () => {
  const factory = new Factory(tempDir("factory-tools-"), { backend: "delegate", executors: { opencode: (async () => ({ ok: true, text: "{}", turns: 1 })) as never } });
  const server = createFactoryTools(factory, "http://127.0.0.1:7340", { listModels: async () => ["opencode/a"] }).buildServer();
  const client = new Client({ name: "tools-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    const { run } = factory.start("status", undefined, { workflow: "olko-project-status" });
    const refused = await client.callTool({ name: "factory_confirm", arguments: { runId: run.runId, overrides: { backend: { kind: "cli", cli: "opencode" }, tierModels: { low: "opencode/not-listed" } } } });
    assert.equal(refused.isError, true);
    assert.match(JSON.stringify(refused.content), /opencode\/not-listed/);
    assert.equal(factory.get(run.runId).status, "needs_confirmation", "the run is not started");

    const accepted = await client.callTool({ name: "factory_confirm", arguments: { runId: run.runId, overrides: { backend: { kind: "cli", cli: "opencode" }, tierModels: { low: "opencode/a" } } } });
    assert.notEqual(accepted.isError, true);
  } finally {
    await client.close();
    await server.close();
  }
});
