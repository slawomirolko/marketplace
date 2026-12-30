import { formatCount } from "../format.ts";
import type { OpenCodeAudit } from "../types.ts";

export interface OpenCodeAuditDetailsProps {
  audit: OpenCodeAudit;
}

export const OpenCodeAuditDetails = ({ audit }: OpenCodeAuditDetailsProps) => (
  <>
    <div className="table-wrap">
      <table className="optimize-blocks">
        <thead>
          <tr>
            <th>Block</th>
            <th>Chars</th>
            <th>Tokens</th>
            <th>Owner</th>
          </tr>
        </thead>
        <tbody>
          {audit.blocks.map((block) => (
            <tr key={block.id}>
              <td>
                <code>{block.id}</code>
                <code className="block-file">{block.file}</code>
              </td>
              <td>{formatCount(block.chars)}</td>
              <td>{formatCount(block.tokens)}</td>
              <td className="muted">{block.owner}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    {audit.findings.length > 0 && (
      <ul className="optimize-findings">
        {audit.findings.map((finding, index) => (
          <li key={`${finding.rule}:${finding.file}:${index}`}>
            <span className="finding-head">
              <code>{finding.rule}</code> <span className="finding-severity">{finding.severity}</span> <code>{finding.file}</code>
            </span>
            <p>{finding.detail}</p>
            <span className="muted">-{formatCount(finding.estTokens)} tokens</span>
          </li>
        ))}
      </ul>
    )}
    <p className="muted">unmeasured: {audit.unmeasured.join(", ") || "none"}</p>
    {audit.comparison && (
      <div className="optimize-comparison">
        <p>
          {formatCount(audit.comparison.beforeTokens)} → {formatCount(audit.comparison.afterTokens)} tokens · saved {formatCount(audit.comparison.savedTokens)} (
          {audit.comparison.savedPercent}%)
        </p>
        {!audit.comparison.improved && (
          <p className="muted">The token total did not change because placement, permission and MCP fixes keep the same tokens.</p>
        )}
      </div>
    )}
    {audit.upstream && <p className="optimize-upstream">upstream: {audit.upstream}</p>}
    {audit.runId && <p className="muted">Measured by run {audit.runId}.</p>}
  </>
);
