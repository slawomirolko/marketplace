import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const FACTORY_DIR = path.resolve(import.meta.dirname, "..");
const APP_DIR = path.join(FACTORY_DIR, "app");
const WORKFLOWS_DIR = path.join(FACTORY_DIR, "workflows");

const workflow = (name: string): string => fs.readFileSync(path.join(WORKFLOWS_DIR, `${name}.yaml`), "utf8");

test("the verify matrix makes the browser E2E mandatory for viewer changes", () => {
  const verify = workflow("olko-software-factory-feature-verify");
  assert.match(verify, /test:e2e/, "the verify matrix names the browser E2E command");
  assert.match(verify, /factory\/app\/src/, "the verify matrix names the viewer source paths that trigger it");
  assert.match(verify, /browser E2E/, "the workflow description says the browser E2E is mandatory");
});

test("delivery publishes the browser E2E screenshots to the pull request", () => {
  const deliver = workflow("olko-software-factory-feature-deliver");
  assert.match(deliver, /e2e:publish/, "delivery names the publish command");
  assert.match(deliver, /gh pr comment/, "delivery posts the screenshots as a pull request comment");
  assert.match(deliver, /screenshot comment/, "delivery treats the screenshot comment as part of the delivery");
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
