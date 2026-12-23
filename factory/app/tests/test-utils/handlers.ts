import { http, HttpResponse } from "msw";
import { agents, CODEX_SESSION, config, mainWorkflow, OPENCODE_ATTACHMENT, OPENCODE_MEASUREMENTS, OPENCODE_SESSION, RUN_ID, runDetail, runListItem, tierModels } from "./data.ts";
import type { SessionAttachmentFixture, SessionsFixture } from "./data.ts";
import { API, MERGE_WORKFLOW, STATUS_WORKFLOW } from "./paths.ts";

const OPENCODE_SESSIONS: SessionsFixture = { candidates: [OPENCODE_SESSION], attachment: null, reason: null };
const CODEX_SESSIONS: SessionsFixture = { candidates: [CODEX_SESSION], attachment: null, reason: null };

export const handlers = [
  http.get(API.workflows, () => HttpResponse.json([mainWorkflow])),
  http.get(/\/api\/workflows\/[a-z][a-z0-9-]*\/check$/, () => HttpResponse.json({ name: "main", ok: true, errors: [], nodes: 4, edges: 5 })),
  http.post(API.runWorkflow, () => HttpResponse.json({ runId: "r-0000000f", status: "running", reused: false, workflow: "main", goal: "Run main" })),
  http.get(API.agents, () => HttpResponse.json(agents)),
  http.get(API.config, () => HttpResponse.json(config)),
  http.get(API.projects, () => HttpResponse.json({ roots: [], projects: [], statusWorkflow: STATUS_WORKFLOW, statusWorkflowInstalled: true, mergeWorkflow: MERGE_WORKFLOW, mergeWorkflowInstalled: true, canAnalyze: true })),
  http.get(API.opencodeAudit, () => HttpResponse.json({ blocks: [], findings: [], total: 0, unmeasured: ["base system prompt", "tool schemas"], comparison: null, runId: null, upstream: null })),
  http.get(API.models, () => HttpResponse.json(tierModels)),
  http.get(API.stale, () => HttpResponse.json({ marketplace: "", stale: [] })),
  http.get(API.pending, () => HttpResponse.json([])),
  http.get(API.runs, () => HttpResponse.json([runListItem])),
  http.get(API.run(RUN_ID), () => HttpResponse.json(runDetail)),
  http.get(API.sessions, ({ request }) => HttpResponse.json(new URL(request.url).searchParams.get("tool") === "codex" ? CODEX_SESSIONS : OPENCODE_SESSIONS)),
  http.get(API.sessionMeasurements, () => HttpResponse.json(OPENCODE_MEASUREMENTS)),
  http.post(API.attachSession, async ({ request }) => {
    const body = (await request.json().catch(() => ({}))) as Partial<SessionAttachmentFixture>;
    return HttpResponse.json({ attachment: { tool: body.tool ?? OPENCODE_ATTACHMENT.tool, sessionId: body.sessionId ?? OPENCODE_ATTACHMENT.sessionId } });
  }),
  http.post(API.diagnoseSession, () => HttpResponse.json({ runId: RUN_ID, status: "running", reused: false })),
  http.get(API.runStream(RUN_ID), () => HttpResponse.json({ error: "stream unavailable" }, { status: 503 })),
  http.get(API.agentSteps, () => HttpResponse.json({ steps: [] })),
  http.post(API.approveAgentSteps, () => HttpResponse.json({ steps: [] })),
  http.get(API.analysisConsent, () => HttpResponse.json({ fingerprint: "9f3c2a1b", consented: true, commands: { mcpServer: "", plugin: "" } })),
  http.get(API.analysisRun, () => HttpResponse.json({ runId: null, status: "idle", stages: [] })),
  http.get(API.analysisHistory, () => HttpResponse.json({ runs: [], lastRun: null })),
  http.post(API.analysisStart, () => HttpResponse.json({ runId: "an-default", status: "running" })),
  http.post(API.analysisStop, () => HttpResponse.json({ runId: "an-default", status: "stopped" })),
];
