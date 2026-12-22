import type { SessionTool } from "../types.ts";

export const SESSION_TOOLS: readonly SessionTool[] = ["opencode", "codex"];

export const SESSION_TOOL_LABELS: Record<SessionTool, string> = { opencode: "OpenCode", codex: "Codex" };

/** The Codex/OpenCode switch of the sessions view, a radio group like the view mode switch. */
export function SessionToolSwitch({ tool, onTool }: { tool: SessionTool; onTool: (tool: SessionTool) => void }) {
  return (
    <div className="mode" role="radiogroup" aria-label="Session tool">
      {SESSION_TOOLS.map((option) => (
        <button key={option} type="button" role="radio" aria-checked={tool === option} className={tool === option ? "active" : ""} onClick={() => onTool(option)}>
          {SESSION_TOOL_LABELS[option]}
        </button>
      ))}
    </div>
  );
}
