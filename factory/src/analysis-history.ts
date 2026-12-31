import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { openCodeVersion } from "./capture.ts";
import { history, mirrorHashes, storedRunFiles } from "./analysis-history-store.ts";
import type { LastRun } from "./analysis-history-types.ts";
export type { LastRun, RunRow, StageEvidence, StageRow } from "./analysis-history-types.ts";
export { appendStage, finishRun, history, historyFile, recordRun, updateStage } from "./analysis-history-store.ts";
export { parseStageEvidence } from "./analysis-history-types.ts";

export const ANALYSIS_IMAGE = "node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202";

const changedFiles = (before: readonly { path: string; hash: string }[], after: readonly { path: string; hash: string }[]): string[] => {
  const previous = new Map(before.map((entry) => [entry.path, entry.hash]));
  const current = new Map(after.map((entry) => [entry.path, entry.hash]));
  return [...new Set([...previous.keys(), ...current.keys()])]
    .filter((file) => previous.get(file) !== current.get(file))
    .sort()
    .slice(0, 10);
};

const dockerAnswers = (): boolean => {
  try {
    execFileSync("docker", ["info"], { stdio: "ignore", timeout: 20_000 });
    return true;
  } catch {
    return false;
  }
};

export const dockerImageComponent = (image = ANALYSIS_IMAGE): string => {
  try {
    const id = execFileSync("docker", ["image", "inspect", "--format", "{{.Id}}", image], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30_000 }).trim();
    return id ? `sha256:${id.replace(/^sha256:/, "")}` : "image: absent";
  } catch {
    return dockerAnswers() ? "image: absent" : "docker: absent";
  }
};

export const environmentFingerprint = async (projectDir: string, probe?: () => string | Promise<string>): Promise<string> => {
  const inputs = mirrorHashes(projectDir);
  const version = openCodeVersion();
  const image = probe ? await probe() : dockerImageComponent();
  return crypto.createHash("sha256").update(JSON.stringify({ inputs, version, image })).digest("hex");
};

export const lastRun = async (input: { projectDir: string; projectId: string; workflow: string; currentFingerprint?: string }): Promise<LastRun | undefined> => {
  const run = history(input.projectDir).runs.find((candidate) => candidate.projectId === input.projectId && candidate.workflow === input.workflow);
  if (!run) return undefined;
  const current = input.currentFingerprint ?? (await environmentFingerprint(input.projectDir));
  const before = storedRunFiles(input.projectDir, run.id);
  return { run, stale: run.fingerprint !== current, changedFiles: changedFiles(before, mirrorHashes(input.projectDir)) };
};
