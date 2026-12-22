import type { Cost, Coverage } from "./types.ts";

const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;
const SECONDS_PER_HOUR = SECONDS_PER_MINUTE * MINUTES_PER_HOUR;
const COST_DIGITS = 6;
const DATE_TIME_FORMAT = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "medium" });

export const formatCost = (costUsd: number | null | undefined, unknownText = "unknown"): string => {
  if (costUsd === null || costUsd === undefined) {
    return unknownText;
  }
  return `$${costUsd.toFixed(COST_DIGITS)}`;
};

export const formatDateTime = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "unknown" : DATE_TIME_FORMAT.format(date);
};

export const formatCount = (value: number | null | undefined): string => {
  if (value === null || value === undefined) {
    return "—";
  }
  return value.toLocaleString("en-US");
};

export const formatTokens = (tokens: number | null | undefined, cacheTokens?: number | null): string => {
  const base = `${formatCount(tokens ?? 0)} tok`;
  return cacheTokens ? `${base} + ${formatCount(cacheTokens)} cache` : base;
};

export const formatAmount = (costUsd: number | null | undefined, coverage?: Coverage | null): string => {
  const unknown = coverage?.unknownSteps ?? 0;
  if (unknown > 0 && unknown === coverage?.llmSteps) {
    return "unknown";
  }
  const amount = formatCost(costUsd ?? 0);
  return unknown > 0 ? `≥ ${amount} (partial, ${unknown} of ${coverage?.llmSteps} LLM steps unknown)` : amount;
};

export const isUnknownCost = (coverage?: Coverage | null): boolean => (coverage?.unknownSteps ?? 0) > 0;

export const formatUsd = (cost: Cost | null | undefined): string => {
  if (!cost) {
    return "not run";
  }
  if (cost.costSource === "unknown") {
    return "unknown";
  }
  return formatAmount(cost.costUsd, cost);
};

const twoDigits = (value: number): string => String(value).padStart(2, "0");

export const formatDuration = (ms: number | null): string => {
  if (ms === null || ms === undefined) {
    return "—";
  }
  const whole = Math.round(ms);
  if (whole < MS_PER_SECOND) {
    return `${whole}ms`;
  }
  const seconds = Math.round(whole / MS_PER_SECOND);
  if (seconds < SECONDS_PER_MINUTE) {
    return `${seconds}s`;
  }
  if (seconds < SECONDS_PER_HOUR) {
    return `${Math.floor(seconds / SECONDS_PER_MINUTE)}m ${twoDigits(seconds % SECONDS_PER_MINUTE)}s`;
  }
  const minutes = Math.round(seconds / SECONDS_PER_MINUTE);
  return `${Math.floor(minutes / MINUTES_PER_HOUR)}h ${twoDigits(minutes % MINUTES_PER_HOUR)}m`;
};
