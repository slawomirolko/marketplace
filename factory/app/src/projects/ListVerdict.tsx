import { countsText, verdictOf } from "./status-text.ts";

export interface ListVerdictProps {
  counts: Record<string, number> | null;
}

export const ListVerdict = ({ counts }: ListVerdictProps) => {
  const verdict = verdictOf(counts);
  return (
    <span className="small">
      <span className={`verdict-badge verdict-${verdict.level}`}>{verdict.badge}</span> {countsText(counts)}
    </span>
  );
};
