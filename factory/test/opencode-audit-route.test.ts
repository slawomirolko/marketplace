import "./helpers/isolated-home.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ALLOWED_HOST, ALLOWED_HOSTS, callerFor } from "./helpers/data-api.ts";
import { tempDir } from "./helpers/temp.ts";

const home = tempDir("factory-opencode-audit-route-home-");
process.env.FACTORY_HOME_DIR = home;

const { apiMiddleware, createDataApi } = await import("../src/viewer-data.ts");
const { projectsAction } = await import("../src/projects.ts");

const factoryDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const configFile = path.join(factoryDir, "config", "factory.yaml");
const PROJECT_ID = "audit-project";
const PROJECT_DIR = path.resolve(tempDir("factory-opencode-audit-route-project-"));
const SELECTED_WORKFLOW = "olko-review";
const DONE_RUN = "r-aaaaaaaa";
const RUNNING_RUN = "r-bbbbbbbb";
const DONE_COMPARISON = { beforeTokens: 1000, afterTokens: 800, savedTokens: 200, savedPercent: 20, improved: true };
const RUNNING_COMPARISON = { beforeTokens: 1000, afterTokens: 999, savedTokens: 1, savedPercent: 0, improved: true };
const UPSTREAM = "Send agents/opencode/olko-review.md to olko-marketplace-upstream; skills/software-factory/olko-review stays project-local.";

fs.mkdirSync(path.join(PROJECT_DIR, ".opencode", "agents"), { recursive: true });
fs.mkdirSync(path.join(PROJECT_DIR, ".agents", "skills", "olko-review"), { recursive: true });
fs.writeFileSync(path.join(PROJECT_DIR, "AGENTS.md"), `# Project rules\n\n${"a".repeat(120)}\n`);
fs.writeFileSync(path.join(PROJECT_DIR, "opencode.json"), `${JSON.stringify({ mcp: { docs: { type: "remote", url: "https://example.com/mcp" } } }, null, 2)}\n`);
fs.writeFileSync(path.join(PROJECT_DIR, ".opencode", "agents", "olko-review.md"), ["---", "description: Reviews plans.", "permission:", "  skill:", '    "*": deny', "---", "", "review body", ""].join("\n"));
fs.writeFileSync(path.join(PROJECT_DIR, ".agents", "skills", "olko-review", "SKILL.md"), ["---", "name: olko-review", "description: Reviews a plan.", "---", "", "skill body", ""].join("\n"));
projectsAction({ action: "add", path: PROJECT_DIR, id: PROJECT_ID });

function writeRun(runId: string, status: string, at: string, comparison: typeof DONE_COMPARISON): void {
  const runsDir = path.join(dataDir, "runs");
  fs.mkdirSync(runsDir, { recursive: true });
  const run = {
    runId,
    goal: `Optimize ${PROJECT_ID} for OpenCode`,
    workflow: "olko-opencode-cache-optimizer",
    input: { projectId: PROJECT_ID, project: PROJECT_DIR, workflow: SELECTED_WORKFLOW },
    status,
    events: [{ type: "run_started", at }],
    state: {
      compare: comparison,
      "measure-before": { blocks: [], findings: [], total: comparison.beforeTokens, unmeasured: [] },
      "measure-after": { blocks: [], findings: [], total: comparison.afterTokens, unmeasured: [] },
      report: { report: { summary: "smaller", edits: ["AGENTS.md"], revert: "git checkout -- AGENTS.md", upstream: UPSTREAM } },
    },
  };
  fs.writeFileSync(path.join(runsDir, `${runId}.json`), JSON.stringify(run));
}

const dataDir = tempDir("factory-opencode-audit-route-data-");
writeRun(DONE_RUN, "done", "2026-01-01T00:00:00.000Z", DONE_COMPARISON);
writeRun(RUNNING_RUN, "running", "2026-02-01T00:00:00.000Z", RUNNING_COMPARISON);

const data = createDataApi({ factoryDir, dataDir, configFile, demo: false, listModels: async () => null });
const call = callerFor(apiMiddleware(data, ALLOWED_HOSTS));
const viewerHeaders = { host: ALLOWED_HOST };

test("the audit route names an unregistered project in a 400", async () => {
  const response = await call("GET", "/api/opencode-audit?projectId=no-such-project&workflow=olko-review", { headers: viewerHeaders });

  assert.equal(response.status, 400, JSON.stringify(response.body));
  assert.match(String((response.body as { error: string }).error), /no-such-project/);
});

test("a workflow outside the installed set is a 400", async () => {
  const response = await call("GET", `/api/opencode-audit?projectId=${PROJECT_ID}&workflow=no-such-workflow`, { headers: viewerHeaders });

  assert.equal(response.status, 400, JSON.stringify(response.body));
  assert.match(String((response.body as { error: string }).error), /no-such-workflow/);
});

test("the route carries the comparison of the last finished optimizer run and ignores an unfinished one", async () => {
  const response = await call("GET", `/api/opencode-audit?projectId=${PROJECT_ID}&workflow=${SELECTED_WORKFLOW}`, { headers: viewerHeaders });

  assert.equal(response.status, 200, JSON.stringify(response.body));
  const body = response.body as {
    blocks: unknown[];
    findings: unknown[];
    total: number;
    unmeasured: string[];
    comparison: typeof DONE_COMPARISON;
    runId: string;
    upstream: string;
  };
  assert.ok(Array.isArray(body.blocks) && body.blocks.length > 0, "the live audit lists its blocks");
  assert.ok(Array.isArray(body.findings), "the live audit lists its findings");
  assert.equal(typeof body.total, "number", "the live audit reports its estimated total");
  assert.ok(Array.isArray(body.unmeasured), "the live audit names what it cannot measure");
  assert.deepEqual(body.comparison, DONE_COMPARISON);
  assert.equal(body.runId, DONE_RUN, "the newer unfinished run is ignored");
  assert.equal(body.upstream, UPSTREAM);
});

test("a foreign host is a 403", async () => {
  const response = await call("GET", `/api/opencode-audit?projectId=${PROJECT_ID}&workflow=${SELECTED_WORKFLOW}`, { headers: { host: "example.com" } });

  assert.equal(response.status, 403, JSON.stringify(response.body));
});
