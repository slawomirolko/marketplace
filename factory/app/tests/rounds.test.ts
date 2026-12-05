import { roundsSummary, syncRounds } from "../src/rounds.ts";
import type { LedgerRecord } from "../src/types.ts";

function record(nodePath: string, output: string, at: string): LedgerRecord {
  return {
    runId: "r-0000sync",
    workflow: "olko-workflow-sync",
    at,
    nodePath,
    kind: "llm",
    tier: null,
    model: null,
    backend: "fake",
    turn: 1,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    costSource: "measured",
    output,
  };
}

const firstMap = "Changed files:\n- `factory/workflows/a.yaml`\n- `factory/workflows/b.yaml`\n\nmapping | changed | 1 | valid: true | covered both rules";
const firstVerify = "yaml: agent:80 -> a.yaml#gate: the gate is too narrow\nverify | fail | 1 | 0";
const secondMap = "Changed files:\n- `factory/workflows/a.yaml`\n\nmapping | changed | 2 | valid: true | widened the gate";
const secondVerify = "yaml: agent:56 -> b.yaml#plan: missing technical.md\nyaml: agent:80 -> a.yaml#gate: still narrow\nverify | fail | 4 | 0";
const thirdMap = "Changed files:\n- `factory/workflows/a.yaml`\n- `factory/workflows/b.yaml`\n- `factory/workflows/c.yaml`\n- `factory/workflows/d.yaml`\n\nmapping | changed | 3 | valid: true | cleared all four gaps";
const thirdVerify = "- TECHNOLOGY DECISION GATE: covered\n\nthe rules are covered\nverify | pass | 0 | 0";

const ledger = [
  record("olko-workflow-sync/map", firstMap, "1"),
  record("olko-workflow-sync/verify", firstVerify, "2"),
  record("olko-workflow-sync/map", secondMap, "3"),
  record("olko-workflow-sync/verify", secondVerify, "4"),
  record("olko-workflow-sync/map", thirdMap, "5"),
  record("olko-workflow-sync/verify", thirdVerify, "6"),
];

describe("syncRounds", () => {
  test("pairs every mapper report with the verifier that judged it", () => {
    const rounds = syncRounds(ledger);

    expect(rounds.map((round) => round.round)).toEqual([1, 2, 3]);
    expect(rounds[0]?.changedFiles).toEqual(["factory/workflows/a.yaml", "factory/workflows/b.yaml"]);
    expect(rounds[0]?.summary).toBe("covered both rules");
    expect(rounds[0]?.verdict).toBe("fail");
    expect(rounds[0]?.yamlGaps).toBe(1);
    expect(rounds[1]?.yamlGaps).toBe(4);
    expect(rounds[2]?.verdict).toBe("pass");
    expect(rounds[2]?.yamlGaps).toBe(0);
    expect(rounds[2]?.engineGaps).toBe(0);
  });

  test("keeps the verifier's yaml findings for a round", () => {
    const rounds = syncRounds(ledger);

    expect(rounds[1]?.findings).toEqual(["yaml: agent:56 -> b.yaml#plan: missing technical.md", "yaml: agent:80 -> a.yaml#gate: still narrow"]);
  });

  test("says how the gap count moved and how the last round ended", () => {
    expect(roundsSummary(syncRounds(ledger))).toBe("3 rounds on the same source: YAML gaps 1 → 4 → 0; the verifier passed on the last round.");
  });

  test("draws no rounds for a run that never mapped twice", () => {
    expect(syncRounds([record("olko-workflow-sync/map", firstMap, "1")])).toHaveLength(1);
    expect(roundsSummary(syncRounds([record("olko-workflow-sync/map", firstMap, "1")]))).toBeNull();
  });

  test("keeps a mapper report whose verifier never ran, with no verdict", () => {
    const rounds = syncRounds([record("olko-workflow-sync/map", firstMap, "1")]);

    expect(rounds[0]?.verdict).toBeNull();
    expect(rounds[0]?.yamlGaps).toBeNull();
  });
});
