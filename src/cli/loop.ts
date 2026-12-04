// `rigwell loop`: standalone CLI for managing session prompt loops backed by CronStore.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { CronStore, loopIntervalToCron, type CronRecord, type SessionGoal } from "../automations/crons.ts";
import { normalizeSchedule, parseSchedule } from "../automations/schedule.ts";
import { rigwellHome, validateSessionId } from "../storage/paths.ts";

const USAGE = `Usage:
  rigwell loop create --interval <expr> --prompt <text> [--session <id>] [--max-continuations <n>] [--json]
  rigwell loop goal --prompt <text> [--session <id>] [--max-continuations <n>] [--stop-phrase <text>] [--json]
  rigwell loop list [--session <id>] [--all] [--json]
  rigwell loop pause <loopId> [--json]
  rigwell loop resume <loopId> [--json]
  rigwell loop cancel <loopId> [--json]
  rigwell loop cancel --goal [--session <id>] [--json]`;

export type LoopRecord = CronRecord;

export interface LoopCliIo {
  cwd?: string;
  stdout?: (s: string) => void;
  stderr?: (s: string) => void;
  store?: CronStore;
  now?: () => number;
}

function defaultLoopPrompt(cwd: string): string | undefined {
  for (const f of [path.join(cwd, ".rigwell", "loop.md"), path.join(rigwellHome(), "loop.md")]) {
    try {
      if (existsSync(f)) {
        const text = readFileSync(f, "utf8").trim();
        if (text) return text;
      }
    } catch { /* try next */ }
  }
  return undefined;
}

function resolveIntervalExpression(raw: string, nowMs: number): string {
  const trimmed = raw.trim();
  if (/^\d+\s*(m|h)$/i.test(trimmed)) {
    return loopIntervalToCron(trimmed, new Date(nowMs));
  }
  const normalized = normalizeSchedule(trimmed);
  parseSchedule(normalized);
  return normalized;
}

function formatLoopLine(c: LoopRecord): string {
  const next = c.schedule.nextRunAt ? new Date(c.schedule.nextRunAt).toISOString() : "-";
  const maxPart = c.maxContinuations !== undefined ? `  max=${c.maxContinuations}` : "";
  const preview = c.prompt.replace(/\s+/g, " ").slice(0, 80);
  return `${c.id}  [${c.status}]  session=${c.sessionId}  "${c.schedule.expression}"  fires=${c.stats.fireCount}${maxPart}  next=${next}\n    ${preview}`;
}

function cmdCreate(
  argv: string[],
  cwd: string,
  store: CronStore,
  nowMs: number,
  out: (s: string) => void,
  err: (s: string) => void,
): number {
  let interval: string | undefined;
  let prompt: string | undefined;
  let sessionId = "default";
  let maxContinuations: number | undefined;
  let json = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") { out(USAGE + "\n"); return 0; }
    else if (a === "--interval" || a === "-i") {
      interval = argv[++i];
      if (!interval) { err("rigwell loop create: --interval requires a value\n"); return 2; }
    } else if (a === "--prompt" || a === "-p") {
      prompt = argv[++i];
      if (!prompt) { err("rigwell loop create: --prompt requires a value\n"); return 2; }
    } else if (a === "--session" || a === "-s") {
      const s = argv[++i];
      if (!s) { err("rigwell loop create: --session requires a value\n"); return 2; }
      sessionId = s;
    } else if (a === "--max-continuations") {
      const raw = argv[++i];
      const n = Number(raw);
      if (!raw || !Number.isInteger(n) || n <= 0) {
        err("rigwell loop create: --max-continuations requires a positive integer\n");
        return 2;
      }
      maxContinuations = n;
    } else if (a === "--json") {
      json = true;
    } else {
      err(`rigwell loop create: unknown option ${a}\n`);
      return 2;
    }
  }

  if (!interval) {
    err("rigwell loop create: --interval is required (e.g. 30m, 2h, or a 5-field cron expression)\n");
    return 2;
  }
  const finalPrompt = prompt?.trim() || defaultLoopPrompt(cwd);
  if (!finalPrompt) {
    err("rigwell loop create: --prompt is required (or provide .rigwell/loop.md)\n");
    return 2;
  }

  try {
    validateSessionId(sessionId);
    const expression = resolveIntervalExpression(interval, nowMs);
    const record = store.create({
      sessionId,
      prompt: finalPrompt,
      expression,
      recurring: true,
      source: "loop_command",
    }) as LoopRecord;
    if (maxContinuations !== undefined) {
      record.maxContinuations = maxContinuations;
      store.save(record);
    }
    if (json) {
      out(JSON.stringify(record, null, 2) + "\n");
    } else {
      out(`Created loop ${record.id} (session=${record.sessionId}, schedule="${record.schedule.expression}")\n`);
    }
    return 0;
  } catch (e) {
    err(`rigwell loop create: ${(e as Error).message}\n`);
    return 1;
  }
}

function formatGoalLine(goal: SessionGoal | null): string {
  if (!goal) return "goal: null";
  const stop = goal.stopPhrase ? `  stop="${goal.stopPhrase}"` : "";
  const preview = goal.prompt.replace(/\s+/g, " ").slice(0, 80);
  return `goal: [${goal.status}]  continuations=${goal.continuationsUsed}/${goal.maxContinuations}${stop}  ${preview}`;
}

function cmdGoal(
  argv: string[],
  store: CronStore,
  out: (s: string) => void,
  err: (s: string) => void,
): number {
  let prompt: string | undefined;
  let sessionId = "default";
  let maxContinuations: number | undefined;
  let stopPhrase: string | undefined;
  let json = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") { out(USAGE + "\n"); return 0; }
    else if (a === "--prompt" || a === "-p") {
      prompt = argv[++i];
      if (!prompt) { err("rigwell loop goal: --prompt requires a value\n"); return 2; }
    } else if (a === "--session" || a === "-s") {
      const s = argv[++i];
      if (!s) { err("rigwell loop goal: --session requires a value\n"); return 2; }
      sessionId = s;
    } else if (a === "--max-continuations") {
      const raw = argv[++i];
      const n = Number(raw);
      if (!raw || !Number.isInteger(n) || n <= 0) {
        err("rigwell loop goal: --max-continuations requires a positive integer\n");
        return 2;
      }
      maxContinuations = n;
    } else if (a === "--stop-phrase") {
      stopPhrase = argv[++i];
      if (!stopPhrase) { err("rigwell loop goal: --stop-phrase requires a value\n"); return 2; }
    } else if (a === "--json") {
      json = true;
    } else {
      err(`rigwell loop goal: unknown option ${a}\n`);
      return 2;
    }
  }

  try {
    validateSessionId(sessionId);
    if (!prompt?.trim()) {
      const existing = store.getSessionGoal(sessionId);
      if (json) out(JSON.stringify({ goal: existing }, null, 2) + "\n");
      else out(formatGoalLine(existing) + "\n");
      return 0;
    }
    const goal = store.setSessionGoal(sessionId, { prompt, maxContinuations, stopPhrase });
    if (json) out(JSON.stringify({ goal }, null, 2) + "\n");
    else out(formatGoalLine(goal) + "\n");
    return 0;
  } catch (e) {
    err(`rigwell loop goal: ${(e as Error).message}\n`);
    return 1;
  }
}

function cmdList(argv: string[], store: CronStore, out: (s: string) => void, err: (s: string) => void): number {
  let sessionId: string | undefined;
  let includeInactive = false;
  let json = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") { out(USAGE + "\n"); return 0; }
    else if (a === "--session" || a === "-s") {
      sessionId = argv[++i];
      if (!sessionId) { err("rigwell loop list: --session requires a value\n"); return 2; }
    } else if (a === "--all") {
      includeInactive = true;
    } else if (a === "--json") {
      json = true;
    } else {
      err(`rigwell loop list: unknown option ${a}\n`);
      return 2;
    }
  }

  const loops = store
    .list({ sessionId, includeInactive })
    .filter((c) => c.source === "loop_command") as LoopRecord[];
  const goal = store.getSessionGoal(sessionId ?? "default");

  if (json) {
    out(JSON.stringify({ loops, goal }, null, 2) + "\n");
    return 0;
  }
  if (!loops.length) {
    out("No loops found.\n");
  } else {
    for (const l of loops) out(formatLoopLine(l) + "\n");
  }
  out(formatGoalLine(goal) + "\n");
  return 0;
}

function cmdTransition(
  action: "pause" | "resume" | "cancel",
  argv: string[],
  store: CronStore,
  out: (s: string) => void,
  err: (s: string) => void,
): number {
  let json = false;
  let cancelGoal = false;
  let sessionId = "default";
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") { out(USAGE + "\n"); return 0; }
    else if (a === "--json") json = true;
    else if (action === "cancel" && a === "--goal") cancelGoal = true;
    else if (action === "cancel" && (a === "--session" || a === "-s")) {
      const s = argv[++i];
      if (!s) { err("rigwell loop cancel: --session requires a value\n"); return 2; }
      sessionId = s;
    }
    else if (a.startsWith("-")) { err(`rigwell loop ${action}: unknown option ${a}\n`); return 2; }
    else positional.push(a);
  }

  if (action === "cancel" && cancelGoal) {
    try {
      validateSessionId(sessionId);
      const cancelled = store.cancelSessionGoal(sessionId);
      if (!cancelled) {
        err(`rigwell loop cancel: no session goal found for session ${sessionId}\n`);
        return 1;
      }
      if (json) {
        out(JSON.stringify({ goal: cancelled }, null, 2) + "\n");
      } else {
        out(`Cancelled session goal for ${sessionId} (status=${cancelled.status}).\n`);
      }
      return 0;
    } catch (e) {
      err(`rigwell loop cancel: ${(e as Error).message}\n`);
      return 1;
    }
  }

  const id = positional[0];
  if (!id) {
    err(`rigwell loop ${action}: usage: rigwell loop ${action} <loopId>\n`);
    return 2;
  }

  try {
    const existing = store.get(id);
    if (action === "resume" && existing.status === "cancelled") {
      err(`rigwell loop resume: loop ${id} is cancelled and cannot be resumed\n`);
      return 1;
    }
    const updated =
      action === "cancel"
        ? store.delete(id)
        : store.update(id, { status: action === "pause" ? "paused" : "active" });
    if (json) {
      out(JSON.stringify(updated, null, 2) + "\n");
    } else {
      const verb = action === "pause" ? "Paused" : action === "resume" ? "Resumed" : "Cancelled";
      out(`${verb} loop ${updated.id} (status=${updated.status}).\n`);
    }
    return 0;
  } catch (e) {
    err(`rigwell loop ${action}: ${(e as Error).message}\n`);
    return 1;
  }
}

export async function loopMain(argv: string[], io: LoopCliIo = {}): Promise<number> {
  const cwd = path.resolve(io.cwd ?? process.cwd());
  const out = io.stdout ?? ((s: string) => process.stdout.write(s));
  const err = io.stderr ?? ((s: string) => process.stderr.write(s));
  const nowFn = io.now ?? Date.now;
  const store = io.store ?? new CronStore({ now: nowFn });

  const [sub, ...rest] = argv;
  if (!sub || sub === "-h" || sub === "--help") {
    out(USAGE + "\n");
    return sub ? 0 : 2;
  }

  switch (sub) {
    case "create":
      return cmdCreate(rest, cwd, store, nowFn(), out, err);
    case "goal":
      return cmdGoal(rest, store, out, err);
    case "list":
      return cmdList(rest, store, out, err);
    case "pause":
    case "resume":
    case "cancel":
      return cmdTransition(sub, rest, store, out, err);
    default:
      err(`rigwell loop: unknown subcommand "${sub}"\n${USAGE}\n`);
      return 2;
  }
}
