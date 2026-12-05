import { Markdown } from "./markdown.tsx";
import { roundsSummary, type SyncRound } from "./rounds.ts";

function files(count: number): string {
  return `${count} ${count === 1 ? "file" : "files"} changed`;
}

/**
 * Every attempt at one source in one place: the mapper's change and the verifier's verdict per round, with a
 * line that says how the gap count moved. Only the last round is on screen until a round is opened.
 */
export function Rounds({ rounds }: { rounds: SyncRound[] }) {
  const summary = roundsSummary(rounds);
  if (!summary) return null;
  return (
    <div className="rounds">
      <p className="rounds-summary">{summary}</p>
      <ol className="rounds-list">
        {rounds.map((round) => (
          <li key={`${round.round}-${round.at}`} className={`round round-${round.verdict ?? "unknown"}`}>
            <div className="round-head">
              <span className="round-no">Round {round.round}</span>
              <span className="round-change">{files(round.changedFiles.length)}</span>
              <span className={`round-verdict verdict-${round.verdict ?? "unknown"}`}>{round.verdict ?? "no verdict"}</span>
              <span className="round-gaps">
                {round.yamlGaps ?? "?"} YAML {round.yamlGaps === 1 ? "gap" : "gaps"}
                {round.engineGaps ? `, ${round.engineGaps} engine` : ""}
              </span>
            </div>
            {round.summary && <p className="round-summary">{round.summary}</p>}
            <details className="round-detail">
              <summary>Changes and findings of round {round.round}</summary>
              <div className="round-detail-body">
                <h4>Mapper</h4>
                <Markdown text={round.mapText} />
                <h4>Verifier</h4>
                <Markdown text={round.verifyText} />
              </div>
            </details>
          </li>
        ))}
      </ol>
    </div>
  );
}
