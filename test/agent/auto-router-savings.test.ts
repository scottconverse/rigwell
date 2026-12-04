import { describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Message, ModelConfig } from "../../src/core/types.ts";
import {
  AUTO_MODEL_ID,
  buildLocalRouterConfig,
  classifyTurnComplexity,
  estimateRouterSavings,
  routeLocally,
  selectRoutedModel,
} from "../../src/agent/router.ts";
import { aggregateRouterSavings, analyticsCsv, readAnalytics } from "../../src/analytics/analytics.ts";
import { appendAnalyticsMetric, createSession, loadTranscript } from "../../src/storage/transcript.ts";
import { tmpEnv, writeJson } from "../storage/helpers.ts";

function makeModel(overrides: Partial<ModelConfig> & Pick<ModelConfig, "id" | "model" | "displayName">): ModelConfig {
  return {
    provider: "anthropic",
    baseUrl: "http://127.0.0.1:4010",
    apiKey: "test-key",
    ...overrides,
  };
}

const FAST_MODEL = makeModel({ id: "custom:Haiku-0", model: "claude-haiku-4-5", displayName: "Claude Haiku Fast" });
const BALANCED_MODEL = makeModel({ id: "custom:Sonnet-1", model: "claude-sonnet-4-5", displayName: "Claude Sonnet Balanced" });
const PREMIUM_MODEL = makeModel({ id: "custom:Opus-2", model: "claude-opus-4-6", displayName: "Claude Opus Premium" });
const ALL_MODELS = [FAST_MODEL, BALANCED_MODEL, PREMIUM_MODEL];

const PRICES = {
  [FAST_MODEL.id]: { inputPerMtok: 0.25, cachedInputPerMtok: 0.03, outputPerMtok: 1.25 },
  [BALANCED_MODEL.id]: { inputPerMtok: 3, cachedInputPerMtok: 0.3, outputPerMtok: 15 },
  [PREMIUM_MODEL.id]: { inputPerMtok: 15, cachedInputPerMtok: 1.5, outputPerMtok: 75 },
};

describe("classifyTurnComplexity", () => {
  test("classifies simple routine prompts as fast", () => {
    const typo = classifyTurnComplexity({ prompt: "Fix a typo in README.md" });
    expect(typo.tier).toBe("fast");
    expect(typo.score).toBeLessThan(0.35);
    expect(typo.reasons.length).toBeGreaterThan(0);

    const rename = classifyTurnComplexity({ prompt: "Rename foo to bar in utils.ts" });
    expect(rename.tier).toBe("fast");
    expect(rename.score).toBeLessThan(0.35);
  });

  test("classifies implementation and debugging prompts as balanced", () => {
    const impl = classifyTurnComplexity({
      prompt: "Implement a retry helper with exponential backoff and unit tests for src/net/fetch.ts",
    });
    expect(impl.tier).toBe("balanced");
    expect(impl.score).toBeGreaterThanOrEqual(0.35);
    expect(impl.score).toBeLessThan(0.68);

    const debug = classifyTurnComplexity({
      prompt: "Debug why the API returns 401:\nError: token expired\n  at verify (auth.ts:42:11)",
    });
    expect(debug.tier).toBe("balanced");
    expect(debug.reasons).toContain("contains stack trace or error");
  });

  test("classifies architectural, multi-step, or heavy-context prompts as premium", () => {
    const arch = classifyTurnComplexity({
      prompt: [
        "Architect a distributed rate limiter and refactor the authentication middleware across the codebase to eliminate race conditions and security vulnerabilities.",
        "1. Design the token bucket",
        "2. Migrate the session store",
        "3. Add concurrency tests",
      ].join("\n"),
      historyTurns: 6,
      toolCount: 5,
    });
    expect(arch.tier).toBe("premium");
    expect(arch.score).toBeGreaterThanOrEqual(0.68);
    expect(arch.reasons).toContain("complex engineering task");

    const heavyContext = classifyTurnComplexity({
      prompt: "Implement the next migration step and verify schema compatibility",
      historyTurns: 12,
      toolCount: 10,
      hasImages: true,
    });
    expect(heavyContext.tier).toBe("premium");
    expect(heavyContext.reasons).toContain("includes visual/image input");
    expect(heavyContext.reasons).toContain("heavy tool usage");
  });
});

describe("selectRoutedModel & local auto-router", () => {
  test("selects tier-appropriate models and estimates per-1k savings against premium baseline", () => {
    const fastSel = selectRoutedModel({
      complexity: classifyTurnComplexity({ prompt: "Fix typo in docs" }),
      models: ALL_MODELS,
      prices: PRICES,
    });
    expect(fastSel.selected.id).toBe(FAST_MODEL.id);
    expect(fastSel.baseline.id).toBe(PREMIUM_MODEL.id);
    expect(fastSel.tier).toBe("fast");
    expect(fastSel.estimatedSavingsPer1kTokens).toBeGreaterThan(0);

    const balSel = selectRoutedModel({
      complexity: classifyTurnComplexity({ prompt: "Implement a CSV parser with unit tests" }),
      models: ALL_MODELS,
      prices: PRICES,
    });
    expect(balSel.selected.id).toBe(BALANCED_MODEL.id);
    expect(balSel.baseline.id).toBe(PREMIUM_MODEL.id);
    expect(balSel.estimatedSavingsPer1kTokens).toBeGreaterThan(0);
    expect(balSel.estimatedSavingsPer1kTokens).toBeLessThan(fastSel.estimatedSavingsPer1kTokens);

    const premSel = selectRoutedModel({
      complexity: classifyTurnComplexity({
        prompt: "Architect a distributed consensus protocol and refactor security middleware across the codebase",
        historyTurns: 10,
      }),
      models: ALL_MODELS,
      prices: PRICES,
    });
    expect(premSel.selected.id).toBe(PREMIUM_MODEL.id);
    expect(premSel.baseline.id).toBe(PREMIUM_MODEL.id);
    expect(premSel.estimatedSavingsPer1kTokens).toBe(0);
  });

  test("respects fallbackPool, preferredPremiumId, and image support constraints", () => {
    const noImageFast = makeModel({
      id: "custom:Mini-NoImg",
      model: "mini-text",
      displayName: "Mini Text Only",
      noImageSupport: true,
    });
    const imgBalanced = makeModel({
      id: "custom:Vision-Mid",
      model: "sonnet-vision",
      displayName: "Sonnet Vision",
    });

    const restricted = selectRoutedModel({
      complexity: classifyTurnComplexity({ prompt: "Fix typo" }),
      models: ALL_MODELS,
      fallbackPool: [BALANCED_MODEL.id, PREMIUM_MODEL.id],
      preferredPremiumId: PREMIUM_MODEL.id,
      prices: PRICES,
    });
    expect(restricted.selected.id).toBe(BALANCED_MODEL.id);
    expect(restricted.baseline.id).toBe(PREMIUM_MODEL.id);

    const withImage = selectRoutedModel({
      complexity: classifyTurnComplexity({ prompt: "Check this screenshot", hasImages: true }),
      models: [noImageFast, imgBalanced],
    });
    expect(withImage.selected.id).toBe(imgBalanced.id);

    expect(() =>
      selectRoutedModel({
        complexity: classifyTurnComplexity({ prompt: "hello" }),
        models: [makeModel({ id: AUTO_MODEL_ID, model: "auto", displayName: "Auto" })],
      }),
    ).toThrow(/No routable models/);
  });

  test("buildLocalRouterConfig and routeLocally work seamlessly with fallbackModels without Factory Cloud", () => {
    const cfg = buildLocalRouterConfig({
      models: ALL_MODELS,
      fallbackPool: [FAST_MODEL.id, BALANCED_MODEL.id],
      preferredPremiumId: PREMIUM_MODEL.id,
      prices: PRICES,
    });
    expect(cfg).toBeDefined();
    expect(cfg!.classifierModel).toBe(FAST_MODEL.id);
    expect(cfg!.candidates.map((c) => c.model)).toEqual([FAST_MODEL.id, BALANCED_MODEL.id, PREMIUM_MODEL.id]);

    const messages: Message[] = [
      { id: "u1", role: "user", content: [{ type: "text", text: "Fix a typo in README.md" }] },
    ];
    const local = routeLocally({
      messages,
      models: ALL_MODELS,
      fallbackPool: [FAST_MODEL.id, BALANCED_MODEL.id, PREMIUM_MODEL.id],
      prices: PRICES,
    });
    expect(local.choice.modelId).toBe(FAST_MODEL.id);
    expect(local.choice.reason).toBe("routine");
    expect(local.selection.baseline.id).toBe(PREMIUM_MODEL.id);
    expect(local.choice.fallbacks).toContain(PREMIUM_MODEL.id);
  });
});

describe("estimateRouterSavings", () => {
  test("computes exact USD costs and savings from explicit prices", () => {
    const est = estimateRouterSavings({
      selectedModel: FAST_MODEL.id,
      baselineModel: PREMIUM_MODEL.id,
      inputTokens: 100_000,
      outputTokens: 20_000,
      prices: PRICES,
    });
    // fast: 0.1 * 0.25 + 0.02 * 1.25 = 0.025 + 0.025 = 0.05
    // premium: 0.1 * 15 + 0.02 * 75 = 1.5 + 1.5 = 3.0
    expect(est.selectedCostUsd).toBeCloseTo(0.05, 8);
    expect(est.baselineCostUsd).toBeCloseTo(3.0, 8);
    expect(est.savedUsd).toBeCloseTo(2.95, 8);
  });

  test("returns zero savings when selected model equals baseline model", () => {
    const same = estimateRouterSavings({
      selectedModel: PREMIUM_MODEL.id,
      baselineModel: PREMIUM_MODEL.id,
      inputTokens: 50_000,
      outputTokens: 10_000,
      prices: PRICES,
    });
    expect(same.savedUsd).toBe(0);
    expect(same.selectedCostUsd).toBeCloseTo(same.baselineCostUsd, 8);
  });
});

describe("RouterSavingsSummary analytics aggregation", () => {
  test("aggregates router_decision records in memory with tier distribution and per-model breakdown", () => {
    const summary = aggregateRouterSavings(
      [
        {
          selectedModel: FAST_MODEL.id,
          baselineModel: PREMIUM_MODEL.id,
          tier: "fast",
          inputTokens: 100_000,
          outputTokens: 20_000,
        },
        {
          selectedModel: BALANCED_MODEL.id,
          baselineModel: PREMIUM_MODEL.id,
          tier: "balanced",
          inputTokens: 100_000,
          outputTokens: 20_000,
        },
        {
          selectedModel: PREMIUM_MODEL.id,
          baselineModel: PREMIUM_MODEL.id,
          tier: "premium",
          inputTokens: 100_000,
          outputTokens: 20_000,
        },
      ],
      PRICES,
    );
    expect(summary.routedTurns).toBe(3);
    expect(summary.tiers).toEqual({ fast: 1, balanced: 1, premium: 1 });
    // fast: 0.05 (saved 2.95), balanced: 0.60 (saved 2.40), premium: 3.00 (saved 0.00)
    expect(summary.actualCostUsd).toBeCloseTo(3.65, 6);
    expect(summary.baselineCostUsd).toBeCloseTo(9.0, 6);
    expect(summary.savedUsd).toBeCloseTo(5.35, 6);
    expect(summary.savingsPercent).toBeCloseTo(59.44, 1);
    expect(summary.byModel.length).toBe(3);
    expect(summary.byModel.find((m) => m.model === FAST_MODEL.id)?.savedUsd).toBeCloseTo(2.95, 6);
  });

  test("persists router_decision metrics in transcripts and aggregates them via SQLite readAnalytics & CSV", async () => {
    const env = tmpEnv();
    const cwd = join(env.root, "repo");
    mkdirSync(cwd);
    try {
      writeJson(join(env.rigwellHome, "settings.json"), {
        analytics: { prices: PRICES },
      });
      const files = createSession({ id: "router-savings-session", cwd });
      await appendAnalyticsMetric(files, {
        kind: "router_decision",
        selectedModel: FAST_MODEL.id,
        baselineModel: PREMIUM_MODEL.id,
        tier: "fast",
        score: 0.12,
        reason: "Routed fast turn to Claude Haiku Fast",
        inputTokens: 100_000,
        outputTokens: 20_000,
      });
      await appendAnalyticsMetric(files, {
        kind: "router_decision",
        selectedModel: BALANCED_MODEL.id,
        baselineModel: PREMIUM_MODEL.id,
        tier: "balanced",
        score: 0.48,
        reason: "Routed balanced turn to Claude Sonnet Balanced",
        selectedCostUsd: 0.6,
        baselineCostUsd: 3.0,
        savedUsd: 2.4,
      });

      expect(loadTranscript(files).unknownRecords).toBe(0);

      const report = readAnalytics({ session: files.id });
      expect(report.routerSavings.routedTurns).toBe(2);
      expect(report.routerSavings.tiers).toEqual({ fast: 1, balanced: 1, premium: 0 });
      expect(report.routerSavings.actualCostUsd).toBeCloseTo(0.65, 6);
      expect(report.routerSavings.baselineCostUsd).toBeCloseTo(6.0, 6);
      expect(report.routerSavings.savedUsd).toBeCloseTo(5.35, 6);
      expect(report.routerSavings.savingsPercent).toBeCloseTo(89.17, 1);
      expect(report.routerSavings.byModel.length).toBe(2);

      const filtered = readAnalytics({ session: files.id, model: FAST_MODEL.id });
      expect(filtered.routerSavings.routedTurns).toBe(1);
      expect(filtered.routerSavings.tiers).toEqual({ fast: 1, balanced: 0, premium: 0 });

      const csv = analyticsCsv(report);
      expect(csv).toContain('"router_savings","summary","routedTurns","2"');
      expect(csv).toContain('"router_savings","summary","savedUsd","5.35"');
    } finally {
      env.cleanup();
    }
  });
});
