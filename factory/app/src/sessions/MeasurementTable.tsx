import { formatCost, formatCount, formatDateTime } from "../format.ts";
import type { SessionMeasurement } from "../types.ts";

export interface MeasurementTableProps {
  records: SessionMeasurement[];
}

const requestKey = (record: SessionMeasurement): string => `${record.tool}:${record.sessionId}:${record.requestId}`;

const sourcesOf = (record: SessionMeasurement): string => {
  if (!record.contextSources.length) {
    return "unresolved";
  }
  return record.contextSources.map((source) => `${source.name}: ${formatCount(source.tokens)} (${source.provenance})`).join(", ");
};

const timeOf = (at: string | null): string => (at === null ? "unknown" : formatDateTime(at));

export const MeasurementTable = ({ records }: MeasurementTableProps) => (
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
