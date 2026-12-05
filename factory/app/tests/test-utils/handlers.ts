import { http, HttpResponse } from "msw";
import { agents, config, mainWorkflow, RUN_ID, runDetail, runListItem, tierModels } from "./data.ts";
import { API, MERGE_WORKFLOW, STATUS_WORKFLOW } from "./paths.ts";

export const handlers = [
  http.get(API.workflows, () => HttpResponse.json([mainWorkflow])),
  http.get(/\/api\/workflows\/[a-z][a-z0-9-]*\/check$/, () => HttpResponse.json({ name: "main", ok: true, errors: [], nodes: 4, edges: 5 })),
  http.post(API.runWorkflow, () => HttpResponse.json({ runId: "r-0000000f", status: "running", reused: false, workflow: "main", goal: "Run main" })),
  http.get(API.agents, () => HttpResponse.json(agents)),
  http.get(API.config, () => HttpResponse.json(config)),
  http.get(API.projects, () => HttpResponse.json({ roots: [], projects: [], statusWorkflow: STATUS_WORKFLOW, statusWorkflowInstalled: true, mergeWorkflow: MERGE_WORKFLOW, mergeWorkflowInstalled: true, canAnalyze: true })),
  http.get(API.models, () => HttpResponse.json(tierModels)),
  http.get(API.stale, () => HttpResponse.json({ marketplace: "", stale: [] })),
  http.get(API.sync, () => HttpResponse.json({ sync: null })),
  http.get(API.pending, () => HttpResponse.json([])),
  http.get(API.runs, () => HttpResponse.json([runListItem])),
  http.get(API.run(RUN_ID), () => HttpResponse.json(runDetail)),
];
