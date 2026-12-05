import type { LedgerRecord } from "./types.ts";

/** One mapping attempt of a source that needs more than one round, with what the verifier said about it. */
export interface SyncRound {
  /** The round number the mapper reported, or its position when the report has none. */
  round: number;
  at: string;
  /** The workflow YAML files the mapper changed in this round. */
  changedFiles: string[];
  /** The mapper's one-line summary of the round, when it printed one. */
  summary: string | null;
  verdict: string | null;
  yamlGaps: number | null;
  engineGaps: number | null;
  /** The verifier's `yaml:` findings, one per line. */
  findings: string[];
  /** The full mapper report. */
  mapText: string;
  /** The full verifier report. */
  verifyText: string;
}

const MAPPING_LINE = /^mapping\s*\|\s*([^|]*)\|\s*(\d+)\s*\|\s*([^|]*)\|\s*(.*)$/;
const VERIFY_LINE = /^verify\s*\|\s*([^|]*)\|\s*(\d+)\s*\|\s*(\d+)/;
const CHANGED_FILE = /^\s*[-*]\s+`([^`#]+\.yaml)`/;

function lastMatch(text: string, pattern: RegExp): RegExpExecArray | null {
  let found: RegExpExecArray | null = null;
  for (const line of text.split("\n")) {
    const match = pattern.exec(line.trim());
    if (match) found = match;
  }
  return found;
}

function changedFiles(text: string): string[] {
  const files = new Set<string>();
  for (const line of text.split("\n")) {
    const match = CHANGED_FILE.exec(line);
    if (match?.[1]) files.add(match[1]);
  }
  return [...files];
}

function findings(text: string): string[] {
  return text
    .split("\n")
    .filter((line) => line.trim().startsWith("yaml:") || line.trim().startsWith("- yaml:"));
}

function nodeName(nodePath: string): string {
  return nodePath.split("/").pop() ?? nodePath;
}

/**
 * The rounds of a workflow that maps, verifies and repeats: each mapper record is paired with the verifier
 * record that follows it, so a report can show every attempt side by side instead of only the last one.
 */
export function syncRounds(ledger: LedgerRecord[]): SyncRound[] {
  const rounds: SyncRound[] = [];
  for (let index = 0; index < ledger.length; index += 1) {
    const record = ledger[index];
    if (!record || nodeName(record.nodePath) !== "map") continue;
    const verify = ledger[index + 1] && nodeName(ledger[index + 1]?.nodePath ?? "") === "verify" ? ledger[index + 1] : null;
    const mapText = record.output ?? record.outputPreview ?? "";
    const verifyText = verify?.output ?? verify?.outputPreview ?? "";
    const mapping = lastMatch(mapText, MAPPING_LINE);
    const checked = lastMatch(verifyText, VERIFY_LINE);
    rounds.push({
      round: mapping?.[2] ? Number.parseInt(mapping[2], 10) : rounds.length + 1,
      at: record.at,
      changedFiles: changedFiles(mapText),
      summary: mapping?.[4]?.trim() || null,
      verdict: checked?.[1]?.trim() || null,
      yamlGaps: checked?.[2] ? Number.parseInt(checked[2], 10) : null,
      engineGaps: checked?.[3] ? Number.parseInt(checked[3], 10) : null,
      findings: findings(verifyText),
      mapText,
      verifyText,
    });
  }
  return rounds;
}

/** One sentence a person can read before opening a round: the gap count of every attempt and how it ended. */
export function roundsSummary(rounds: SyncRound[]): string | null {
  if (rounds.length < 2) return null;
  const gaps = rounds.map((round) => round.yamlGaps);
  const last = rounds[rounds.length - 1];
  const trend = gaps.every((gap) => gap !== null) ? `YAML gaps ${gaps.join(" → ")}` : `${rounds.length} rounds`;
  const ending = last?.verdict === "pass" ? "the verifier passed on the last round" : `the last verifier verdict was ${last?.verdict ?? "missing"}`;
  return `${rounds.length} rounds on the same source: ${trend}; ${ending}.`;
}
