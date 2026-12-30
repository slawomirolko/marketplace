import fs from "node:fs";
import path from "node:path";
import { DEFAULT_TIER_MODELS } from "./models.ts";
import { homeDataDir, writeFileAtomic } from "./paths.ts";
import type { Tier } from "./types.ts";

/** Every tier the factory maps to a model. */
export const TIERS: readonly Tier[] = ["low", "medium", "high"];

/** Only the tiers set on this device; a missing tier keeps the proposed default. */
export type TierModelMap = Partial<Record<Tier, string>>;

export interface TierModelSettings {
  schemaVersion: 1;
  tiers: TierModelMap;
}

/** The device settings file, next to the project registry in the factory home, never in a repository. */
export function modelsFile(): string {
  return process.env.FACTORY_MODELS_FILE ?? path.join(homeDataDir(), "models.json");
}

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:@/+-]*$/;

/** The known tiers with a model id, ignoring anything else; a bad id is dropped for a read and refused for a write. */
function pickModels(raw: unknown, strict: boolean): TierModelMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const kept: TierModelMap = {};
  for (const tier of TIERS) {
    const value = (raw as Record<string, unknown>)[tier];
    if (typeof value !== "string" || !value.trim()) continue;
    const model = value.trim();
    if (!MODEL_ID.test(model)) {
      if (strict) throw new Error(`${tier} is not a model id: ${JSON.stringify(model)}`);
      continue;
    }
    kept[tier] = model;
  }
  return kept;
}

/** `low=provider/model,high=provider/model`: a device setting for a machine whose CLI lists other models. */
export function parseTierModelsEnv(value: string | undefined): TierModelMap {
  if (!value) return {};
  const raw: Record<string, string> = {};
  for (const part of value.split(",").map((item) => item.trim()).filter(Boolean)) {
    const at = part.indexOf("=");
    if (at <= 0) continue;
    raw[part.slice(0, at).trim()] = part.slice(at + 1).trim();
  }
  return pickModels(raw, false);
}

/** The tiers stored in the file alone, without the environment: a broken file reads as empty. Never throws. */
function storedTierModels(file: string): TierModelMap {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<TierModelSettings>;
    return pickModels(raw?.tiers, false);
  } catch {
    return {};
  }
}

/** The tiers set for this device: `models.json` in the factory home, overridden by `FACTORY_TIER_MODELS`. Never throws: a broken file must not stop a run. */
export function readTierModels(file = modelsFile()): TierModelMap {
  return { ...storedTierModels(file), ...parseTierModelsEnv(process.env.FACTORY_TIER_MODELS) };
}

/**
 * Stores the tiers of this device and returns the whole map; a tier left out keeps what the file already has, so a
 * save of one changed tier never drops the others. An unknown tier or a bad model id is refused.
 */
export function saveTierModels(tiers: unknown, file = modelsFile()): TierModelMap {
  if (!tiers || typeof tiers !== "object" || Array.isArray(tiers)) throw new Error("tiers must be an object with low, medium and high");
  const kept = { ...storedTierModels(file), ...pickModels(tiers, true) };
  writeFileAtomic(file, `${JSON.stringify({ schemaVersion: 1, tiers: kept }, null, 2)}\n`);
  return kept;
}

/** The model of every tier: the given defaults with the device settings on top. */
export function tierModels(base: Record<Tier, string> = DEFAULT_TIER_MODELS, file = modelsFile()): Record<Tier, string> {
  return { ...base, ...readTierModels(file) };
}
