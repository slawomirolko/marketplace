import fs from "node:fs";
import path from "node:path";

/** The totals one recorded step keeps from its audit; the block and finding lists become counts. */
export interface LedgerAudit {
  blocks: readonly unknown[];
  findings: readonly unknown[];
  total: number;
  fixedTokens: number;
  memoryTokens: number;
  onDemandTokens: number;
}

export interface AuditStepEntry {
  workflow: string;
  step: string;
  fixedTokens: number;
  memoryTokens: number;
  onDemandTokens: number;
  totalTokens: number;
  blocks: number;
  findings: number;
  recordedAt: string;
  note: string | null;
}

export type StepVerdict = "first" | "improved" | "worse" | "unchanged";

export interface AuditLedgerStep extends AuditStepEntry {
  deltaTokens: number;
  verdict: StepVerdict;
}

export interface ApprovalEntry {
  workflow: string;
  step: string;
  approvedAt: string;
}

const LEDGER_FILE = "opencode-steps.json";
const APPROVALS_FILE = "opencode-approvals.json";
const FACTORY_DIR = ".factory";

export const defaultLedgerFile = (projectDir: string): string => path.join(projectDir, FACTORY_DIR, LEDGER_FILE);

export const defaultApprovalsFile = (projectDir: string): string => path.join(projectDir, FACTORY_DIR, APPROVALS_FILE);

/** A missing file reads as an empty list; a file that is not JSON throws with its path. */
function readJson(file: string): unknown {
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  } catch (error) {
    throw new Error(`${file} is not readable JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** A file holds its list bare or under one key; an absent file is empty, a present file of another shape throws with its path. */
function listIn(value: unknown, key: string, file: string): unknown[] {
  if (value === null) return [];
  if (Array.isArray(value)) return value;
  const nested = value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;
  if (Array.isArray(nested)) return nested;
  throw new Error(`${file} does not hold a ${key} list`);
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function ledgerEntries(ledger: string): AuditStepEntry[] {
  return listIn(readJson(ledger), "steps", ledger) as AuditStepEntry[];
}

function approvalEntries(approvals: string): ApprovalEntry[] {
  return listIn(readJson(approvals), "approvals", approvals) as ApprovalEntry[];
}

/** Writes or replaces the entry of one workflow step, so a re-recorded label keeps its place. */
export function recordAuditStep({ ledger, workflow, step, audit, note }: { ledger: string; workflow: string; step: string; audit: LedgerAudit; note?: string }): AuditStepEntry {
  const entries = ledgerEntries(ledger);
  const entry: AuditStepEntry = {
    workflow,
    step,
    fixedTokens: audit.fixedTokens,
    memoryTokens: audit.memoryTokens,
    onDemandTokens: audit.onDemandTokens,
    totalTokens: audit.total,
    blocks: audit.blocks.length,
    findings: audit.findings.length,
    recordedAt: new Date().toISOString(),
    note: note ?? null,
  };
  const index = entries.findIndex((candidate) => candidate.workflow === workflow && candidate.step === step);
  if (index >= 0) entries[index] = entry;
  else entries.push(entry);
  writeJson(ledger, { steps: entries });
  return entry;
}

function verdictOf(index: number, deltaTokens: number): StepVerdict {
  if (index === 0) return "first";
  if (deltaTokens < 0) return "improved";
  if (deltaTokens > 0) return "worse";
  return "unchanged";
}

/** The steps of one workflow in insertion order, each with its delta against the step before it. */
export function readAuditLedger({ ledger, workflow }: { ledger: string; workflow: string }): AuditLedgerStep[] {
  const steps = ledgerEntries(ledger).filter((entry) => entry.workflow === workflow);
  return steps.map((entry, index) => {
    const deltaTokens = index === 0 ? 0 : entry.totalTokens - steps[index - 1]!.totalTokens;
    return { ...entry, deltaTokens, verdict: verdictOf(index, deltaTokens) };
  });
}

/** Appends one approved step; an approval that is already recorded is left as it is. */
export function recordApproval({ approvals, workflow, step }: { approvals: string; workflow: string; step: string }): ApprovalEntry {
  const entries = approvalEntries(approvals);
  const recorded = entries.find((entry) => entry.workflow === workflow && entry.step === step);
  if (recorded) return recorded;
  const entry: ApprovalEntry = { workflow, step, approvedAt: new Date().toISOString() };
  writeJson(approvals, [...entries, entry]);
  return entry;
}

/** The approved step labels of one workflow. */
export function readApprovalSteps({ approvals, workflow }: { approvals: string; workflow: string }): string[] {
  return approvalEntries(approvals)
    .filter((entry) => entry.workflow === workflow)
    .map((entry) => entry.step);
}
