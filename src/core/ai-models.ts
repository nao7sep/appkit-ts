import { isRecord } from "./store-format.js";

export const AI_MODELS_FORMAT = "ai-models@1" as const;

export const MODEL_TIERS = ["fast", "balanced", "smart", "frontier"] as const;
export type ModelTier = (typeof MODEL_TIERS)[number];

export interface ThinkingSpec {
  readonly values: readonly string[];
  readonly default: string;
  readonly [key: string]: unknown;
}

export interface CatalogModel {
  readonly id: string;
  readonly provider: string;
  readonly surface: string;
  readonly tier: ModelTier;
  readonly modalities: readonly string[];
  readonly thinking?: ThinkingSpec | null;
  readonly [key: string]: unknown;
}

export interface AiModelsCatalog {
  readonly format: typeof AI_MODELS_FORMAT;
  readonly models: readonly CatalogModel[];
}

export interface ModelFilter {
  readonly surface?: string;
  readonly provider?: string;
}

export interface DefaultModelQuery extends ModelFilter {
  readonly modalities?: readonly string[];
  readonly tier: ModelTier;
}

export interface ThinkingForOptions extends ModelFilter {
  /** Whether unlisted (user-entered) models accept arbitrary thinking values. Default: true. */
  readonly unlistedAllowsThinking?: boolean;
}

export interface ModelEditThinkingResult {
  readonly thinking: string;
  readonly lastListedModel: string;
}

function isModelTier(value: unknown): value is ModelTier {
  return typeof value === "string" && (MODEL_TIERS as readonly string[]).includes(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function validateThinkingSpec(raw: unknown, modelId: string): ThinkingSpec | null | undefined {
  if (raw === undefined || raw === null) return raw;
  if (!isRecord(raw)) {
    throw new Error(`Invalid thinking spec for model "${modelId}": expected object.`);
  }
  if (!Array.isArray(raw.values) || raw.values.length === 0) {
    throw new Error(`Invalid thinking.values for model "${modelId}": expected non-empty array.`);
  }
  const values: string[] = [];
  for (const item of raw.values) {
    if (typeof item !== "string") {
      throw new Error(`Invalid thinking value for model "${modelId}": expected string.`);
    }
    values.push(item);
  }
  if (typeof raw.default !== "string" || !values.includes(raw.default)) {
    throw new Error(
      `Invalid thinking.default "${String(raw.default)}" for model "${modelId}": must appear in thinking.values.`,
    );
  }
  return { ...raw, values, default: raw.default };
}

/**
 * Validate an `ai-models@1` catalog object at load time so schema errors fail
 * loudly instead of silently misrouting requests.
 */
export function validateAiModelsCatalog(raw: unknown): AiModelsCatalog {
  if (!isRecord(raw)) {
    throw new Error("Invalid AI models catalog: expected object.");
  }
  if (raw.format !== AI_MODELS_FORMAT) {
    throw new Error(
      `Unsupported AI models catalog format "${String(raw.format)}": expected "${AI_MODELS_FORMAT}".`,
    );
  }
  if (!Array.isArray(raw.models)) {
    throw new Error("Invalid AI models catalog: expected models array.");
  }

  const models: CatalogModel[] = [];
  for (let i = 0; i < raw.models.length; i += 1) {
    const entry = raw.models[i];
    if (!isRecord(entry)) {
      throw new Error(`Invalid AI model entry at index ${i}: expected object.`);
    }
    if (!isNonEmptyString(entry.id)) {
      throw new Error(`Invalid AI model entry at index ${i}: missing id.`);
    }
    if (!isNonEmptyString(entry.provider)) {
      throw new Error(`Invalid AI model "${entry.id}": missing provider.`);
    }
    if (!isNonEmptyString(entry.surface)) {
      throw new Error(`Invalid AI model "${entry.id}": missing surface.`);
    }
    if (!isModelTier(entry.tier)) {
      throw new Error(
        `Invalid AI model "${entry.id}": tier "${String(entry.tier)}" is not in [${MODEL_TIERS.join(", ")}].`,
      );
    }
    if (
      !Array.isArray(entry.modalities) ||
      !entry.modalities.every((m) => isNonEmptyString(m))
    ) {
      throw new Error(`Invalid AI model "${entry.id}": modalities must be an array of non-empty strings.`);
    }
    const thinking = validateThinkingSpec(entry.thinking, entry.id);
    models.push({
      ...entry,
      id: entry.id,
      provider: entry.provider,
      surface: entry.surface,
      tier: entry.tier,
      modalities: [...entry.modalities],
      ...(thinking !== undefined ? { thinking } : {}),
    });
  }

  return {
    format: AI_MODELS_FORMAT,
    models,
  };
}

function matchesFilter(row: CatalogModel, filter?: ModelFilter): boolean {
  if (filter?.surface !== undefined && row.surface !== filter.surface) return false;
  if (filter?.provider !== undefined && row.provider !== filter.provider) return false;
  return true;
}

/**
 * Resolve the default model for a tier using the symmetrical tier ladder:
 * search from `tier` upward through `MODEL_TIERS`, then downward in reverse.
 */
export function resolveDefaultModel(
  catalog: AiModelsCatalog,
  query: DefaultModelQuery,
): CatalogModel {
  const modalities = query.modalities ?? [];
  const candidates = catalog.models.filter(
    (row) =>
      matchesFilter(row, query) &&
      modalities.every((modality) => row.modalities.includes(modality)),
  );

  const start = MODEL_TIERS.indexOf(query.tier);
  if (start === -1) {
    throw new Error(`Unknown model tier "${String(query.tier)}".`);
  }

  const searchOrder: readonly ModelTier[] = [
    ...MODEL_TIERS.slice(start),
    ...MODEL_TIERS.slice(0, start).reverse(),
  ];

  for (const candidateTier of searchOrder) {
    const match = candidates.find((row) => row.tier === candidateTier);
    if (match) return match;
  }

  const scope = [
    query.provider ? `provider=${query.provider}` : null,
    query.surface ? `surface=${query.surface}` : null,
    modalities.length > 0 ? `modalities=[${modalities.join(", ")}]` : null,
  ]
    .filter((part): part is string => part !== null)
    .join(", ");

  throw new Error(
    `No default model found for tier "${query.tier}"${scope ? ` (${scope})` : ""}.`,
  );
}

/**
 * Look up a catalog model row by case-insensitive trimmed ID.
 */
export function rowFor(
  catalog: AiModelsCatalog,
  id: string,
  filter?: ModelFilter,
): CatalogModel | undefined {
  const key = id.trim().toLowerCase();
  if (key.length === 0) return undefined;
  return catalog.models.find(
    (row) => matchesFilter(row, filter) && row.id.toLowerCase() === key,
  );
}

/**
 * Resolve the effective thinking level for a model and user selection.
 * Listed models validate against their declared `thinking.values` (falling back
 * to `thinking.default`); unlisted models pass through a trimmed value when allowed.
 */
export function thinkingFor(
  catalog: AiModelsCatalog,
  modelId: string,
  chosen: string,
  options: ThinkingForOptions = {},
): string | undefined {
  const row = rowFor(catalog, modelId, options);
  if (row) {
    if (!row.thinking) return undefined;
    return row.thinking.values.includes(chosen) ? chosen : row.thinking.default;
  }
  const { unlistedAllowsThinking = true } = options;
  if (!unlistedAllowsThinking) return undefined;
  const trimmed = chosen.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/**
 * Compute the next thinking level and `lastListedModel` bookmark after a model
 * field edit. Unlisted edits preserve the user's draft; moving to a different
 * listed model resets thinking to that model's default unless returning to the
 * same listed model with a still-valid value.
 */
export function thinkingAfterModelEdit(
  catalog: AiModelsCatalog,
  lastListedModel: string,
  nextModel: string,
  chosen: string,
  filter?: ModelFilter,
): ModelEditThinkingResult {
  const next = rowFor(catalog, nextModel, filter);
  if (!next) {
    return { thinking: chosen, lastListedModel };
  }
  const held = rowFor(catalog, lastListedModel, filter);
  const validForNext = next.thinking
    ? next.thinking.values.includes(chosen)
    : chosen === "";
  const keeps = (held ? next.id === held.id : true) && validForNext;
  return {
    thinking: keeps ? chosen : (next.thinking?.default ?? ""),
    lastListedModel: next.id,
  };
}
