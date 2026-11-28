import { useEffect, useState } from "react";
import type { TierModelsView } from "../types.ts";

export interface TierModelsProps {
  models: TierModelsView;
  busy: boolean;
  onSave: (tiers: Record<string, string>) => void;
}

const TIERS = ["low", "medium", "high"] as const;

/** The tier-to-model map of this device: a select per tier over the models the CLI lists, and the reason a run would stop. */
export function TierModels({ models, busy, onSave }: TierModelsProps) {
  const [tiers, setTiers] = useState<Record<string, string>>(models.tiers);
  // Sync on the server values, not on every reload: a project action reloads the models and must not drop an edit.
  const serverKey = `${JSON.stringify(models.tiers)}|${JSON.stringify(models.saved)}`;
  useEffect(() => {
    setTiers(models.tiers);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverKey]);

  /**
   * The models the user may pick: the CLI list (its own ids) plus the tier model as stored, so a default alias
   * such as `claude-haiku-5-5` still has a matching option even though the CLI lists `anthropic/claude-haiku-5-5`.
   */
  const options = (tier: string): string[] => [...new Set([...(models.available ?? []), models.tiers[tier] ?? "", models.cliModels[tier] ?? ""])].filter(Boolean).sort();

  /** The tiers the edit changed: only those are saved, so a tier pinned by the environment is never overwritten. */
  const changedTiers = Object.fromEntries(TIERS.filter((tier) => (tiers[tier] ?? "") !== (models.tiers[tier] ?? "")).map((tier) => [tier, tiers[tier] ?? ""]));
  const changed = Object.keys(changedTiers).length > 0;
  const missingId = "tier-models-missing";

  return (
    <div className="project-models">
      <h3>Models</h3>
      <p className="muted small">
        {models.available === null
          ? `The ${models.cli} CLI cannot list its models here, so the factory cannot check the tier models.`
          : models.available.length === 0
            ? `The ${models.cli} CLI lists no models here. Sign in or add a provider, or a run stops at its first model call.`
            : `The models the ${models.cli} CLI lists. A run uses one model per tier; the post-run supervisor uses the role supervisor (low unless factory.yaml says otherwise).`}
      </p>
      {models.missing.length > 0 && (
        <p className="warn" role="alert" id={missingId}>
          Not available in {models.cli}:{" "}
          {models.missing.map((tier) => `${tier} (${models.cliModels[tier]})`).join(", ")}. A run would stop at its first model call. Pick a listed model.
        </p>
      )}
      {models.envPinned.length > 0 && (
        <p className="muted small" role="note">
          FACTORY_TIER_MODELS sets {models.envPinned.join(", ")} on this machine, so the page cannot change {models.envPinned.length === 1 ? "it" : "them"}. Edit ~/.skill-factory/.env instead.
        </p>
      )}
      {models.missing.length === 0 && !models.configured && (
        <p className="muted small" role="status">
          No tier models are set on this machine: the factory proposes {models.tiers.low} for every tier. Save the models this CLI has to keep runs from failing on another machine.
        </p>
      )}
      {TIERS.map((tier) => (
        <label key={tier} className="project-models-tier">
          <span>{tier}</span>
          <select
            data-testid={`tier-model-${tier}`}
            aria-label={`${tier} tier model`}
            value={tiers[tier] ?? ""}
            disabled={busy || models.envPinned.includes(tier)}
            aria-invalid={models.missing.includes(tier)}
            aria-describedby={models.missing.length > 0 ? missingId : undefined}
            onChange={(event) => setTiers((current) => ({ ...current, [tier]: event.target.value }))}
          >
            {options(tier).map((model) => (
              <option key={model} value={model}>
                {model}
              </option>
            ))}
          </select>
        </label>
      ))}
      <button type="button" data-testid="save-models" disabled={busy || !changed} title={changed ? undefined : "The saved models already match the ones in force."} onClick={() => onSave(changedTiers)}>
        Save models
      </button>
    </div>
  );
}
