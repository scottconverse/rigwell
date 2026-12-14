// File protection (spec §15.3): file tools check paths before acting, resolve symlinks, and test both the
// given path and the real path. state.json, progress_log.jsonl and model-settings.json are closed to every
// agent; features.json is closed to writes from workers (they report through EndFeatureRun).
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Tool, ToolContext, ToolOutput } from "../core/types.ts";
import { parsePatch, type PatchOp } from "../tools/apply-patch.ts";
import { resolvePath } from "../tools/util.ts";
import { checkFeaturesJson, checkValidationState, missionsRoot, PROTECTED_MISSION_FILES } from "./store.ts";

export type AgentRole = "orchestrator" | "worker" | "other";

const UNRESOLVABLE = Symbol("unresolvable");

function realOf(abs: string): string | typeof UNRESOLVABLE {
  try { return realpathSync(abs); } catch { /* fall through */ }
  try { lstatSync(abs); return UNRESOLVABLE; } catch { /* does not exist */ }
  const parent = dirname(abs);
  if (parent === abs) return abs;
  const r = realOf(parent);
  return r === UNRESOLVABLE ? r : join(r, basename(abs));
}

/** Names of mission files directly inside a mission folder under `root`, for one candidate path. */
function missionFileOf(cand: string, roots: string[]): string | null {
  for (const root of roots) {
    const rel = relative(root, cand);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) continue;
    const parts = rel.split(sep);
    if (parts.length === 2) return parts[1];
  }
  return null;
}

/** Windows and macOS file systems ignore letter case; Linux does not. */
const foldCase = process.platform === "win32" || process.platform === "darwin";
const sameName = (a: string, b: string) => (foldCase ? a.toLowerCase() === b.toLowerCase() : a === b);

/** Reason a path may not be used, or null when it may. */
export function checkMissionPath(p: string, cwd: string, role: AgentRole, op: "read" | "write"): string | null {
  const given = resolvePath(p, cwd);
  const real = realOf(given);
  if (real === UNRESOLVABLE) return `Refused: ${p} is a symlink that cannot be resolved.`;
  const root = missionsRoot();
  const roots = [resolve(root)];
  try { roots.push(realpathSync(root)); } catch { /* no missions yet */ }
  for (const cand of new Set([given, real])) {
    const f = missionFileOf(cand, roots);
    if (!f) continue;
    const protectedName = PROTECTED_MISSION_FILES.find((n) => sameName(n, f));
    if (protectedName) return `Refused: ${f} belongs to the mission system; no agent may read or write it with tools.`;
    if (sameName(f, "features.json") && op === "write" && role === "worker") {
      return "Refused: features.json belongs to the orchestrator. Workers report only through EndFeatureRun.";
    }
  }
  return null;
}

const isMissionJson = (p: string, cwd: string): "features.json" | "validation-state.json" | null => {
  const given = resolvePath(p, cwd);
  const real = realOf(given);
  const roots = [resolve(missionsRoot())];
  try { roots.push(realpathSync(missionsRoot())); } catch { /* none */ }
  for (const cand of new Set([given, typeof real === "string" ? real : given])) {
    const f = missionFileOf(cand, roots);
    if (!f) continue;
    if (sameName(f, "features.json")) return "features.json";
    if (sameName(f, "validation-state.json")) return "validation-state.json";
  }
  return null;
};

const refuse = (content: string): ToolOutput => ({ content, isError: true });

export interface ProtectOptions {
  role: AgentRole;
  /** Called after a valid features.json write by an agent. */
  onFeaturesWritten?: () => void;
}

/** Wraps the core file tools with the mission rules; other tools pass through. */
export function protectTools(tools: Tool[], opts: ProtectOptions): Tool[] {
  return tools.map((t) => {
    const inner = t.run.bind(t);
    switch (t.name) {
      case "Read":
        return { ...t, async run(input, ctx) {
          const why = typeof input.path === "string" ? checkMissionPath(input.path, ctx.cwd, opts.role, "read") : null;
          return why ? refuse(why) : inner(input, ctx);
        } };
      case "Edit":
      case "Create":
        return { ...t, async run(input, ctx) {
          if (typeof input.path !== "string") return inner(input, ctx);
          const why = checkMissionPath(input.path, ctx.cwd, opts.role, "write");
          if (why) return refuse(why);
          const kind = isMissionJson(input.path, ctx.cwd);
          if (!kind) return inner(input, ctx);
          return guardedJsonWrite(inner, input, ctx, kind, opts);
        } };
      case "Grep":
      case "Glob":
        return { ...t, async run(input, ctx) {
          const target = typeof input.path === "string" && input.path ? input.path : ".";
          const why = checkMissionPath(target, ctx.cwd, opts.role, "read");
          if (why) return refuse(why);
          const out = await inner(input, ctx);
          return { ...out, content: filterProtectedLines(out.content, ctx.cwd) };
        } };
      case "ApplyPatch":
        return { ...t, async run(input, ctx) {
          let ops: PatchOp[];
          try { ops = parsePatch(typeof input.input === "string" ? input.input : ""); } catch { return inner(input, ctx); }
          for (const op of ops) {
            const why = checkMissionPath(op.path, ctx.cwd, opts.role, "write");
            if (why) return refuse(why);
          }
          return guardedPatchWrite(inner, input, ctx, ops, opts);
        } };
      case "Execute":
        return { ...t, async run(input, ctx) {
          const cmd = typeof input.command === "string" ? input.command : "";
          if (mentionsProtected(cmd)) return refuse("Refused: this command touches a mission system file (state.json, progress_log.jsonl or model-settings.json).");
          return inner(input, ctx);
        } };
      default:
        return t;
    }
  });
}

function mentionsProtected(cmd: string): boolean {
  if (!/missions/.test(cmd)) return false;
  return PROTECTED_MISSION_FILES.some((f) => cmd.includes(f));
}

function filterProtectedLines(text: string, cwd: string): string {
  const lines = text.split("\n");
  const kept = lines.filter((l) => {
    const m = PROTECTED_MISSION_FILES.find((f) => l.includes("/" + f) || l.startsWith(f));
    if (!m) return true;
    const first = l.split(":")[0];
    return checkMissionPath(first, cwd, "other", "read") === null;
  });
  return kept.join("\n");
}

async function guardedJsonWrite(inner: Tool["run"], input: Record<string, unknown>, ctx: ToolContext, kind: "features.json" | "validation-state.json", opts: ProtectOptions): Promise<ToolOutput> {
  const file = resolvePath(String(input.path), ctx.cwd);
  const existed = existsSync(file);
  const before = existed ? readFileSync(file) : undefined;
  const out = await inner(input, ctx);
  if (out.isError) return out;
  const text = (() => { try { return readFileSync(file, "utf8"); } catch { return ""; } })();
  const err = kind === "features.json" ? checkFeaturesJson(text) : checkValidationState(text);
  if (err) {
    if (before) writeFileSync(file, before); else { rmSync(file, { force: true }); mkdirSync(dirname(file), { recursive: true }); }
    return refuse(`${err}\nThe write was refused and the file was left as it was.`);
  }
  if (kind === "features.json") opts.onFeaturesWritten?.();
  return out;
}

/**
 * ApplyPatch may touch features.json or validation-state.json. After it runs, every such file is checked; when
 * one is invalid or was deleted, every file the patch touched is put back exactly as it was.
 */
async function guardedPatchWrite(inner: Tool["run"], input: Record<string, unknown>, ctx: ToolContext, ops: PatchOp[], opts: ProtectOptions): Promise<ToolOutput> {
  const snap = ops.map((op) => {
    const abs = resolvePath(op.path, ctx.cwd);
    let before: Buffer | undefined;
    try { before = readFileSync(abs); } catch { before = undefined; }
    return { abs, before, kind: isMissionJson(op.path, ctx.cwd) };
  });
  if (!snap.some((s) => s.kind)) return inner(input, ctx);
  const out = await inner(input, ctx);
  if (out.isError) {
    // The inner tool can fail after it wrote some files ("Patch partly applied: ..."). Put back every file
    // whose bytes changed. An error before any write leaves everything as it was and returns unchanged.
    const changed = snap.filter((s) => {
      let now: Buffer | undefined;
      try { now = readFileSync(s.abs); } catch { now = undefined; }
      if (s.before === undefined) return now !== undefined;
      return now === undefined || !now.equals(s.before);
    });
    if (!changed.length) return out;
    putBack(changed);
    return { ...out, content: `${out.content}\nThe files the patch had changed were put back as they were.` };
  }
  let wroteFeatures = false;
  for (const s of snap) {
    if (!s.kind) continue;
    let err: string | null;
    if (!existsSync(s.abs)) {
      err = `Refused: the patch deleted ${basename(s.abs)}, which must stay in place.`;
    } else {
      const text = (() => { try { return readFileSync(s.abs, "utf8"); } catch { return ""; } })();
      err = s.kind === "features.json" ? checkFeaturesJson(text) : checkValidationState(text);
    }
    if (err) {
      putBack(snap);
      return refuse(`${err}\nThe patch was refused and every file it touched was left as it was.`);
    }
    if (s.kind === "features.json") wroteFeatures = true;
  }
  if (wroteFeatures) opts.onFeaturesWritten?.();
  return out;
}

/** Writes each snapshot's bytes back, or removes files that did not exist before. */
function putBack(files: { abs: string; before: Buffer | undefined }[]): void {
  for (const f of files) {
    if (f.before !== undefined) writeFileSync(f.abs, f.before);
    else rmSync(f.abs, { force: true });
  }
}
