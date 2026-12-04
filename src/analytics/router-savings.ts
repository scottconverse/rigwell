import { estimateRouterSavings, type ComplexityTier } from "../agent/router.ts";
import type { Price } from "../eval/types.ts";

export interface RouterDecisionRecord {
  selectedModel: string;
  baselineModel: string;
  tier: ComplexityTier;
  score?: number;
  reason?: string;
  inputTokens?: number;
  outputTokens?: number;
  selectedCostUsd?: number;
  baselineCostUsd?: number;
  savedUsd?: number;
}

export interface RouterModelBreakdown {
  model: string;
  turns: number;
  tiers: Record<ComplexityTier, number>;
  actualCostUsd: number;
  baselineCostUsd: number;
  savedUsd: number;
  savingsPercent: number;
}

export interface RouterSavingsSummary {
  routedTurns: number;
  tiers: Record<ComplexityTier, number>;
  actualCostUsd: number;
  baselineCostUsd: number;
  savedUsd: number;
  savingsPercent: number;
  byModel: RouterModelBreakdown[];
}

const finiteNonNeg = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;

function pct(saved: number, baseline: number): number {
  if (baseline <= 0) return 0;
  return Math.round((saved / baseline) * 10000) / 100;
}

function resolveRecordCosts(
  rec: RouterDecisionRecord,
  prices?: Record<string, Price>,
): { actual: number; baseline: number; saved: number } {
  const explicitActual = finiteNonNeg(rec.selectedCostUsd);
  const explicitBaseline = finiteNonNeg(rec.baselineCostUsd);
  const explicitSaved = finiteNonNeg(rec.savedUsd);

  if (explicitActual !== undefined && explicitBaseline !== undefined) {
    const saved = explicitSaved ?? Math.max(0, explicitBaseline - explicitActual);
    return { actual: explicitActual, baseline: explicitBaseline, saved };
  }

  const inputTokens = finiteNonNeg(rec.inputTokens);
  const outputTokens = finiteNonNeg(rec.outputTokens);
  if (inputTokens !== undefined || outputTokens !== undefined) {
    const est = estimateRouterSavings({
      selectedModel: rec.selectedModel,
      baselineModel: rec.baselineModel,
      inputTokens: inputTokens ?? 0,
      outputTokens: outputTokens ?? 0,
      prices,
    });
    return {
      actual: explicitActual ?? est.selectedCostUsd,
      baseline: explicitBaseline ?? est.baselineCostUsd,
      saved: explicitSaved ?? est.savedUsd,
    };
  }

  if (explicitSaved !== undefined) {
    const actual = explicitActual ?? 0;
    const baseline = explicitBaseline ?? actual + explicitSaved;
    return { actual, baseline, saved: explicitSaved };
  }

  return { actual: explicitActual ?? 0, baseline: explicitBaseline ?? 0, saved: 0 };
}

/**
 * Aggregates router_decision analytics records into a RouterSavingsSummary.
 */
export function aggregateRouterSavings(
  records: RouterDecisionRecord[],
  prices?: Record<string, Price>,
): RouterSavingsSummary {
  const tiers: Record<ComplexityTier, number> = { fast: 0, balanced: 0, premium: 0 };
  let routedTurns = 0;
  let actualCostUsd = 0;
  let baselineCostUsd = 0;
  let savedUsd = 0;

  const byModelMap = new Map<
    string,
    { model: string; turns: number; tiers: Record<ComplexityTier, number>; actualCostUsd: number; baselineCostUsd: number; savedUsd: number }
  >();

  for (const rec of records) {
    if (!rec || typeof rec.selectedModel !== "string" || typeof rec.baselineModel !== "string") continue;
    if (rec.tier !== "fast" && rec.tier !== "balanced" && rec.tier !== "premium") continue;

    const { actual, baseline, saved } = resolveRecordCosts(rec, prices);
    routedTurns++;
    tiers[rec.tier]++;
    actualCostUsd += actual;
    baselineCostUsd += baseline;
    savedUsd += saved;

    let entry = byModelMap.get(rec.selectedModel);
    if (!entry) {
      entry = {
        model: rec.selectedModel,
        turns: 0,
        tiers: { fast: 0, balanced: 0, premium: 0 },
        actualCostUsd: 0,
        baselineCostUsd: 0,
        savedUsd: 0,
      };
      byModelMap.set(rec.selectedModel, entry);
    }
    entry.turns++;
    entry.tiers[rec.tier]++;
    entry.actualCostUsd += actual;
    entry.baselineCostUsd += baseline;
    entry.savedUsd += saved;
  }

  const byModel: RouterModelBreakdown[] = [...byModelMap.values()]
    .sort((a, b) => b.turns - a.turns || a.model.localeCompare(b.model))
    .map((m) => ({
      ...m,
      savingsPercent: pct(m.savedUsd, m.baselineCostUsd),
    }));

  return {
    routedTurns,
    tiers,
    actualCostUsd,
    baselineCostUsd,
    savedUsd,
    savingsPercent: pct(savedUsd, baselineCostUsd),
    byModel,
  };
}
