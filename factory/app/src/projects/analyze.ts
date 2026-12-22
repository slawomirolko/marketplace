import { getJson, messageOf } from "../api.ts";
import type { ProjectStatusView } from "../types.ts";
import { checkNote, mergeNote, verdictOf } from "./status-text.ts";

/** Run statuses after which a status check is over. */
export const FINISHED = new Set(["done", "stopped", "cancelled", "failed"]);

/** How often a running status check is polled. */
export const ANALYZE_POLL_MS = 2000;

export interface PolledRun {
  projectId: string;
  runId: string;
  status: string;
}

export const pollRuns = (entries: [projectId: string, runId: string][]): Promise<PolledRun[]> =>
  Promise.all(
    entries.map(async ([projectId, runId]) => {
      try {
        const detail = await getJson<{ run: { status: string } }>(`/runs/${encodeURIComponent(runId)}`);
        return { projectId, runId, status: detail.run.status };
      } catch {
        return { projectId, runId, status: "unknown" };
      }
    }),
  );

export const mergeFinishNote = (projectId: string, runId: string, runStatus: string): string =>
  runStatus === "done" ? mergeNote(projectId, `finished (run ${runId}). Checking the status again.`) : mergeNote(projectId, `${runStatus} (run ${runId}).`);

export const finishNote = async (projectId: string, runId: string, runStatus: string): Promise<string> => {
  if (runStatus !== "done") {
    return checkNote(projectId, `${runStatus} (run ${runId}).`);
  }
  try {
    const view = await getJson<ProjectStatusView>(`/projects/${encodeURIComponent(projectId)}/status`);
    return checkNote(projectId, `finished: ${verdictOf(view.data?.counts, view.data?.ref).title}`);
  } catch (error) {
    return checkNote(projectId, `finished (run ${runId}); its status could not be read: ${messageOf(error)}.`);
  }
};
