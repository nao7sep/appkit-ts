import { describe, expect, it } from "vitest";
import {
  resolveDefaultModel,
  rowFor,
  thinkingAfterModelEdit,
  thinkingFor,
  validateAiModelsCatalog,
} from "../../src/core/index.js";

const RAW_CATALOG = {
  format: "ai-models@1",
  models: [
    {
      id: "claude-haiku-4-5",
      provider: "anthropic",
      surface: "anthropic.messages",
      tier: "fast",
      modalities: ["text", "image"],
      thinking: null,
    },
    {
      id: "claude-sonnet-4-6",
      provider: "anthropic",
      surface: "anthropic.messages",
      tier: "smart",
      modalities: ["text", "image"],
      thinking: { values: ["off", "low", "medium", "high"], default: "medium" },
    },
    {
      id: "claude-opus-4-7",
      provider: "anthropic",
      surface: "anthropic.messages",
      tier: "frontier",
      modalities: ["text", "image"],
      thinking: { values: ["low", "medium", "high"], default: "high" },
    },
  ],
};

describe("core/ai-models", () => {
  it("validates catalog schema and rejects invalid formats/specs", () => {
    const catalog = validateAiModelsCatalog(RAW_CATALOG);
    expect(catalog.models).toHaveLength(3);

    expect(() => validateAiModelsCatalog({ format: "ai-models@2", models: [] })).toThrow();
    expect(() =>
      validateAiModelsCatalog({
        format: "ai-models@1",
        models: [
          {
            id: "x",
            provider: "p",
            surface: "s",
            tier: "ultra",
            modalities: ["text"],
          },
        ],
      }),
    ).toThrow();
    expect(() =>
      validateAiModelsCatalog({
        format: "ai-models@1",
        models: [
          {
            id: "x",
            provider: "p",
            surface: "s",
            tier: "fast",
            modalities: ["text"],
            thinking: { values: ["low"], default: "high" },
          },
        ],
      }),
    ).toThrow();
  });

  it("resolves default models via the symmetrical tier ladder", () => {
    const catalog = validateAiModelsCatalog(RAW_CATALOG);
    // "balanced" missing -> searches upward to "smart" first
    expect(
      resolveDefaultModel(catalog, {
        surface: "anthropic.messages",
        modalities: ["text"],
        tier: "balanced",
      }).id,
    ).toBe("claude-sonnet-4-6");

    // If only fast exists for audio, frontier searches downward to fast
    const audioCatalog = validateAiModelsCatalog({
      format: "ai-models@1",
      models: [
        {
          id: "fast-audio",
          provider: "google",
          surface: "gemini",
          tier: "fast",
          modalities: ["audio"],
        },
      ],
    });
    expect(
      resolveDefaultModel(audioCatalog, {
        surface: "gemini",
        modalities: ["audio"],
        tier: "frontier",
      }).id,
    ).toBe("fast-audio");

    expect(() =>
      resolveDefaultModel(catalog, {
        surface: "anthropic.messages",
        modalities: ["audio"],
        tier: "smart",
      }),
    ).toThrow();
  });

  it("looks up rows case-insensitively and computes thinkingFor / thinkingAfterModelEdit", () => {
    const catalog = validateAiModelsCatalog(RAW_CATALOG);
    expect(rowFor(catalog, "  CLAUDE-SONNET-4-6 ")?.id).toBe("claude-sonnet-4-6");
    expect(rowFor(catalog, "   ")).toBeUndefined();

    expect(thinkingFor(catalog, "claude-sonnet-4-6", "low")).toBe("low");
    expect(thinkingFor(catalog, "claude-sonnet-4-6", "invalid")).toBe("medium");
    expect(thinkingFor(catalog, "claude-haiku-4-5", "high")).toBeUndefined();
    expect(thinkingFor(catalog, "custom-model", "  budget  ")).toBe("budget");
    expect(
      thinkingFor(catalog, "custom-model", "budget", { unlistedAllowsThinking: false }),
    ).toBeUndefined();

    // Unlisted edit preserves draft and lastListedModel
    expect(
      thinkingAfterModelEdit(catalog, "claude-sonnet-4-6", "claude-sonnet-4-", "low"),
    ).toEqual({ thinking: "low", lastListedModel: "claude-sonnet-4-6" });

    // Returning to same listed model keeps valid thinking
    expect(
      thinkingAfterModelEdit(catalog, "claude-sonnet-4-6", "claude-sonnet-4-6", "low"),
    ).toEqual({ thinking: "low", lastListedModel: "claude-sonnet-4-6" });

    // Switching to another listed model resets to that model's default
    expect(
      thinkingAfterModelEdit(catalog, "claude-sonnet-4-6", "claude-opus-4-7", "low"),
    ).toEqual({ thinking: "high", lastListedModel: "claude-opus-4-7" });

    // Switching to a model with no thinking clears thinking
    expect(
      thinkingAfterModelEdit(catalog, "claude-sonnet-4-6", "claude-haiku-4-5", "low"),
    ).toEqual({ thinking: "", lastListedModel: "claude-haiku-4-5" });
  });
});
