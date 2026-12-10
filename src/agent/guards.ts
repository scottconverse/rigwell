// Loop guards (spec §4.2). The rules live in the loop, not the prompt; every threshold is a config value.
import type { ModelConfig, ToolUseBlock } from "../core/types.ts";
import { isLoopbackHost } from "../model-setup/core/util.ts";

export interface GuardConfig {
  /** Stream silent this long: dropped and retried. 240 s for vendor-hosted Anthropic, else 120 s (capped by llmRequestTimeout). */
  streamIdleTimeoutMs: number;
  /** One response may take this long (hard time limit); only the first cut is retried. */
  hardResponseLimitMs: number;
  /** Custom/local endpoints: how long the server may take to START a request (send response headers) before it is a stall. */
  queueWaitTimeoutMs: number;
  /** Responses with no visible output in a row before the turn stops. */
  emptyTurnStop: number;
  /** Same batch of tool calls with the same results: nudge at this count, stop at the next. */
  repeatNudgeAt: number;
  repeatStopAt: number;
  /** Output cycle: the tail of the answer is one block repeated at least this many times, over at least this many characters. */
  cycleMinRepeats: number;
  cycleMinChars: number;
  /** Model calls that must pass after a compaction before an automatic one may run again. */
  minCallsBetweenCompactions: number;
}

export const VENDOR_ANTHROPIC_IDLE_MS = 240_000;
export const DEFAULT_STREAM_IDLE_MS = 120_000;
export const DEFAULT_LLM_REQUEST_TIMEOUT_MS = 600_000;
export const DEFAULT_QUEUE_WAIT_TIMEOUT_MS = 900_000;

export const DEFAULT_GUARDS = {
  emptyTurnStop: 3,
  repeatNudgeAt: 3,
  repeatStopAt: 6,
  cycleMinRepeats: 8,
  cycleMinChars: 1_200,
  minCallsBetweenCompactions: 2,
} as const;

/** Settings shape (user settings.json): `llmRequestTimeout` (ms), `llmQueueWaitTimeout`, `llmQueueWaitEndpoints`, `loopGuards`. */
export interface GuardSettings {
  llmRequestTimeout?: number;
  /** Servers on this computer or the local network: how long to wait for the server to start a request (default 15 minutes). */
  llmQueueWaitTimeout?: number;
  /** Which endpoints get the queue-wait rule: "local" (default) or "all-custom" (every non-vendor endpoint). */
  llmQueueWaitEndpoints?: "local" | "all-custom";
  loopGuards?: Partial<GuardConfig>;
}

const posInt = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/** True when the model talks to the vendor's own Anthropic endpoint. */
export function isVendorHostedAnthropic(m: ModelConfig): boolean {
  if (m.provider !== "anthropic") return false;
  try { return new URL(m.baseUrl).hostname === "api.anthropic.com"; } catch { return false; }
}

/** Vendor cloud: Anthropic at api.anthropic.com, OpenAI at api.openai.com, Google, and anything on Bedrock. */
function isVendorCloud(m: ModelConfig): boolean {
  if (m.bedrock || m.provider === "bedrock-converse") return true;
  if (m.provider === "google") return true;
  if (isVendorHostedAnthropic(m)) return true;
  if (m.provider === "openai") {
    try { if (new URL(m.baseUrl).hostname === "api.openai.com") return true; } catch { /* not a URL */ }
  }
  return false;
}

function parseIPv4(host: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? parts : null;
}

/** Eight 16-bit groups, or null. Handles `::` compression; no zone ids, no embedded IPv4. */
function parseIPv6(host: string): number[] | null {
  if (!host.includes(":")) return null;
  let h = host.split("%")[0]!;
  if (h.includes(":::")) return null;
  const [head = "", tail = ""] = h.includes("::") ? h.split("::") : [h, ""];
  if (h.split("::").length > 2) return null;
  const groups = (s: string) => (s ? s.split(":") : []);
  const left = groups(head);
  const right = groups(tail);
  if (!h.includes("::") && left.length !== 8) return null;
  if (h.includes("::") && left.length + right.length >= 8) return null;
  const parsed = [...left.map((g) => parseInt(g, 16)), ...right.map((g) => parseInt(g, 16))];
  if (parsed.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  if (!h.includes("::")) return parsed;
  return [...parsed.slice(0, left.length), ...new Array(8 - parsed.length).fill(0), ...parsed.slice(left.length)];
}

/** True when `hostname` names this computer or a private/local network (no DNS lookups). */
export function isLocalHost(hostname: string): boolean {
  const bare = hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  const h = bare.toLowerCase().replace(/\.$/, "");
  if (isLoopbackHost(hostname)) return true;
  if (h.endsWith(".localhost")) return true;
  if (h.endsWith(".local") || h.endsWith(".ts.net")) return true;
  if (h === "0.0.0.0") return true;
  const v4 = parseIPv4(h);
  if (v4) {
    const [a, b] = v4 as [number, number, number, number];
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  const v6 = parseIPv6(h);
  if (v6) {
    return (v6[0]! & 0xffc0) === 0xfe80 // fe80::/10
      || (v6[0]! & 0xfe00) === 0xfc00; // fc00::/7
  }
  return false;
}

/**
 * True when the model's base URL is a server on this computer or the local network (localhost, private IPv4/IPv6,
 * mDNS `.local`, Tailscale). Cloud endpoints — vendor or third-party OpenAI-compatible — are not local.
 */
export function isLocalEndpoint(m: ModelConfig): boolean {
  try { return isLocalHost(new URL(m.baseUrl).hostname); } catch { return false; }
}

/**
 * Whether the queue-wait rule (no idle kill before headers, hard limit from headers, llama-server progress) applies.
 * Default: local endpoints only. `llmQueueWaitEndpoints: "all-custom"` opts in every non-vendor endpoint.
 */
export function usesQueueWaitRules(m: ModelConfig, s?: GuardSettings): boolean {
  if (isVendorCloud(m)) return false;
  if (s?.llmQueueWaitEndpoints === "all-custom") return true;
  return isLocalEndpoint(m);
}

export function resolveGuards(s: GuardSettings | undefined, model?: ModelConfig): GuardConfig {
  const o = s?.loopGuards ?? {};
  const requestTimeout = posInt(s?.llmRequestTimeout) ? s!.llmRequestTimeout! : DEFAULT_LLM_REQUEST_TIMEOUT_MS;
  const queueWait = posInt(s?.llmQueueWaitTimeout) ? s!.llmQueueWaitTimeout! : DEFAULT_QUEUE_WAIT_TIMEOUT_MS;
  const idle = posInt(o.streamIdleTimeoutMs)
    ? o.streamIdleTimeoutMs
    : model && isVendorHostedAnthropic(model)
      ? VENDOR_ANTHROPIC_IDLE_MS
      : Math.min(DEFAULT_STREAM_IDLE_MS, requestTimeout);
  const pick = <K extends keyof typeof DEFAULT_GUARDS>(k: K): number => (posInt(o[k]) ? (o[k] as number) : DEFAULT_GUARDS[k]);
  return {
    streamIdleTimeoutMs: idle,
    hardResponseLimitMs: posInt(o.hardResponseLimitMs) ? o.hardResponseLimitMs : requestTimeout,
    queueWaitTimeoutMs: queueWait,
    emptyTurnStop: pick("emptyTurnStop"), repeatNudgeAt: pick("repeatNudgeAt"), repeatStopAt: pick("repeatStopAt"),
    cycleMinRepeats: pick("cycleMinRepeats"), cycleMinChars: pick("cycleMinChars"),
    minCallsBetweenCompactions: pick("minCallsBetweenCompactions"),
  };
}

// ---------- repeated identical tool calls ----------

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/** Drops values that differ on every run without meaning anything (ids, durations), so a repeated call compares equal. */
function stable(result: string): string {
  return result
    .replace(/\b(scr|job)_[0-9a-f]{12}\b/g, "$1_*")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "*")
    .replace(/"(durationMs|duration_ms|elapsedMs)":\s*\d+/g, '"$1":0');
}

/** Counts consecutive batches with the same calls (names + arguments) AND the same results. New results reset the count. */
export class RepeatTracker {
  private key = "";
  count = 0;

  /** Records one finished batch. Returns the number of identical batches in a row, this one included. */
  record(calls: ToolUseBlock[], results: string[]): number {
    const k = canonical(calls.map((c) => [c.name, c.input])) + "|" + canonical(results.map(stable));
    this.count = k === this.key ? this.count + 1 : 1;
    this.key = k;
    return this.count;
  }

  reset() { this.key = ""; this.count = 0; }
}

// ---------- output cycles ----------

/** Smallest period of `s` (length minus the longest border), by the KMP prefix function. */
function smallestPeriod(s: string): number {
  const f = new Int32Array(s.length);
  for (let i = 1, k = 0; i < s.length; i++) {
    while (k > 0 && s[i] !== s[k]) k = f[k - 1]!;
    if (s[i] === s[k]) k++;
    f[i] = k;
  }
  return s.length - f[s.length - 1]!;
}

export interface Cycle { length: number; repeats: number }

/**
 * Looks at the tail of streamed text for one block repeating: the last W characters (W = min chars, then doubled up to
 * 8x) are periodic with period p, and W / p reaches the repeat threshold. Call it every few hundred characters.
 */
export function detectCycle(text: string, minChars: number, minRepeats: number): Cycle | null {
  for (let w = minChars; w <= minChars * 8; w *= 2) {
    if (text.length < w) break;
    const tail = text.slice(-w);
    const p = smallestPeriod(tail);
    if (p <= w / minRepeats) return { length: p, repeats: Math.floor(w / p) };
  }
  return null;
}
