import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

/**
 * Pins the browser E2E gate without a browser: the verify matrix must make the gate mandatory for viewer changes,
 * delivery must publish the screenshot comment, and the gate and publish scripts must exist.
 */

const FACTORY_DIR = path.resolve(import.meta.dirname, "..");
const WORKFLOWS_DIR = path.join(FACTORY_DIR, "workflows");

function workflow(name: string): string {
  return fs.readFileSync(path.join(WORKFLOWS_DIR, `${name}.yaml`), "utf8");
}

test("the verify matrix makes the browser E2E mandatory for viewer changes", () => {
  const verify = workflow("olko-software-factory-feature-verify");
  assert.match(verify, /test:e2e/, "the verify matrix names the browser E2E command");
  assert.match(verify, /factory\/app\/src/, "the verify matrix names the viewer source paths that trigger it");
  assert.match(verify, /factory\/app\/dist/, "the verify matrix names the built viewer paths that trigger it");
  assert.match(verify, /olko-react-implementer/, "the verify matrix names the owner of a browser E2E failure");
  assert.match(verify, /browser E2E/, "the workflow description says the browser E2E is mandatory");
});

test("delivery publishes the browser E2E screenshots to the pull request", () => {
  const deliver = workflow("olko-software-factory-feature-deliver");
  assert.match(deliver, /e2e:publish/, "delivery names the publish command");
  assert.ok(/gh pr comment|publish-shots/.test(deliver), "delivery posts the screenshots with gh pr comment or publish-shots");
  assert.match(deliver, /--pr/, "delivery passes the pull request number");
  assert.match(deliver, /screenshot comment/, "delivery treats the screenshot comment as part of the delivery");
});

test("the sessions browser E2E script exists and captures screenshots", () => {
  const script = path.join(FACTORY_DIR, "app", "e2e", "sessions.e2e.mjs");
  assert.ok(fs.existsSync(script), `${script} exists`);
  assert.match(fs.readFileSync(script, "utf8"), /Page\.captureScreenshot/, "the script captures screenshots over CDP");
});

test("the viewer app exposes the browser E2E scripts", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(FACTORY_DIR, "app", "package.json"), "utf8")) as {
    scripts?: Record<string, string>;
  };
  assert.equal(pkg.scripts?.["test:e2e"], "node e2e/sessions.e2e.mjs");
  assert.equal(pkg.scripts?.["e2e:publish"], "node e2e/publish-shots.mjs");
});
