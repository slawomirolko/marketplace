import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { resolveTarget, SPECS, verifyRealViewer } from "../factory/app/e2e/run.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RUNNER = path.join(root, "factory", "app", "e2e", "run.mjs");
const CYPRESS_CONFIG = path.join(root, "factory", "app", "cypress.config.js");

const response = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

test("the E2E target defaults to the real viewer port and real data directory", () => {
  const target = resolveTarget({}, "/home/alice");
  assert.deepEqual(target, { url: "http://127.0.0.1:7340", port: 7340, dataDir: "/home/alice/.skill-factory" });
  assert.deepEqual(resolveTarget({ FACTORY_VIEWER_PORT: "7350", FACTORY_DATA_DIR: "/srv/real-factory" }, "/home/alice"), {
    url: "http://127.0.0.1:7350",
    port: 7350,
    dataDir: "/srv/real-factory",
  });
  assert.equal(resolveTarget({ FACTORY_HOME_DIR: "/home/alice/factory-home" }, "/home/alice").dataDir, "/home/alice/factory-home");
  assert.throws(() => resolveTarget({ FACTORY_VIEWER_PORT: "not-a-port" }, "/home/alice"), /FACTORY_VIEWER_PORT/);
});

test("the real viewer preflight requires the real health identity and an existing registered project", async () => {
  const target = resolveTarget({}, "/home/alice");
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    if (url.endsWith("/health")) {
      return response({ name: "skill-factory-viewer", dataDir: target.dataDir });
    }
    return response({ projects: [{ id: "marketplace", path: "/home/alice/marketplace", exists: true }] });
  };
  const verified = await verifyRealViewer(target, fetchImpl);
  assert.deepEqual(urls, [`${target.url}/health`, `${target.url}/viewer/api/projects`]);
  assert.deepEqual(verified, { health: { name: "skill-factory-viewer", dataDir: target.dataDir }, project: "marketplace" });
});

test("the real viewer preflight rejects a missing viewer without spawning a fallback", async () => {
  const target = resolveTarget({}, "/home/alice");
  const fetchImpl = async () => {
    throw new TypeError("fetch failed");
  };
  await assert.rejects(
    () => verifyRealViewer(target, fetchImpl),
    (error) => {
      assert.match(error.message, /real viewer-server is not running at http:\/\/127\.0\.0\.1:7340/);
      assert.match(error.message, /node factory\/dist\/viewer-server\.mjs/);
      assert.match(error.message, /FACTORY_DATA_DIR=.*\.skill-factory/);
      return true;
    },
  );
});

test("the real viewer preflight rejects another service, data directory or missing project", async () => {
  const target = resolveTarget({}, "/home/alice");
  const cases = [
    {
      label: "non-viewer name",
      health: response({ name: "other-service", dataDir: target.dataDir }),
      pattern: /expected the real viewer-server/,
    },
    {
      label: "temporary data directory",
      health: response({ name: "skill-factory-viewer", dataDir: "/tmp/factory-e2e-home-123" }),
      pattern: /factory-e2e-home-123/,
    },
    {
      label: "health error",
      health: response({ error: "down" }, 503),
      pattern: /GET \/health answered 503/,
    },
  ];
  for (const { label, health, pattern } of cases) {
    await assert.rejects(
      () => verifyRealViewer(target, async (url) => (url.endsWith("/health") ? health : response({ projects: [] }))),
      pattern,
      label,
    );
  }
  const emptyProjects = async (url) => {
    if (url.endsWith("/health")) {
      return response({ name: "skill-factory-viewer", dataDir: target.dataDir });
    }
    return response({ projects: [] });
  };
  await assert.rejects(() => verifyRealViewer(target, emptyProjects), /no existing first registered project/);
  const missingProjects = async (url) => {
    if (url.endsWith("/health")) {
      return response({ name: "skill-factory-viewer", dataDir: target.dataDir });
    }
    return response({ projects: [{ id: "missing", exists: false }] });
  };
  await assert.rejects(() => verifyRealViewer(target, missingProjects), /no existing first registered project/);
});

test("the browser E2E runner always runs both specs against the real viewer and never seeds a project", () => {
  assert.deepEqual(
    SPECS.map((spec) => spec.name),
    ["sessions.cy.js", "opencode.cy.js"],
  );
  const runner = fs.readFileSync(RUNNER, "utf8");
  assert.match(runner, /DEFAULT_VIEWER_PORT = 7340/);
  assert.match(runner, /FACTORY_VIEWER_PORT/);
  assert.match(runner, /FACTORY_DATA_DIR/);
  assert.match(runner, /skill-factory-viewer/);
  assert.match(runner, /verifyRealViewer/);
  assert.doesNotMatch(runner, /FACTORY_E2E_PROJECT/);
  assert.doesNotMatch(runner, /e2e-project/);
  assert.doesNotMatch(runner, /mkdtempSync/);
  assert.doesNotMatch(runner, /factory-e2e-home-/);
  assert.doesNotMatch(runner, /status:\s*"skipped"/);
  assert.doesNotMatch(runner, /firstFreePort/);
  const config = fs.readFileSync(CYPRESS_CONFIG, "utf8");
  assert.match(config, /7340/);
  assert.doesNotMatch(config, /7395/);
});
