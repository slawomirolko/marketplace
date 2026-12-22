import { formatDateTime } from "../format.ts";
import type { SessionCandidate, SessionTool } from "../types.ts";

export interface SessionTableProps {
  candidates: SessionCandidate[];
  /** The session whose attach request is in flight: every button waits for it, and that one says so. */
  attaching: string | null;
  onAttach: (candidate: SessionCandidate) => void;
}

function keyOf(candidate: SessionCandidate): string {
  return `${candidate.tool}:${candidate.sessionId}`;
}

/** The source's timestamp in English local time, or `unknown` when it states none: a missing time is not 1/1/1970. */
function activityOf(lastActivity: string | null): string {
  return lastActivity === null ? "unknown" : formatDateTime(lastActivity);
}

/** What a cell says when the source states no value of that kind. */
const UNKNOWN = "unknown";

/**
 * The sessions the selected tool detected: project, title, model, state and last activity, each with an Attach
 * button. A value the source does not state reads `unknown`, and the button names the session id when it has no title.
 */
export function SessionTable({ candidates, attaching, onAttach }: SessionTableProps) {
  return (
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
}

/** The tool of a session id, used to tell two sessions of the same id in two sources apart. */
export function sessionKey(tool: SessionTool, sessionId: string): string {
  return `${tool}:${sessionId}`;
}
