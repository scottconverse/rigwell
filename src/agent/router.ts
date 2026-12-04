// Automatic model routing (spec §4.5). The model id "auto" runs a small classifier model per request over the
// configured candidates, picks the cheapest one that clears the quality bar, and keeps the rest as score-ordered
// fallbacks. The classifier prompt is Rigwell's own (prompts.md has none).
import type { Message, ModelConfig, ModelRequest, StreamEvent } from "../core/types.ts";
import { costOf } from "../eval/cost.ts";
import type { Price } from "../eval/types.ts";
import { estimateTokens } from "./budget.ts";
import { parseFallbackModels } from "./fallback-config.ts";

export const AUTO_MODEL_ID = "auto";

export interface RouterCandidate {
  /** Model id from customModels (e.g. "custom:Fast-0"). */
  model: string;
  /** One line the classifier reads. */
  description: string;
  /** Relative input cost; the cheapest qualifying candidate wins. */
  inputCost: number;
}

export interface RouterConfig {
  /** Model id of the classifier (a small cheap model). */
  classifierModel: string;
  candidates: RouterCandidate[];
  /** Fitness bar, default 0.7. */
  threshold?: number;
  /** Classifier timeout, default 10 s. */
  timeoutMs?: number;
}

export type RouteReason = "policy" | "hard" | "routine" | "task_fit" | "fallback";

export interface RouteChoice {
  modelId: string;
  reason: RouteReason;
  scores: Record<string, number>;
  fallbacks: string[];
}

export const ROUTER_INPUT_TOKENS = 16_000;
export const ROUTER_MAX_OUTPUT = 8_192;

const cut = (s: string, n = 2000) => (s.length <= n * 2 ? s : `${s.slice(0, n)}\n[... cut ...]\n${s.slice(-n)}`);

function textOf(m: Message): string {
  return m.content.map((b) => {
    switch (b.type) {
      case "text": return b.text;
      case "tool_use": return `[tool call ${b.name}] ${JSON.stringify(b.input)}`;
      case "tool_result": return `[tool result] ${b.content}`;
      default: return "";
    }
  }).filter(Boolean).join("\n");
}

/**
 * Classifier input in priority order within the token budget: the turn context (the latest user prompt), the last 6
 * messages, the last 8 tool calls. Long text keeps its first and last 2,000 characters.
 */
export function classifierInput(messages: Message[], budgetTokens = ROUTER_INPUT_TOKENS): string {
  const visible = messages.filter((m) => m.visibility !== "user_only");
  const prompt = [...visible].reverse().find((m) => m.role === "user" && !m.content.some((b) => b.type === "tool_result") && !/^(context-|notice-|deferred-)/.test(m.id));
  const parts: string[] = [];
  let used = 0;
  const add = (label: string, body: string): boolean => {
    const text = `## ${label}\n${cut(body)}\n`;
    const t = estimateTokens(text.length);
    if (used + t > budgetTokens) return false;
    used += t;
    parts.push(text);
    return true;
  };
  if (prompt) add("Current request", textOf(prompt));
  const calls = visible.flatMap((m) => m.content.filter((b) => b.type === "tool_use")).slice(-8) as Extract<Message["content"][number], { type: "tool_use" }>[];
  for (const c of calls.reverse()) if (!add("Recent tool call", `${c.name} ${JSON.stringify(c.input)}`)) break;
  for (const m of visible.slice(-6).reverse()) if (!add(`Recent ${m.role} message`, textOf(m))) break;
  return parts.join("\n");
}

export const ROUTER_SYSTEM =
  "You rate how well each candidate model fits the next step of a coding session. For every candidate give a fitness score from 0 to 1 (1 = clearly capable, 0 = cannot do it), a short label, and a one-line reason. Reply with JSON only, in this shape: {\"scores\":{\"<candidate id>\":{\"score\":0.0,\"label\":\"...\",\"reason\":\"...\"}}}";

export function classifierMessages(c: RouterConfig, input: string): Message[] {
  const list = c.candidates.map((x) => `- ${x.model}: ${x.description}`).join("\n");
  return [{ id: "router-request", role: "user", content: [{ type: "text", text: `Candidates:\n${list}\n\nSession so far:\n${input}` }] }];
}

/** Scores from the classifier's reply. Recovers from fences, prose around the JSON, and bare "id": number pairs. */
export function parseScores(reply: string, ids: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  const fromObj = (o: any) => {
    const scores = o?.scores ?? o;
    if (!scores || typeof scores !== "object") return;
    for (const id of ids) {
      const v = scores[id];
      const n = typeof v === "number" ? v : typeof v?.score === "number" ? v.score : undefined;
      if (n !== undefined && Number.isFinite(n)) out[id] = Math.max(0, Math.min(1, n));
    }
  };
  const tryParse = (s: string) => { try { return JSON.parse(s); } catch { return undefined; } };
  const first = reply.indexOf("{"), last = reply.lastIndexOf("}");
  if (first >= 0 && last > first) fromObj(tryParse(reply.slice(first, last + 1)));
  if (Object.keys(out).length === 0) {
    for (const id of ids) {
      const esc = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const m = new RegExp(`"?${esc}"?\\s*[:=]\\s*(?:\\{[^}]*?"?score"?\\s*:\\s*)?([01](?:\\.\\d+)?)`).exec(reply);
      if (m) out[id] = Math.max(0, Math.min(1, Number(m[1])));
    }
  }
  return out;
}

/** The pick rule: cheapest candidate at or above the bar (ties: higher score); else the best; all zero: the first. */
export function pickRoute(c: RouterConfig, scores: Record<string, number>): RouteChoice {
  const bar = c.threshold ?? 0.7;
  const list = c.candidates;
  const s = (id: string) => scores[id] ?? 0;
  const byScore = (a: RouterCandidate, b: RouterCandidate) => s(b.model) - s(a.model);
  let chosen: RouterCandidate;
  let reason: RouteReason;
  const ok = list.filter((x) => s(x.model) >= bar);
  if (list.length === 1) { chosen = list[0]!; reason = "policy"; }
  else if (ok.length) {
    chosen = [...ok].sort((a, b) => a.inputCost - b.inputCost || s(b.model) - s(a.model))[0]!;
    reason = ok.length / list.length >= 0.75 ? "routine" : "task_fit";
  } else if (list.every((x) => s(x.model) === 0)) { chosen = list[0]!; reason = "hard"; }
  else { chosen = [...list].sort(byScore)[0]!; reason = "hard"; }
  return {
    modelId: chosen.model, reason, scores: Object.fromEntries(list.map((x) => [x.model, s(x.model)])),
    fallbacks: list.filter((x) => x !== chosen).sort(byScore).map((x) => x.model),
  };
}

export interface ClassifyDeps {
  resolveModel: (id: string) => ModelConfig | undefined;
  stream: (model: ModelConfig, req: ModelRequest) => AsyncIterable<StreamEvent>;
}

/** Runs the classifier and picks. Any failure falls back to the first candidate (reason "fallback"). */
export async function route(c: RouterConfig, messages: Message[], deps: ClassifyDeps, signal?: AbortSignal): Promise<RouteChoice> {
  const ids = c.candidates.map((x) => x.model);
  const fallback = (): RouteChoice => ({ modelId: ids[0]!, reason: "fallback", scores: {}, fallbacks: ids.slice(1) });
  if (!ids.length) throw new Error("auto routing has no candidates");
  if (ids.length === 1) return pickRoute(c, {});
  const model = deps.resolveModel(c.classifierModel);
  if (!model) return fallback();
  const req: ModelRequest = {
    model, sessionId: "router", system: [ROUTER_SYSTEM], tools: [], messages: classifierMessages(c, classifierInput(messages)),
    maxOutputTokens: ROUTER_MAX_OUTPUT, reasoningEffort: "low", signal,
    limits: { hardLimitMs: c.timeoutMs ?? 10_000, idleTimeoutMs: c.timeoutMs ?? 10_000 },
  };
  try {
    let text = "";
    for await (const ev of deps.stream(model, req)) {
      if (ev.type === "message_done") text = ev.content.filter((b) => b.type === "text").map((b: any) => b.text).join("");
    }
    const scores = parseScores(text, ids);
    return Object.keys(scores).length ? pickRoute(c, scores) : fallback();
  } catch {
    return fallback();
  }
}

// ---------- Local Task-Complexity & Cost-Aware Auto-Model Router (Tier 2.4) ----------

export type ComplexityTier = "fast" | "balanced" | "premium";

export interface TurnComplexityInput {
  prompt: string;
  historyTurns?: number;
  toolCount?: number;
  hasImages?: boolean;
}

export interface TurnComplexityResult {
  tier: ComplexityTier;
  score: number;
  reasons: string[];
}

const HIGH_COMPLEXITY_RE =
  /\b(architect(?:ure)?|refactor(?:ing)?|migrat(?:e|ion)|security|vulnerabilit(?:y|ies)|race condition|deadlock|concurren(?:t|cy)|distributed|performance|optimi[sz](?:e|ation)|algorithm|design doc|rfc|system design|root cause|memory leak|multi-file|across the codebase|end-to-end|from scratch|formal proof|protocol)\b/gi;

const MEDIUM_COMPLEXITY_RE =
  /\b(implement|debug|investigate|unit test|integration test|tests?|explain|review|compare|analy[sz]e|plan|fix bug|feature|api|database|schema|query|typescript|endpoint|middleware|pipeline|state machine)\b/gi;

const SIMPLE_TASK_RE =
  /\b(typo|rename|format|lint|hello|hi|thanks|thank you|what is|what does|summari[sz]e|tl;?dr|commit message|one-liner|convert)\b/i;

const STACK_TRACE_RE =
  /(?:\bat\s+\S+\s*\([^)]+:\d+:\d+\)|Traceback \(most recent call last\)|\b(?:TypeError|ReferenceError|SyntaxError|RangeError|Error|Exception):)/;

/**
 * Deterministic local complexity classifier for a turn.
 * Scores in [0, 1]: < 0.35 -> "fast", [0.35, 0.68) -> "balanced", >= 0.68 -> "premium".
 */
export function classifyTurnComplexity(input: TurnComplexityInput): TurnComplexityResult {
  const prompt = (input.prompt ?? "").trim();
  const historyTurns = Math.max(0, Number.isFinite(input.historyTurns) ? input.historyTurns! : 0);
  const toolCount = Math.max(0, Number.isFinite(input.toolCount) ? input.toolCount! : 0);
  const hasImages = input.hasImages === true;

  let score = 0.15;
  const reasons: string[] = [];

  if (prompt.length > 2000) {
    score += 0.35;
    reasons.push("very long prompt");
  } else if (prompt.length > 800) {
    score += 0.25;
    reasons.push("long prompt");
  } else if (prompt.length > 250) {
    score += 0.15;
    reasons.push("moderate prompt length");
  }

  const fenceCount = Math.floor((prompt.match(/```/g) ?? []).length / 2);
  const hasDiff = /^@@\s|^\+\+\+\s|^---\s/m.test(prompt);
  if (fenceCount >= 2) {
    score += 0.25;
    reasons.push("multiple code blocks");
  } else if (fenceCount === 1 || hasDiff) {
    score += 0.15;
    reasons.push("contains code or diff");
  }

  if (STACK_TRACE_RE.test(prompt)) {
    score += 0.15;
    reasons.push("contains stack trace or error");
  }

  const highMatches = new Set((prompt.match(HIGH_COMPLEXITY_RE) ?? []).map((s) => s.toLowerCase()));
  const mediumMatches = new Set((prompt.match(MEDIUM_COMPLEXITY_RE) ?? []).map((s) => s.toLowerCase()));

  if (highMatches.size >= 2) {
    score += 0.4;
    reasons.push("complex engineering task");
  } else if (highMatches.size === 1) {
    score += 0.28;
    reasons.push("high-complexity engineering keyword");
  }

  if (mediumMatches.size >= 1) {
    score += 0.2;
    reasons.push("implementation or analysis task");
  } else if (highMatches.size === 0 && SIMPLE_TASK_RE.test(prompt)) {
    score -= 0.1;
    reasons.push("simple routine request");
  }

  const bulletCount = (prompt.match(/^\s*(?:[-*]|\d+\.)\s+/gm) ?? []).length;
  const questionCount = (prompt.match(/\?/g) ?? []).length;
  if (bulletCount >= 3 || questionCount >= 2) {
    score += 0.15;
    reasons.push("multi-step or multi-part request");
  }

  if (historyTurns >= 10) {
    score += 0.2;
    reasons.push("deep conversation history");
  } else if (historyTurns >= 4) {
    score += 0.1;
    reasons.push("multi-turn context");
  }

  if (toolCount >= 8) {
    score += 0.25;
    reasons.push("heavy tool usage");
  } else if (toolCount >= 3) {
    score += 0.12;
    reasons.push("moderate tool usage");
  }

  if (hasImages) {
    score += 0.25;
    reasons.push("includes visual/image input");
  }

  const clamped = Math.round(Math.max(0, Math.min(1, score)) * 1000) / 1000;
  const tier: ComplexityTier = clamped >= 0.68 ? "premium" : clamped >= 0.35 ? "balanced" : "fast";
  if (reasons.length === 0) reasons.push("baseline simple prompt");
  return { tier, score: clamped, reasons };
}

const FAST_MODEL_RE = /\b(haiku|mini|nano|flash|lite|small|fast|cheap|instant|turbo|8b|7b|3b|1b|local|ollama)\b/i;
const PREMIUM_MODEL_RE = /\b(opus|o1|o3|pro|ultra|max|large|405b|strong|premium|flagship|reasoning|gpt-5)\b/i;

const DEFAULT_TIER_PRICES: Record<ComplexityTier, Price> = {
  fast: { inputPerMtok: 0.25, cachedInputPerMtok: 0.03, outputPerMtok: 1.25 },
  balanced: { inputPerMtok: 3, cachedInputPerMtok: 0.3, outputPerMtok: 15 },
  premium: { inputPerMtok: 15, cachedInputPerMtok: 1.5, outputPerMtok: 75 },
};

const TIER_RANK: Record<ComplexityTier, number> = { fast: 0, balanced: 1, premium: 2 };

export function inferModelTier(modelOrId: string | Pick<ModelConfig, "id" | "model" | "displayName">): ComplexityTier {
  const label = typeof modelOrId === "string"
    ? modelOrId
    : `${modelOrId.id} ${modelOrId.model} ${modelOrId.displayName}`;
  if (FAST_MODEL_RE.test(label)) return "fast";
  if (PREMIUM_MODEL_RE.test(label)) return "premium";
  return "balanced";
}

export function inferModelPrice(modelOrId: string | Pick<ModelConfig, "id" | "model" | "displayName">): Price {
  return DEFAULT_TIER_PRICES[inferModelTier(modelOrId)];
}

function resolvePrice(modelOrId: string | Pick<ModelConfig, "id" | "model" | "displayName">, prices?: Record<string, Price>): Price {
  if (prices) {
    if (typeof modelOrId === "string") {
      if (prices[modelOrId]) return prices[modelOrId]!;
    } else {
      if (prices[modelOrId.id]) return prices[modelOrId.id]!;
      if (prices[modelOrId.model]) return prices[modelOrId.model]!;
    }
  }
  return inferModelPrice(modelOrId);
}

/** Blended USD cost per 1,000 tokens (750 input + 250 output). */
function blendedPer1k(price: Price): number {
  return costOf({ input: 750, output: 250, cacheRead: 0, cacheCreation: 0 }, price);
}

export interface RoutedModelSelection {
  selected: ModelConfig;
  baseline: ModelConfig;
  tier: ComplexityTier;
  estimatedSavingsPer1kTokens: number;
  reason: string;
}

export function selectRoutedModel(opts: {
  complexity: TurnComplexityResult;
  models: ModelConfig[];
  fallbackPool?: string[];
  preferredPremiumId?: string;
  prices?: Record<string, Price>;
}): RoutedModelSelection {
  const routable = opts.models.filter((m) => m.id !== AUTO_MODEL_ID);
  if (routable.length === 0) throw new Error("No routable models configured");

  const validFallbackIds = opts.fallbackPool?.length ? parseFallbackModels(opts.fallbackPool) : [];
  let pool: ModelConfig[] = routable;
  if (validFallbackIds.length > 0) {
    const byId = new Map(routable.map((m) => [m.id, m]));
    const matched = validFallbackIds.map((id) => byId.get(id)).filter((m): m is ModelConfig => !!m);
    if (opts.preferredPremiumId && byId.has(opts.preferredPremiumId) && !matched.some((m) => m.id === opts.preferredPremiumId)) {
      matched.push(byId.get(opts.preferredPremiumId)!);
    }
    if (matched.length > 0) pool = matched;
  }

  const needsImages = opts.complexity.reasons.includes("includes visual/image input");
  const eligible = needsImages && pool.some((m) => !m.noImageSupport)
    ? pool.filter((m) => !m.noImageSupport)
    : pool;

  const ranked = [...eligible].sort((a, b) => {
    const aCost = blendedPer1k(resolvePrice(a, opts.prices));
    const bCost = blendedPer1k(resolvePrice(b, opts.prices));
    if (aCost !== bCost) return aCost - bCost;
    const aRank = a.id === opts.preferredPremiumId ? 3 : TIER_RANK[inferModelTier(a)];
    const bRank = b.id === opts.preferredPremiumId ? 3 : TIER_RANK[inferModelTier(b)];
    return aRank - bRank;
  });

  const preferredBaseline = opts.preferredPremiumId
    ? routable.find((m) => m.id === opts.preferredPremiumId)
    : undefined;
  const baseline = preferredBaseline ?? ranked[ranked.length - 1]!;

  let selected: ModelConfig;
  if (opts.complexity.tier === "fast") {
    selected = ranked[0]!;
  } else if (opts.complexity.tier === "premium") {
    selected = eligible.find((m) => m.id === baseline.id) ?? ranked[ranked.length - 1]!;
  } else {
    const balancedCandidates = ranked.filter((m) => inferModelTier(m) === "balanced");
    if (balancedCandidates.length > 0) {
      selected = balancedCandidates[0]!;
    } else if (ranked.length >= 3) {
      selected = ranked[Math.floor(ranked.length / 2)]!;
    } else {
      selected = ranked[ranked.length - 1]!;
    }
  }

  const baselinePer1k = blendedPer1k(resolvePrice(baseline, opts.prices));
  const selectedPer1k = blendedPer1k(resolvePrice(selected, opts.prices));
  const estimatedSavingsPer1kTokens = selected.id === baseline.id
    ? 0
    : Math.max(0, Math.round((baselinePer1k - selectedPer1k) * 1e6) / 1e6);

  const selectedLabel = selected.displayName || selected.id;
  const baselineLabel = baseline.displayName || baseline.id;
  const reason = selected.id === baseline.id
    ? `Selected ${selectedLabel} for ${opts.complexity.tier} turn (score ${opts.complexity.score.toFixed(2)})`
    : `Routed ${opts.complexity.tier} turn (score ${opts.complexity.score.toFixed(2)}) to ${selectedLabel} instead of ${baselineLabel}`;

  return {
    selected,
    baseline,
    tier: opts.complexity.tier,
    estimatedSavingsPer1kTokens,
    reason,
  };
}

export interface RouterSavingsEstimate {
  selectedCostUsd: number;
  baselineCostUsd: number;
  savedUsd: number;
}

export function estimateRouterSavings(opts: {
  selectedModel: string;
  baselineModel: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  prices?: Record<string, Price>;
}): RouterSavingsEstimate {
  const clean = (n: number | undefined) => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : 0);
  const counts = {
    input: clean(opts.inputTokens),
    output: clean(opts.outputTokens),
    cacheRead: clean(opts.cacheReadTokens),
    cacheCreation: clean(opts.cacheCreationTokens),
  };
  const selectedCostUsd = costOf(counts, resolvePrice(opts.selectedModel, opts.prices));
  const baselineCostUsd = costOf(counts, resolvePrice(opts.baselineModel, opts.prices));
  const savedUsd = opts.selectedModel === opts.baselineModel ? 0 : Math.max(0, baselineCostUsd - selectedCostUsd);
  return { selectedCostUsd, baselineCostUsd, savedUsd };
}

/**
 * Builds a local RouterConfig from Rigwell's configured custom models and optional fallbackModels,
 * allowing AUTO_MODEL_ID ("auto") to work locally without Factory Cloud.
 */
export function buildLocalRouterConfig(opts: {
  models: ModelConfig[];
  fallbackPool?: string[];
  preferredPremiumId?: string;
  prices?: Record<string, Price>;
}): RouterConfig | undefined {
  const routable = opts.models.filter((m) => m.id !== AUTO_MODEL_ID);
  if (routable.length === 0) return undefined;

  const validFallbackIds = opts.fallbackPool?.length ? parseFallbackModels(opts.fallbackPool) : [];
  let pool = routable;
  if (validFallbackIds.length > 0) {
    const byId = new Map(routable.map((m) => [m.id, m]));
    const matched = validFallbackIds.map((id) => byId.get(id)).filter((m): m is ModelConfig => !!m);
    if (opts.preferredPremiumId && byId.has(opts.preferredPremiumId) && !matched.some((m) => m.id === opts.preferredPremiumId)) {
      matched.push(byId.get(opts.preferredPremiumId)!);
    }
    if (matched.length > 0) pool = matched;
  }

  const ranked = [...pool].sort((a, b) => blendedPer1k(resolvePrice(a, opts.prices)) - blendedPer1k(resolvePrice(b, opts.prices)));
  return {
    classifierModel: ranked[0]!.id,
    candidates: ranked.map((m) => {
      const tier = inferModelTier(m);
      const price = resolvePrice(m, opts.prices);
      return {
        model: m.id,
        description: `${m.displayName || m.model} (${tier} tier)`,
        inputCost: price.inputPerMtok,
      };
    }),
  };
}

/**
 * Runs the local heuristic auto-router directly over conversation messages and configured models,
 * returning both a standard RouteChoice and the full complexity + savings selection metadata.
 */
export function routeLocally(opts: {
  messages: Message[];
  models: ModelConfig[];
  fallbackPool?: string[];
  preferredPremiumId?: string;
  prices?: Record<string, Price>;
}): { choice: RouteChoice; selection: RoutedModelSelection; complexity: TurnComplexityResult } {
  const visible = opts.messages.filter((m) => m.visibility !== "user_only");
  const latestUser = [...visible].reverse().find(
    (m) => m.role === "user" && !m.content.some((b) => b.type === "tool_result") && !/^(context-|notice-|deferred-)/.test(m.id),
  );
  const prompt = latestUser ? textOf(latestUser) : "";
  const historyTurns = visible.filter((m) => m.role === "user" && !m.content.some((b) => b.type === "tool_result")).length;
  const toolCount = visible.reduce((sum, m) => sum + m.content.filter((b) => b.type === "tool_use").length, 0);
  const hasImages = visible.some((m) =>
    m.content.some((b) => b.type === "image" || (b.type === "tool_result" && !!b.images?.length)),
  );

  const complexity = classifyTurnComplexity({ prompt, historyTurns, toolCount, hasImages });
  const selection = selectRoutedModel({
    complexity,
    models: opts.models,
    fallbackPool: opts.fallbackPool,
    preferredPremiumId: opts.preferredPremiumId,
    prices: opts.prices,
  });

  const fallbacks = opts.models
    .filter((m) => m.id !== AUTO_MODEL_ID && m.id !== selection.selected.id)
    .sort((a, b) => blendedPer1k(resolvePrice(b, opts.prices)) - blendedPer1k(resolvePrice(a, opts.prices)))
    .map((m) => m.id);

  const reason: RouteReason = selection.tier === "fast" ? "routine" : selection.tier === "premium" ? "hard" : "task_fit";
  const choice: RouteChoice = {
    modelId: selection.selected.id,
    reason,
    scores: { [selection.selected.id]: complexity.score },
    fallbacks,
  };
  return { choice, selection, complexity };
}
