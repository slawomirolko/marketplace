import type { ReactNode } from "react";
import { ModeSwitch } from "./ModeSwitch.tsx";
import type { StaleWorkflow } from "../types.ts";
import type { SyncState } from "./useFactoryData.ts";
import type { ViewMode } from "./view-mode.ts";

export interface HeaderProps {
  showCounts: boolean;
  onShowCounts: (value: boolean) => void;
  mode: ViewMode;
  onMode: (mode: ViewMode) => void;
  /** The workflows whose source changed; their count is shown at the end of the header. */
  stale: Record<string, StaleWorkflow>;
  /** What the Sync workflows button shows: idle, starting, the run working, or the run waiting for the user. */
  syncState: SyncState;
  /** The result of the last workflow sync the viewer started. */
  syncNote: string | null;
  /** Starts the workflow sync of the changed sources: the run `factory_start` creates for that workflow. */
  onSync: () => void;
  /** Shows the question of a sync run that waits for the user. */
  onShowSyncQuestion: () => void;
  /** The controls of the current view, after the view switch. */
  children: ReactNode;
}

const SYNC_LABELS: Record<SyncState, string> = {
  idle: "Sync workflows",
  starting: "Starting…",
  running: "Syncing…",
  waiting: "Answer the sync question ↓",
};

export function Header({ showCounts, onShowCounts, mode, onMode, stale, syncState, syncNote, onSync, onShowSyncQuestion, children }: HeaderProps) {
  const staleCount = Object.keys(stale).length;
  const syncBusy = syncState === "starting" || syncState === "running";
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
            <button
              type="button"
              data-testid="sync-workflows"
              onClick={syncState === "waiting" ? onShowSyncQuestion : onSync}
              disabled={syncBusy}
              aria-busy={syncBusy}
              title={syncState === "waiting" ? "The workflow sync run waits for your answer. Click to show the question." : "Start the olko-workflow-sync run: it maps only the workflows whose source changed and asks you to approve the YAML diff before the lock changes"}
            >
              {syncBusy && <span className="spinner" aria-hidden="true" />}
              {SYNC_LABELS[syncState]}
            </button>
          </>
        )}
        {syncNote && <span className="muted" role="status"> {syncNote}</span>}
      </span>
    </header>
  );
}
