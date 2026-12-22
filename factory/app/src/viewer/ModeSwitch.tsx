import { VIEW_MODE_LABELS, VIEW_MODES } from "./view-mode.ts";
import type { ViewMode } from "./view-mode.ts";

export interface ModeSwitchProps {
  mode: ViewMode;
  onMode: (mode: ViewMode) => void;
}

export const ModeSwitch = ({ mode, onMode }: ModeSwitchProps) => {
  return (
    <div className="mode" role="radiogroup" aria-label="View">
      {VIEW_MODES.map((option) => (
        <button key={option} type="button" role="radio" data-testid={`view-mode-${option}`} aria-checked={mode === option} className={mode === option ? "active" : ""} onClick={() => onMode(option)}>
          {VIEW_MODE_LABELS[option]}
        </button>
      ))}
    </div>
  );
};
