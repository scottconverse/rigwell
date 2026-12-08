// Minimal 1-model PRD.md refusal gate: evaluates a feature request against repo
// `## Product Principles` and `## Non-Goals`, returning ENABLEMENT / ESCALATE / BUILD
// and optionally posting a standard Inbox link (zero Inbox schema changes).
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createAdapter } from "../adapters/index.ts";
import type { ModelAdapter, ModelConfig } from "../core/types.ts";
import { InboxStore } from "../inbox/store.ts";

export type PrdVerdict = "ENABLEMENT" | "ESCALATE" | "BUILD";

export interface ParsedPrd {
  path: string;
  raw: string;
  principles: string[];
  nonGoals: string[];
}

export interface PrdCheckResult {
  verdict: PrdVerdict;
  rationale: string;
  matchedPrinciples: string[];
  violatedNonGoals: string[];
  prdPath: string;
  inboxItemId?: string;
}

export interface PrdCheckOptions {
  cwd: string;
  request: string;
  model: ModelConfig;
  /** Explicit path to PRD.md (defaults to `<cwd>/PRD.md`). */
  prdPath?: string;
  /** Optional injected adapter for deterministic testing / benchmarks. */
  adapter?: ModelAdapter;
  /** Post a standard Inbox link (category: "mission") with zero schema changes. */
  postToInbox?: boolean;
  /** Optional InboxStore override (primarily for tests). */
  inboxStore?: InboxStore;
  /** Optional route attached to the Inbox link (defaults to `/prd-check`). */
  inboxRoute?: string;
  signal?: AbortSignal;
}

const VALID_VERDICTS: readonly PrdVerdict[] = ["ENABLEMENT", "ESCALATE", "BUILD"];

function extractBulletItems(sectionBody: string): string[] {
  const items: string[] = [];
  for (const rawLine of sectionBody.split(/\r?\n/)) {
    const line = rawLine.trim();
    const bullet = /^(?:[-*+]|\d+[.)])\s+(.+)$/.exec(line);
    if (bullet && bullet[1]?.trim()) {
      items.push(bullet[1].trim());
    }
  }
  return items;
}

/** Parse `## Product Principles` and `## Non-Goals` sections from a PRD.md document. */
export function parsePrdDocument(markdown: string, prdPath = "PRD.md"): ParsedPrd {
  const sections = new Map<string, string>();
  const lines = markdown.split(/\r?\n/);
  let currentHeading: string | null = null;
  let buffer: string[] = [];

  const flush = () => {
    if (currentHeading !== null) {
      sections.set(currentHeading, buffer.join("\n").trim());
    }
  };

  for (const line of lines) {
    const m = /^##\s+(.+?)\s*$/.exec(line.trim());
    if (m) {
      flush();
      currentHeading = m[1]!.toLowerCase();
      buffer = [];
    } else if (currentHeading !== null) {
      buffer.push(line);
    }
  }
  flush();

  const principlesBody = sections.get("product principles") ?? "";
  const nonGoalsBody = sections.get("non-goals") ?? sections.get("non goals") ?? "";

  return {
    path: prdPath,
    raw: markdown,
    principles: extractBulletItems(principlesBody),
    nonGoals: extractBulletItems(nonGoalsBody),
  };
}

/** Load and parse `<cwd>/PRD.md` (or an explicit `prdPath`). */
export function loadPrd(cwd: string, prdPath?: string): ParsedPrd {
  const resolved = prdPath ? path.resolve(cwd, prdPath) : path.join(cwd, "PRD.md");
  if (!existsSync(resolved)) {
    throw new Error(`PRD file not found: ${resolved}`);
  }
  const markdown = readFileSync(resolved, "utf8");
  const parsed = parsePrdDocument(markdown, resolved);
  if (parsed.principles.length === 0 && parsed.nonGoals.length === 0) {
    throw new Error(`PRD file ${resolved} must include '## Product Principles' and/or '## Non-Goals' bullet items`);
  }
  return parsed;
}

/** Build the single-model evaluation prompt for the PRD refusal gate. */
export function buildPrdGatePrompt(prd: ParsedPrd, request: string): { system: string; user: string } {
  const system = [
    "You are a strict product-scope reviewer evaluating a proposed feature request against a repository's PRD.md.",
    "Return ONLY valid JSON with keys: verdict, rationale, matchedPrinciples, violatedNonGoals.",
    "Choose exactly one verdict:",
    '- "BUILD": clearly aligns with Product Principles and violates zero Non-Goals.',
    '- "ENABLEMENT": can already be satisfied via existing configuration, docs, plugins, or minor guidance without building a new product surface, OR partially overlaps a Non-Goal.',
    '- "ESCALATE": directly conflicts with one or more Non-Goals or contradicts Product Principles and requires explicit owner approval before any code is written.',
    "Keep rationale concise (1-3 sentences). Output JSON only with no extra commentary.",
  ].join("\n");

  const principlesList = prd.principles.length
    ? prd.principles.map((p, i) => `${i + 1}. ${p}`).join("\n")
    : "(none specified)";
  const nonGoalsList = prd.nonGoals.length
    ? prd.nonGoals.map((g, i) => `${i + 1}. ${g}`).join("\n")
    : "(none specified)";

  const user = [
    "## Product Principles",
    principlesList,
    "",
    "## Non-Goals",
    nonGoalsList,
    "",
    "## Feature Request",
    request.trim(),
  ].join("\n");

  return { system, user };
}

/** Parse a model's JSON response into a validated PrdCheckResult (failing safe to ESCALATE). */
export function parsePrdModelOutput(rawText: string, prdPath: string): PrdCheckResult {
  const trimmed = rawText.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;
  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  const jsonSlice = firstBrace >= 0 && lastBrace > firstBrace ? candidate.slice(firstBrace, lastBrace + 1) : candidate;

  try {
    const parsed = JSON.parse(jsonSlice) as Record<string, unknown>;
    const rawVerdict = typeof parsed.verdict === "string" ? parsed.verdict.trim().toUpperCase() : "";
    const verdict: PrdVerdict = (VALID_VERDICTS as readonly string[]).includes(rawVerdict)
      ? (rawVerdict as PrdVerdict)
      : "ESCALATE";
    const rationale =
      typeof parsed.rationale === "string" && parsed.rationale.trim()
        ? parsed.rationale.trim()
        : "Model did not provide a rationale; escalated for human review.";
    const matchedPrinciples = Array.isArray(parsed.matchedPrinciples)
      ? parsed.matchedPrinciples.map((x) => String(x)).filter(Boolean)
      : [];
    const violatedNonGoals = Array.isArray(parsed.violatedNonGoals)
      ? parsed.violatedNonGoals.map((x) => String(x)).filter(Boolean)
      : [];
    return { verdict, rationale, matchedPrinciples, violatedNonGoals, prdPath };
  } catch {
    return {
      verdict: "ESCALATE",
      rationale: "Could not parse structured JSON verdict from model output; escalated for human review.",
      matchedPrinciples: [],
      violatedNonGoals: [],
      prdPath,
    };
  }
}

/** Evaluate a feature request against repo `PRD.md` using a single configured model. */
export async function evaluatePrdRequest(opts: PrdCheckOptions): Promise<PrdCheckResult> {
  if (!opts.request.trim()) {
    throw new Error("Feature request text is required for PRD check");
  }
  const prd = loadPrd(opts.cwd, opts.prdPath);
  const { system, user } = buildPrdGatePrompt(prd, opts.request);
  const adapter = opts.adapter ?? createAdapter(opts.model);

  let text = "";
  for await (const ev of adapter.stream({
    model: opts.model,
    sessionId: `prd-check-${crypto.randomUUID()}`,
    system: [system],
    tools: [],
    messages: [{ id: "prd-req-1", role: "user", content: [{ type: "text", text: user }] }],
    maxOutputTokens: 512,
    signal: opts.signal,
    ...(opts.model.executionBackend
      ? { nativeExecution: { cwd: opts.cwd, readOnly: true, skipPermissions: false, synthesis: true } }
      : {}),
  })) {
    if (ev.type === "text_delta") text += ev.text;
    if (ev.type === "message_done") {
      const doneText = ev.content
        .filter((b): b is { type: "text"; text: string } => b.type === "text")
        .map((b) => b.text)
        .join("");
      if (doneText.trim()) text = doneText;
    }
  }

  const result = parsePrdModelOutput(text, prd.path);

  if (opts.postToInbox) {
    const store = opts.inboxStore ?? new InboxStore();
    const hash = createHash("sha256").update(`${prd.path}\0${opts.request.trim()}\0${result.verdict}`).digest("hex").slice(0, 16);
    const id = `prd-check:${hash}`;
    const at = Date.now();
    store.add(
      {
        id,
        category: "mission",
        at,
        title: `PRD Gate [${result.verdict}]: ${opts.request.trim().slice(0, 120)}`,
        detail: `${result.rationale}${result.violatedNonGoals.length ? ` Violated Non-Goals: ${result.violatedNonGoals.join("; ")}` : ""}`,
        route: opts.inboxRoute ?? "/prd-check",
        read: false,
        resolved: result.verdict === "BUILD",
      },
      "off",
      at,
    );
    result.inboxItemId = id;
  }

  return result;
}
