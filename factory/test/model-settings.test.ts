import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { withEnv } from "./helpers/env.ts";
import { tempDir } from "./helpers/temp.ts";
import { Factory } from "../src/engine.ts";
import { cliModelId } from "../src/cli-backend.ts";
import { DEFAULT_TIER_MODELS } from "../src/models.ts";
import { parseTierModelsEnv, readTierModels, saveTierModels, tierModels } from "../src/model-settings.ts";

function modelsFile(): string {
  return path.join(tempDir("models-"), "models.json");
}

test("a device without a models file keeps the proposed defaults and never throws on a broken one", () => {
  const file = modelsFile();
  withEnv({ FACTORY_TIER_MODELS: undefined }, () => {
    assert.deepEqual(readTierModels(file), {});
    fs.writeFileSync(file, "{ not json");
    assert.deepEqual(readTierModels(file), {}, "a broken file is ignored, not fatal");
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, tiers: { low: "opencode/a", medium: "", high: 3 } }));
    assert.deepEqual(readTierModels(file), { low: "opencode/a" }, "a blank or non-string tier is dropped");
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, tiers: { low: "not a model id", high: "opencode/h" } }));
    assert.deepEqual(readTierModels(file), { high: "opencode/h" });
  });
});

test("FACTORY_TIER_MODELS is parsed and wins over the file", () => {
  const file = modelsFile();
  fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, tiers: { low: "opencode/from-file" } }));
  withEnv({ FACTORY_TIER_MODELS: " low = opencode/from-env , high=opencode/h , unknown=x " }, () => {
    assert.deepEqual(readTierModels(file), { low: "opencode/from-env", high: "opencode/h" });
  });
  assert.deepEqual(parseTierModelsEnv(undefined), {});
  assert.deepEqual(parseTierModelsEnv("low,high=opencode/h,=x"), { high: "opencode/h" }, "an entry without a tier or a value is ignored");
});

test("saving keeps only the known tiers and refuses a bad model id or a body that is not a tier map", () => {
  const file = modelsFile();
  assert.deepEqual(saveTierModels({ low: "opencode/a", high: "ollama-cloud/b:1", unknown: "x" }, file), { low: "opencode/a", high: "ollama-cloud/b:1" });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { schemaVersion: 1, tiers: { low: "opencode/a", high: "ollama-cloud/b:1" } });
  assert.throws(() => saveTierModels({ low: "not a model" }, file), /low is not a model id/);
  assert.throws(() => saveTierModels("low", file), /tiers must be an object/);
  assert.throws(() => saveTierModels([], file), /tiers must be an object/);
  assert.deepEqual(readTierModels(file), { low: "opencode/a", high: "ollama-cloud/b:1" }, "a refused save leaves the file as it was");
});

test("a save merges with the tiers already stored, so one changed tier never drops the others", () => {
  const file = modelsFile();
  saveTierModels({ low: "opencode/a", medium: "opencode/m", high: "opencode/h" }, file);
  saveTierModels({ low: "opencode/a2" }, file);
  assert.deepEqual(readTierModels(file), { low: "opencode/a2", medium: "opencode/m", high: "opencode/h" });
});

test("the tier models are the defaults with the device settings on top", () => {
  const file = modelsFile();
  assert.deepEqual(tierModels(DEFAULT_TIER_MODELS, file), DEFAULT_TIER_MODELS);
  saveTierModels({ medium: "opencode/m" }, file);
  assert.deepEqual(tierModels(DEFAULT_TIER_MODELS, file), { ...DEFAULT_TIER_MODELS, medium: "opencode/m" });
});

test("the CLI model id adds the provider of a Claude alias and leaves another id as it is", () => {
  assert.equal(cliModelId("opencode", "claude-haiku-5-5"), "anthropic/claude-haiku-5-5");
  assert.equal(cliModelId("opencode", "haiku"), "anthropic/claude-haiku-5-5", "the short alias is resolved first");
  assert.equal(cliModelId("opencode", "ollama-cloud/deepseek-v4.1-flash:1017"), "ollama-cloud/deepseek-v4.1-flash:1017");
  assert.equal(cliModelId("claude", "haiku"), "claude-haiku-5-5");
});

test("every start reads the tier models again, so a model saved in the viewer applies without a restart", () => {
  const dir = tempDir("models-run-");
  const file = path.join(dir, "models.json");
  withEnv({ FACTORY_MODELS_FILE: file, FACTORY_TIER_MODELS: undefined }, () => {
    const factory = new Factory(dir, { backend: "delegate" });
    const first = factory.start("status", undefined, { workflow: "olko-project-status" });
    assert.equal(first.run.proposal.tiers.low, "claude-haiku-5-5", "the default when this device set no model");
    saveTierModels({ low: "opencode/a", high: "opencode/h" }, file);
    const second = factory.start("status", undefined, { workflow: "olko-project-status" });
    assert.equal(second.run.proposal.tiers.low, "opencode/a");
    assert.equal(second.run.proposal.tiers.high, "opencode/h");
    assert.equal(second.run.proposal.tiers.medium, "claude-haiku-5-5");
    assert.notEqual(first.run.runId, second.run.runId);
  });
});
