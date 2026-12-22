import { formatCost, formatCount, formatDateTime } from "../format.ts";
import type { SessionMeasurement } from "../types.ts";

function requestKey(record: SessionMeasurement): string {
  return `${record.tool}:${record.sessionId}:${record.requestId}`;
}

/** The tokens a context source accounts for, or that the harness reports none; never a guessed split. */
function sourcesOf(record: SessionMeasurement): string {
  if (!record.contextSources.length) {
    return "unresolved";
  }
  return record.contextSources.map((source) => `${source.name}: ${formatCount(source.tokens)} (${source.provenance})`).join(", ");
}

/** The harness's timestamp in English local time, or `unknown` when it states none: a missing time is not 1/1/1970. */
function timeOf(at: string | null): string {
  return at === null ? "unknown" : formatDateTime(at);
}

/**
 * One row per model request of the attached session. A counter the harness does not report is a dash, never 0, a
 * value it does not state at all is `unknown`, and the provenance says how its values were obtained.
 */
export function MeasurementTable({ records }: { records: SessionMeasurement[] }) {
  return (
    <div className="table-wrap" tabIndex={0}>
      <table className="measurements">
        <caption>Measurements</caption>
        <thead>
          <tr>
            <th>Request</th>
            <th>Time</th>
            <th>Model</th>
            <th>State</th>
            <th>Input</th>
            <th>Output</th>
            <th>Reasoning</th>
            <th>Cache read</th>
            <th>Cache write</th>
            <th>Cost</th>
            <th>Context</th>
            <th>Source</th>
            <th>Provenance</th>
          </tr>
        </thead>
        <tbody>
          {records.map((record) => (
            <tr key={requestKey(record)}>
              <td>{record.requestId}</td>
              <td>{timeOf(record.at)}</td>
              <td>{record.model ?? "unknown"}</td>
              <td>{record.state ?? "unknown"}</td>
              <td>{formatCount(record.inputTokens)}</td>
              <td>{formatCount(record.outputTokens)}</td>
              <td>{formatCount(record.reasoningTokens)}</td>
              <td>{formatCount(record.cacheReadTokens)}</td>
              <td>{formatCount(record.cacheWriteTokens)}</td>
              <td>{formatCost(record.costUsd)}</td>
              <td>{sourcesOf(record)}</td>
              <td>{record.source}</td>
              <td>{record.provenance ?? "unknown"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
