import type { ReactNode } from "react";
import { ModeSwitch } from "./ModeSwitch.tsx";
import type { StaleWorkflow } from "../types.ts";
import type { ViewMode } from "./view-mode.ts";

export interface HeaderProps {
  showCounts: boolean;
  onShowCounts: (value: boolean) => void;
  mode: ViewMode;
  onMode: (mode: ViewMode) => void;
  /** The workflows whose source changed; their count is shown at the end of the header. */
  stale: Record<string, StaleWorkflow>;
  /** Whether a workflow sync is starting. */
  syncing: boolean;
  /** The result of the last workflow sync the viewer started. */
  syncNote: string | null;
  /** Starts the workflow sync of the changed sources: the run `factory_start` creates for that workflow. */
  onSync: () => void;
  /** The controls of the current view, after the view switch. */
  children: ReactNode;
}

export const Header = ({ showCounts, onShowCounts, mode, onMode, stale, syncing, syncNote, onSync, children }: HeaderProps) => {
  const staleCount = Object.keys(stale).length;
  return (
    <header>
      <label className="show-numbers" title="Show on every node how many times it ran in the selected run">
        <input type="checkbox" data-testid="show-numbers" checked={showCounts} onChange={(event) => onShowCounts(event.target.checked)} /> Show numbers
      </label>
      <h1>Factory viewer</h1>
      <ModeSwitch mode={mode} onMode={onMode} />
      {children}
      <span className="update">
        {staleCount > 0 && (
          <>
            <span className="stale-count">⚠ {staleCount} workflows: source changed</span>
            <button type="button" data-testid="sync-workflows" onClick={onSync} disabled={syncing} title="Start the olko-workflow-sync run: it maps only the workflows whose source changed, keeps a clean diff and updates the lock itself, and asks only when a source is open or engine work is needed">
              {syncing ? "Starting…" : "Sync workflows"}
            </button>
          </>
        )}
        {syncNote && <span className="muted" role="status"> {syncNote}</span>}
      </span>
    </header>
  );
};
