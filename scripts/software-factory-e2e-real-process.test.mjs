import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { resolveTarget, SPECS, verifyRealViewer } from "../factory/app/e2e/run.mjs";

const response = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

const viewerFetch = (target, { health = response({ name: "skill-factory-viewer", dataDir: target.dataDir }), projects = [] } = {}, onRequest = () => {}) => async (url) => {
  onRequest(url);
  if (url.endsWith("/health")) {
    return health;
  }
  return response({ projects });
};

test("the E2E target defaults to the real viewer port and real data directory", () => {
  const target = resolveTarget({}, "/home/alice");
  assert.deepEqual(target, { url: "http://127.0.0.1:7340", port: 7340, dataDir: path.resolve("/home/alice", ".skill-factory") });
  assert.deepEqual(resolveTarget({ FACTORY_VIEWER_PORT: "7350", FACTORY_DATA_DIR: "/srv/real-factory" }, "/home/alice"), {
    url: "http://127.0.0.1:7350",
    port: 7350,
    dataDir: path.resolve("/srv/real-factory"),
  });
  assert.equal(resolveTarget({ FACTORY_HOME_DIR: "/home/alice/factory-home" }, "/home/alice").dataDir, path.resolve("/home/alice/factory-home"));
  assert.throws(() => resolveTarget({ FACTORY_VIEWER_PORT: "not-a-port" }, "/home/alice"), /FACTORY_VIEWER_PORT/);
});

test("the real viewer preflight requires the real health identity and an existing registered project", async () => {
  const target = resolveTarget({}, "/home/alice");
  const urls = [];
  const fetchImpl = viewerFetch(target, { projects: [{ id: "marketplace", path: path.join("/home/alice", "marketplace"), exists: true }] }, (url) => urls.push(url));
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
    await assert.rejects(() => verifyRealViewer(target, viewerFetch(target, { health })), pattern, label);
  }
  await assert.rejects(() => verifyRealViewer(target, viewerFetch(target, { projects: [] })), /no existing first registered project/);
  await assert.rejects(
    () => verifyRealViewer(target, viewerFetch(target, { projects: [{ id: "missing", exists: false }] })),
    /no existing first registered project/,
  );
});

test("the browser E2E runner always runs both specs against the real viewer", () => {
  assert.deepEqual(
    SPECS.map((spec) => spec.name),
    ["sessions.cy.js", "opencode.cy.js"],
  );
});
