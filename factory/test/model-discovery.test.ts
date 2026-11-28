import assert from "node:assert/strict";
import test from "node:test";
import { availableModels, clearModelCache } from "../src/model-discovery.ts";
import type { ModelExec } from "../src/model-discovery.ts";

function stubExec(code: number | null, stdout: string): { exec: ModelExec; calls: () => number } {
  let calls = 0;
  return {
    calls: () => calls,
    exec: async () => {
      calls += 1;
      return { code, stdout };
    },
  };
}

test("the opencode model list is trimmed, deduplicated and sorted", async () => {
  clearModelCache();
  const stub = stubExec(0, "ollama-cloud/b\nopencode/a\n\nollama-cloud/b\n");
  assert.deepEqual(await availableModels("opencode", stub.exec), ["ollama-cloud/b", "opencode/a"]);
  assert.equal(stub.calls(), 1);
});

test("a CLI that cannot list its models answers null, never an empty list", async () => {
  clearModelCache();
  const failing = stubExec(1, "");
  assert.equal(await availableModels("opencode", failing.exec), null);
  assert.equal(failing.calls(), 1);
  assert.equal(await availableModels("claude", failing.exec), null, "the claude CLI has no discovery");
  assert.equal(await availableModels("other", failing.exec), null);
  assert.equal(failing.calls(), 1, "only opencode starts a command");
});

test("a listed model set is reused for a while and asked again after the cache is cleared", async () => {
  clearModelCache();
  const stub = stubExec(0, "opencode/a\n");
  await availableModels("opencode", stub.exec);
  await availableModels("opencode", stub.exec);
  assert.equal(stub.calls(), 1);
  clearModelCache();
  await availableModels("opencode", stub.exec);
  assert.equal(stub.calls(), 2);
});
