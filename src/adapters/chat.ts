// OpenAI-compatible Chat Completions adapter, provider "generic-chat-completion-api" (spec 4.6.1, 4.6.6).
import {
  ModelError,
  type ContentBlock, type Message, type ModelAdapter, type ModelConfig, type ModelRequest, type StreamEvent, type TokenUsage,
} from "../core/types.ts";
import { midStreamBreak } from "./errors.ts";
import { DEFAULT_TIMEOUT_MS, apiUrl, safeJson, sseRequest } from "./sse.ts";
import { oauthHeaders } from "../auth/headers.ts";

type ReasoningField = "reasoning" | "reasoning_content";
type Obj = Record<string, unknown>;

/** Marker stored in ThinkingBlock.signatureProvider for blocks this adapter produced. */
export const CHAT_SIGNATURE_PROVIDER = "chat";

/** How the profile sends earlier reasoning back: under a field, as `thinking` content parts, or not at all. */
type Replay = "field" | "thinking_parts" | "none";

export interface ChatProfile {
  replay: Replay;
  /** Forced reasoning field name (otherwise the one seen in the stream, else reasoning_content). */
  reasoningField?: ReasoningField;
  /** Gemini thought_signature is read from delta.extra_content.google and replayed the same way. */
  thoughtSignature?: boolean;
  /** Body fields this provider does not accept. */
  unsupported?: string[];
  /** Extra body fields derived from the reasoning effort (lowest precedence). */
  reasoningParams?: (effort: string | undefined) => Obj;
}

const isOff = (e: string | undefined) => !e || e === "off" || e === "none";

/** llama-server `GET /props` chat_template_caps: effort levels the loaded template accepts/rejects. */
export interface ReasoningCaps { levels: string[]; rejected: string[] }

/** Effort scale used to pick a replacement when the template rejects the requested level. */
const EFFORT_SCALE = ["minimal", "low", "medium", "high", "xhigh", "max"];

/**
 * Nearest accepted level to `eff` on EFFORT_SCALE; a tie picks the higher one. Unknown level names are ignored,
 * and an empty accepted list means "send nothing".
 */
function nearestLevel(eff: string, levels: string[]): string | undefined {
  const at = EFFORT_SCALE.indexOf(eff);
  if (at < 0) return undefined;
  let best: string | undefined;
  let bestAt = -1, bestDist = Infinity;
  for (const lvl of levels) {
    const i = EFFORT_SCALE.indexOf(lvl);
    if (i < 0) continue;
    const d = Math.abs(i - at);
    if (d < bestDist || (d === bestDist && i > bestAt)) { best = lvl; bestAt = i; bestDist = d; }
  }
  return best;
}

/** Per api-provider quirk profiles (spec 4.6.6). */
export const CHAT_PROFILES: Record<string, ChatProfile> = {
  default: { replay: "field" },
  mistral: { replay: "thinking_parts", reasoningField: "reasoning_content" },
  together: {
    replay: "none", reasoningField: "reasoning_content",
    reasoningParams: (e) => (e === undefined ? {} : { reasoning: { enabled: !isOff(e) } }),
  },
  baseten: {
    replay: "none",
    reasoningParams: (e) => (e === undefined ? {} : {
      chat_template_args: { enable_thinking: !isOff(e) },
      ...(isOff(e) ? { reasoning_effort: "low" } : {}),
    }),
  },
  databricks: { replay: "field", unsupported: ["background", "previous_response_id", "store"] },
  google: { replay: "field", thoughtSignature: true },
};

export function profileFor(apiProvider: string | undefined): ChatProfile {
  return (apiProvider && CHAT_PROFILES[apiProvider]) || CHAT_PROFILES.default!;
}

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** Replay metadata kept on a thinking block: the reasoning field name and Gemini signatures by call id. */
interface Meta { f?: ReasoningField; g?: Record<string, string> }
function readMeta(b: ContentBlock): Meta | undefined {
  if (b.type !== "thinking" || b.signatureProvider !== CHAT_SIGNATURE_PROVIDER || !b.signature) return undefined;
  const m = safeJson(b.signature);
  return isObj(m) ? (m as Meta) : undefined;
}

/** Reasoning field name seen anywhere in the history, if any. */
function seenField(messages: Message[]): ReasoningField | undefined {
  for (const m of messages) for (const b of m.content) { const f = readMeta(b)?.f; if (f) return f; }
  return undefined;
}

export function mapMessages(req: ModelRequest, profile: ChatProfile): Obj[] {
  const out: Obj[] = [{ role: "system", content: req.system.join("\n\n") }];
  const seen = seenField(req.messages);
  const reasoningOn = !isOff(req.reasoningEffort) || seen !== undefined;
  for (const m of req.messages) {
    if (m.role === "user") {
      const texts: string[] = [];
      for (const b of m.content) {
        if (b.type === "tool_result") out.push({ role: "tool", tool_call_id: b.tool_use_id, content: b.content });
        else if (b.type === "text") texts.push(b.text);
      }
      if (texts.length) out.push({ role: "user", content: texts.join("\n\n") });
      continue;
    }
    const text = m.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("");
    const calls = m.content.filter((b) => b.type === "tool_use") as Extract<ContentBlock, { type: "tool_use" }>[];
    const thinking = m.content.find((b) => b.type === "thinking" && b.signatureProvider === CHAT_SIGNATURE_PROVIDER) as
      Extract<ContentBlock, { type: "thinking" }> | undefined;
    const meta = thinking ? readMeta(thinking) : undefined;
    const msg: Obj = { role: "assistant", content: text === "" ? null : text };
    if (calls.length) {
      msg.tool_calls = calls.map((c) => {
        const sig = profile.thoughtSignature ? meta?.g?.[c.id] : undefined;
        return {
          id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.input) },
          ...(sig ? { extra_content: { google: { thought_signature: sig } } } : {}),
        };
      });
    }
    const reasoning = thinking?.thinking ?? "";
    if (profile.replay === "field" && calls.length && (reasoningOn || reasoning !== "")) {
      const field = meta?.f ?? profile.reasoningField ?? seen ?? "reasoning_content";
      msg[field] = reasoning === "" ? " " : reasoning;
    } else if (profile.replay === "thinking_parts" && reasoning !== "") {
      const parts: Obj[] = [{ type: "thinking", thinking: [{ type: "text", text: reasoning }] }];
      if (text !== "") parts.push({ type: "text", text });
      msg.content = parts;
    }
    // Reasoning-only turns can be stored for the UI without producing a replayable message.
    if (msg.content !== null || calls.length) out.push(msg);
  }
  return out;
}

/** Merge order: profile < model < api-provider-specific (spec 4.6.6). */
function overrides(m: ModelConfig, profile: ChatProfile, effort: string | undefined): Obj {
  const byProvider = m.apiProvider ? m.chatCompletionRequestByProvider?.[m.apiProvider] : undefined;
  return { ...(profile.reasoningParams?.(effort) ?? {}), ...(m.chatCompletionRequest ?? {}), ...(byProvider ?? {}) };
}

export function buildChatBody(req: ModelRequest, caps?: ReasoningCaps, streamProgress?: boolean): Obj {
  const m = req.model;
  const profile = profileFor(m.apiProvider);
  const body: Obj = {
    model: m.model,
    messages: mapMessages(req, profile),
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: req.maxOutputTokens,
    prompt_cache_key: req.cacheKey ?? req.sessionId,
    // llama-server only: prompt_progress objects while it reads the prompt (never sent to other servers).
    ...(streamProgress ? { return_progress: true } : {}),
  };
  if (req.tools.length) {
    body.tools = req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
    body.tool_choice = "auto";
  }
  const eff = req.reasoningEffort;
  if (caps && (eff === "off" || eff === "none")) {
    // llama-server treats "none" and "off" the same (thinking off). With no field the loaded template would default
    // to its own effort (Qwen4: "high", thinking stays on), so send "none" explicitly.
    body.reasoning_effort = "none";
  } else if (eff && !isOff(eff) && eff !== "dynamic") {
    // Check the level actually sent, not the requested one: "max" is sent as "high", so a template that rejects only
    // "high" must not receive it. A rejected value is remapped from the ORIGINAL effort to the nearest accepted level
    // so thinking still respects the user's choice; an empty accepted list sends nothing.
    const send = eff === "max" ? "high" : eff;
    if (caps && caps.rejected.includes(send)) {
      const remapped = nearestLevel(eff, caps.levels);
      if (remapped !== undefined) body.reasoning_effort = remapped;
    } else {
      body.reasoning_effort = send;
    }
  }
  const merged: Obj = { ...body, ...overrides(m, profile, eff), ...(m.extraArgs ?? {}) };
  for (const k of profile.unsupported ?? []) delete merged[k];
  return merged;
}

/**
 * How long a /props answer is reused, per server root. A good answer lasts 5 minutes. A definitive miss (404/405/401/
 * 403, or a 200 without the caps arrays: this is not a llama-server with effort caps, e.g. an OpenAI-compatible cloud
 * or vLLM) lasts an hour, so such endpoints are not probed on every short cache cycle. A transient failure (server
 * still loading a model: 503; our own timeout; network error) is retried after 30 seconds so a short outage does not
 * pin the old behaviour for minutes.
 */
const CAPS_TTL_MS = 5 * 60_000;
const CAPS_NEGATIVE_TTL_MS = 30_000;
const CAPS_DEFINITIVE_TTL_MS = 60 * 60_000;
let capsPositiveTtlMs = CAPS_TTL_MS;
let capsNegativeTtlMs = CAPS_NEGATIVE_TTL_MS;
let capsDefinitiveTtlMs = CAPS_DEFINITIVE_TTL_MS;
interface PropsAnswer { caps?: ReasoningCaps; llama: boolean }
const capsCache = new Map<string, PropsAnswer & { expires: number }>();

/** Clears the /props capability cache (tests, and after a model reload would change the template). */
export function resetReasoningCapsCache(): void {
  capsCache.clear();
  capsPositiveTtlMs = CAPS_TTL_MS;
  capsNegativeTtlMs = CAPS_NEGATIVE_TTL_MS;
  capsDefinitiveTtlMs = CAPS_DEFINITIVE_TTL_MS;
}

/** Overrides the /props cache lifetimes (tests only; no arguments restores the production defaults). */
export function setReasoningCapsTtlForTests(positiveMs?: number, negativeMs?: number, definitiveMs?: number): void {
  capsPositiveTtlMs = positiveMs ?? CAPS_TTL_MS;
  capsNegativeTtlMs = negativeMs ?? CAPS_NEGATIVE_TTL_MS;
  capsDefinitiveTtlMs = definitiveMs ?? CAPS_DEFINITIVE_TTL_MS;
}

/** llama-server serves /props at the server root, not under /v1 (Rigwell base URLs usually end in /v1). */
function propsRoot(baseUrl: string): string {
  const b = baseUrl.replace(/\/+$/, "");
  return b.endsWith("/v1") ? b.slice(0, -3).replace(/\/+$/, "") : b;
}

const stringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** llama-server's /props carries these fields; other OpenAI-compatible servers do not. */
function looksLikeLlamaServer(j: any): boolean {
  if (!isObj(j)) return false;
  return ["model_path", "default_generation_settings", "total_slots", "chat_template", "build_info", "modalities"].some((k) => k in j);
}

/**
 * Reads llama-server's /props: whether this is a llama-server (for prompt progress) and its chat template effort
 * capabilities. Never throws: any error, timeout, non-200 or bad JSON yields no caps and llama false. Cached per root.
 */
async function probeProps(
  root: string, headers: Record<string, string>, signal: AbortSignal | undefined,
): Promise<PropsAnswer> {
  const now = Date.now();
  const hit = capsCache.get(root);
  if (hit && hit.expires > now) return { caps: hit.caps, llama: hit.llama };

  let answer: PropsAnswer = { llama: false };
  let definitive = false;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 1500);
  try {
    const res = await fetch(`${root}/props`, {
      method: "GET", headers, signal: AbortSignal.any(signal ? [ctl.signal, signal] : [ctl.signal]),
    });
    if (res.ok) {
      const j = safeJson(await res.text());
      const llama = looksLikeLlamaServer(j);
      const capsRaw = j?.chat_template_caps;
      const levels = capsRaw?.reasoning_effort_levels;
      const rejected = capsRaw?.reasoning_effort_rejected;
      answer = { llama, ...(stringArray(levels) && stringArray(rejected) ? { caps: { levels, rejected } } : {}) };
      if (!llama) definitive = true; // a 200 without llama-server fields (e.g. vLLM or an OpenAI-compatible cloud)
    } else {
      try { await res.body?.cancel(); } catch { /* body already released or unreadable */ }
      // "No such endpoint" / "not authorized" will not change on a retry: this is not a llama-server.
      if (res.status === 404 || res.status === 405 || res.status === 401 || res.status === 403) definitive = true;
    }
  } catch {
    answer = { llama: false };
  } finally {
    clearTimeout(timer);
  }
  // The caller cancelled (user pressed stop): leave the cache untouched so the next turn probes again instead of
  // serving the aborted answer for minutes.
  if (signal?.aborted) return answer;
  const ttl = answer.caps || answer.llama ? capsPositiveTtlMs : definitive ? capsDefinitiveTtlMs : capsNegativeTtlMs;
  capsCache.set(root, { ...answer, expires: Date.now() + ttl });
  return answer;
}

function stopReasonOf(finish: string | undefined, hasToolCall: boolean): "end_turn" | "tool_use" | "max_tokens" | "other" {
  if (hasToolCall) return "tool_use";
  if (finish === "length") return "max_tokens";
  if (finish === "stop" || finish === undefined || finish === null) return "end_turn";
  return "other";
}

interface CallState { index: number; id: string; name: string; args: string; sig?: string }

export class ChatCompletionsAdapter implements ModelAdapter {
  constructor(private opts: { timeoutMs?: number } = {}) {}

  async *stream(req: ModelRequest): AsyncGenerator<StreamEvent> {
    const m = req.model;
    const profile = profileFor(m.apiProvider);
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...(m.apiKey ? { authorization: `Bearer ${m.apiKey}` } : {}),
      ...(m.oauth ? await oauthHeaders(m) : {}),
      ...(m.extraHeaders ?? {}),
    };
    const url = apiUrl(m.baseUrl, "chat/completions");

    // llama-server (default profile) advertises the loaded template's effort levels via /props; probe when the user
    // picked an effort, and when prompt progress is wanted (to be sure it really is a llama-server). The probe never
    // fails the turn: on any problem caps stay undefined and no progress is requested.
    const wantProgress = req.limits?.streamProgress === true;
    const props = profile === CHAT_PROFILES.default && (req.reasoningEffort !== undefined || wantProgress)
      ? await probeProps(propsRoot(m.baseUrl), headers, req.signal)
      : undefined;
    const caps = props?.caps;

    let next = 0;
    let reasoningIdx = -1, textIdx = -1;
    let reasoningText = "", text = "";
    let field: ReasoningField | undefined;
    const calls = new Map<number, CallState>();
    const callOrder: CallState[] = [];
    const open = new Set<number>();
    let finish: string | undefined, sawFinish = false;
    let usageRaw: any;
    const close = function* (i: number): Generator<StreamEvent> { if (open.delete(i)) yield { type: "block_stop", index: i }; };

    const events = sseRequest(
      url, { headers, body: JSON.stringify(buildChatBody(req, caps, wantProgress && props?.llama === true)) }, req.signal,
      req.limits?.hardLimitMs ?? this.opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, req.limits?.idleTimeoutMs,
      req.limits?.queueWaitMs ? { queueWaitMs: req.limits.queueWaitMs } : undefined,
    );
    for await (const sse of events) {
      if (sse.data.trim() === "[DONE]") break;
      const data = safeJson(sse.data);
      if (!data) continue;
      if (data.prompt_progress && typeof data.prompt_progress === "object") {
        // llama-server reading the prompt: display only, never reply text.
        const p = data.prompt_progress;
        yield { type: "prompt_progress", total: Number(p.total) || 0, processed: Number(p.processed) || 0, cache: Number(p.cache) || 0 };
        continue;
      }
      if (data.error) {
        const msg = `Chat stream error: ${data.error.message ?? JSON.stringify(data.error)}`;
        const code = String(data.error.code ?? data.error.type ?? "");
        if (/rate_limit/i.test(code)) throw new ModelError("rate_limited", msg, { retryable: true });
        if (/overloaded|unavailable|server_error/i.test(code)) throw new ModelError("overloaded", msg, { retryable: true });
        throw new ModelError("unknown", msg);
      }
      if (data.usage) usageRaw = data.usage;
      const choice = data.choices?.[0];
      if (!choice) continue;
      const delta = choice.delta ?? {};
      // Reasoning: `reasoning` is checked first, then `reasoning_content`; the field found is recorded.
      const viaReasoning = typeof delta.reasoning === "string" && delta.reasoning !== "";
      const rText: string | undefined = viaReasoning ? delta.reasoning
        : typeof delta.reasoning_content === "string" && delta.reasoning_content !== "" ? delta.reasoning_content : undefined;
      if (rText !== undefined) {
        field ??= viaReasoning ? "reasoning" : "reasoning_content";
        if (reasoningIdx < 0) { reasoningIdx = next++; open.add(reasoningIdx); }
        reasoningText += rText;
        yield { type: "thinking_delta", index: reasoningIdx, text: rText };
      }
      if (typeof delta.content === "string" && delta.content !== "") {
        if (reasoningIdx >= 0) yield* close(reasoningIdx);
        if (textIdx < 0) { textIdx = next++; open.add(textIdx); }
        text += delta.content;
        yield { type: "text_delta", index: textIdx, text: delta.content };
      }
      for (const tc of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
        let key: number;
        if (typeof tc.index === "number") key = tc.index;
        else {
          const byId = tc.id ? callOrder.find((c) => c.id === tc.id) : undefined;
          key = byId ? callOrder.indexOf(byId) : tc.id ? callOrder.length : Math.max(0, callOrder.length - 1);
        }
        let st = calls.get(key);
        if (!st) {
          if (textIdx >= 0) yield* close(textIdx);
          if (reasoningIdx >= 0) yield* close(reasoningIdx);
          st = { index: next++, id: tc.id ?? `call_${key}`, name: tc.function?.name ?? "", args: "" };
          calls.set(key, st); callOrder.push(st); open.add(st.index);
          yield { type: "tool_use_start", index: st.index, id: st.id, name: st.name };
        } else if (tc.function?.name && st.name === "") st.name = tc.function.name;
        if (profile.thoughtSignature) {
          const sig = tc.extra_content?.google?.thought_signature ?? tc.thought_signature;
          if (typeof sig === "string" && sig) st.sig = sig;
        }
        const a = tc.function?.arguments;
        if (typeof a === "string" && a !== "") { st.args += a; yield { type: "tool_input_delta", index: st.index, partialJson: a }; }
      }
      // Gemini may carry the signature on the delta itself rather than per call.
      if (profile.thoughtSignature && callOrder.length) {
        const sig = delta.extra_content?.google?.thought_signature;
        if (typeof sig === "string" && sig) callOrder[callOrder.length - 1]!.sig = sig;
      }
      if (choice.finish_reason) { finish = choice.finish_reason; sawFinish = true; }
    }
    if (!sawFinish) throw midStreamBreak();
    for (const i of [...open]) yield* close(i);

    const content: ContentBlock[] = [];
    const sigs: Record<string, string> = {};
    for (const c of callOrder) if (c.sig) sigs[c.id] = c.sig;
    if (reasoningText !== "" || Object.keys(sigs).length) {
      const meta: Meta = { ...(field ? { f: field } : {}), ...(Object.keys(sigs).length ? { g: sigs } : {}) };
      content.push({ type: "thinking", thinking: reasoningText, signature: JSON.stringify(meta), signatureProvider: CHAT_SIGNATURE_PROVIDER });
    }
    if (text !== "") content.push({ type: "text", text });
    for (const c of callOrder) {
      const parsed = c.args.trim() === "" ? {} : safeJson(c.args);
      content.push({ type: "tool_use", id: c.id, name: c.name, input: isObj(parsed) ? parsed : {} });
    }
    const u = usageRaw ?? {};
    const cached = u.prompt_tokens_details?.cached_tokens ?? 0;
    const usage: TokenUsage = {
      inputTokens: Math.max(0, (u.prompt_tokens ?? 0) - cached),
      outputTokens: u.completion_tokens ?? 0,
      cacheCreationTokens: 0,
      cacheReadTokens: cached,
      thinkingTokens: u.completion_tokens_details?.reasoning_tokens ?? 0,
    };
    yield { type: "message_done", content, stopReason: stopReasonOf(finish, callOrder.length > 0), usage };
  }
}
