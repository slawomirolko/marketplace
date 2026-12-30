import { execFileSync } from "node:child_process";
import { finishRun, history, updateStage } from "./analysis-history.ts";
import type { AnalysisRunner, RecoverWithIds, RecoverWithInput } from "./cache-analysis-types.ts";

const ownContainerRun = /^analysis-[0-9a-f]+-(?:baseline|m\d+-[a-z]+)$/;

const ownRunOf = (name: string, prefix: string): string | null => {
  if (!name.startsWith(prefix)) return null;
  const runId = name.slice(prefix.length);
  return ownContainerRun.test(runId) ? runId : null;
};

export const removeLeftoverContainers = (projectId: string, liveRunIds: readonly string[]): string[] => {
  const prefix = `factory-analysis-${projectId}-`;
  let listing = "";
  try {
    listing = execFileSync("docker", ["ps", "-a", "--filter", `name=${prefix}`, "--format", "{{.ID}} {{.Names}}"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30_000 });
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const line of listing.split(/\r?\n/)) {
    const [id, name] = line.trim().split(/\s+/, 2);
    if (!id) continue;
    const runId = ownRunOf(name ?? "", prefix);
    if (!runId || liveRunIds.includes(runId)) continue;
    try {
      execFileSync("docker", ["rm", "-f", id], { stdio: "ignore", timeout: 30_000 });
      removed.push(id);
    } catch {
      continue;
    }
  }
  return removed;
};

export const recoverWith = (runner: AnalysisRunner, projectId: string, live: readonly string[]): Promise<readonly string[]> | readonly string[] => {
  const recover = runner.recover;
  if (!recover) return [];
  return recover.length >= 2
    ? (recover as RecoverWithIds)(projectId, [...live])
    : (recover as RecoverWithInput)({ projectId, live });
};

export const markLeftoverStopped = (projectDir: string, projectId: string, live: readonly string[]): void => {
  const { runs, stages } = history(projectDir);
  const finishedAt = new Date().toISOString();
  for (const run of runs) {
    if (run.status !== "running" || live.includes(run.id)) continue;
    if (run.projectId && run.projectId !== projectId) continue;
    finishRun(projectDir, run.id, { status: "stopped", finishedAt });
    for (const stage of stages) {
      if (stage.runId !== run.id || (stage.status !== "running" && stage.status !== "unknown")) continue;
      updateStage(projectDir, run.id, stage.stage, { status: "stopped", finishedAt, note: "viewer restarted" });
    }
  }
};
