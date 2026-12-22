import type { RunFilters } from "./useRuns.ts";

export const emptyRunsNote = ({ projectFilter, runFilter, onlyRan }: RunFilters): string | null => {
  if (runFilter) {
    return onlyRan ? `no run where ${runFilter} ran` : `no run contains ${runFilter}`;
  }
  if (projectFilter) {
    return `no run of project ${projectFilter}`;
  }
  return null;
};
