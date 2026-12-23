import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const FACTORY_DIR = path.resolve(import.meta.dirname, "..");
const APP_DIR = path.join(FACTORY_DIR, "app");
const WORKFLOWS_DIR = path.join(FACTORY_DIR, "workflows");

const workflow = (name: string): string => fs.readFileSync(path.join(WORKFLOWS_DIR, `${name}.yaml`), "utf8");

test("the verify matrix makes the browser E2E mandatory against the real viewer", () => {
  const verify = workflow("olko-software-factory-feature-verify");
  assert.match(verify, /test:e2e/, "the verify matrix names the browser E2E command");
  assert.match(verify, /factory\/app\/src/, "the verify matrix names the viewer source paths that trigger it");
  assert.match(verify, /factory\/app\/dist/, "the verify matrix names the viewer dist paths that trigger it");
  assert.match(verify, /factory\/app\/e2e/, "the verify matrix names the e2e runner paths that trigger it");
  assert.match(verify, /factory\/app\/cypress/, "the verify matrix names the cypress spec paths that trigger it");
  assert.match(verify, /browser E2E/i, "the workflow description says the browser E2E is mandatory");
  assert.match(verify, /real (running )?viewer/i, "the verify matrix names the real viewer process");
  assert.match(verify, /7340/, "the verify matrix names the real viewer port");
  assert.match(verify, /FACTORY_DATA_DIR/, "the verify matrix names the real data dir override");
  assert.match(verify, /\.skill-factory/, "the verify matrix names the real data dir default");
  assert.match(verify, /not a skip|never a skip/i, "a missing real viewer is a failure, not a skip");
  assert.doesNotMatch(verify, /starts the built viewer/, "the gate never spawns its own viewer");
  assert.doesNotMatch(verify, /FACTORY_E2E_PROJECT/);
});

test("the browser E2E runner targets the real viewer and never seeds a synthetic project", () => {
  const runner = fs.readFileSync(path.join(APP_DIR, "e2e", "run.mjs"), "utf8");
  assert.match(runner, /7340/);
  assert.match(runner, /FACTORY_VIEWER_PORT/);
  assert.match(runner, /FACTORY_DATA_DIR/);
  assert.match(runner, /skill-factory-viewer/);
  assert.doesNotMatch(runner, /FACTORY_E2E_PROJECT/);
  assert.doesNotMatch(runner, /e2e-project/);
  assert.doesNotMatch(runner, /mkdtempSync/);
  assert.doesNotMatch(runner, /status:\s*"skipped"/);
  const config = fs.readFileSync(path.join(APP_DIR, "cypress.config.js"), "utf8");
  assert.match(config, /7340/);
  assert.doesNotMatch(config, /7395/);
});

test("delivery publishes the fresh real-process browser E2E screenshots to the pull request", () => {
  const deliver = workflow("olko-software-factory-feature-deliver");
  assert.match(deliver, /e2e:publish/, "delivery names the publish command");
  assert.match(deliver, /gh pr comment/, "delivery posts the screenshots as a pull request comment");
  assert.match(deliver, /screenshot comment/, "delivery treats the screenshot comment as part of the delivery");
  assert.match(deliver, /cd factory && pnpm --dir app test:e2e/, "delivery runs the real-process browser E2E");
  assert.match(deliver, /7340/, "delivery names the real viewer port");
  assert.match(deliver, /\.skill-factory|FACTORY_DATA_DIR/, "delivery names the real data dir");
  assert.match(deliver, /real (running )?viewer/i, "delivery names the real viewer process");
  assert.doesNotMatch(deliver, /FACTORY_E2E_PROJECT/);
  assert.doesNotMatch(deliver, /id:\s*["']?e2e-project|seedProject/);
});

test("the browser E2E gate is a Cypress config and spec", () => {
  assert.ok(fs.existsSync(path.join(APP_DIR, "cypress.config.js")), "the Cypress config exists");
  assert.ok(fs.existsSync(path.join(APP_DIR, "cypress", "e2e", "sessions.cy.js")), "the Cypress sessions spec exists");
  assert.ok(fs.existsSync(path.join(APP_DIR, "e2e", "run.mjs")), "the Cypress runner exists");
  assert.ok(!fs.existsSync(path.join(APP_DIR, "e2e", "sessions.e2e.mjs")), "the hand-rolled browser driver is gone");
});

test("the viewer app exposes the Cypress E2E scripts", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(APP_DIR, "package.json"), "utf8")) as {
    scripts?: Record<string, string>;
  };
  assert.equal(pkg.scripts?.["test:e2e"], "node e2e/run.mjs");
  assert.equal(pkg.scripts?.["e2e:publish"], "node e2e/publish-shots.mjs");
});
