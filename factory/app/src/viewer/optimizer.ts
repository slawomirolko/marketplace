import type { Workflow } from "../types.ts";

export const OPTIMIZER_WORKFLOW = "olko-opencode-cache-optimizer";

export const optimizerAvailable = (workflows: Workflow[], projects: string[]): boolean =>
  projects.length > 0 && workflows.some((candidate) => candidate.name === OPTIMIZER_WORKFLOW);
