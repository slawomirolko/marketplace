import { formatDateTime } from "../format.ts";
import type { SessionCandidate, SessionTool } from "../types.ts";

export interface SessionTableProps {
  candidates: SessionCandidate[];
  attaching: string | null;
  onAttach: (candidate: SessionCandidate) => void;
}

const keyOf = (candidate: SessionCandidate): string => `${candidate.tool}:${candidate.sessionId}`;

const activityOf = (lastActivity: string | null): string => (lastActivity === null ? "unknown" : formatDateTime(lastActivity));

const UNKNOWN = "unknown";

export const SessionTable = ({ candidates, attaching, onAttach }: SessionTableProps) => (
  <div className="table-wrap" tabIndex={0}>
    <table className="session-table">
      <thead>
        <tr>
          <th>Project</th>
          <th>Title</th>
          <th>Model</th>
          <th>State</th>
          <th>Last activity</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {candidates.map((candidate) => (
          <tr key={keyOf(candidate)}>
            <td>{candidate.projectPath ?? UNKNOWN}</td>
            <td>{candidate.title ?? UNKNOWN}</td>
            <td>{candidate.model ?? UNKNOWN}</td>
            <td>{candidate.state ?? UNKNOWN}</td>
            <td>{activityOf(candidate.lastActivity)}</td>
            <td>
              <button type="button" disabled={attaching !== null} title={`Attach ${candidate.title ?? candidate.sessionId} read-only: no prompt is sent to the session`} onClick={() => onAttach(candidate)}>
                {attaching === keyOf(candidate) ? "Attaching…" : "Attach"}
              </button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

export const sessionKey = (tool: SessionTool, sessionId: string): string => `${tool}:${sessionId}`;
