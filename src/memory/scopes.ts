// Storage roots and scope discovery for project, workstream, and mission memory.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { rigwellHome } from "../storage/paths.ts";
import { missionsRoot } from "../missions/store.ts";
import { workstreamsRoot } from "../workstreams/store.ts";
import { resolveProjectIdentity, projectDirFor, projectsRoot, type ProjectIdentity } from "./project.ts";
import type { MemoryScopeSpec } from "./types.ts";

export type MemoryScopeKind = "project" | "workstream" | "mission";

export interface MemoryScopeRef {
  kind: MemoryScopeKind;
  id: string;
}

export interface MemoryScopeInfo extends MemoryScopeRef {
  label: string;
  root: string;
  noteCount?: number;
  updated?: string;
}

const safeId = (id: string) => {
  if (typeof id !== "string" || !/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error("Invalid memory scope id");
  return id;
};

export const memoryRoot = () => join(rigwellHome(), "memory");
export const workstreamMemoryRoot = (id: string) => join(memoryRoot(), "workstreams", safeId(id));
export const missionMemoryRoot = (id: string) => join(memoryRoot(), "missions", safeId(id));
export const memoryTrashRoot = (kind: MemoryScopeKind, id: string) => join(memoryRoot(), "trash", kind, safeId(id));

function labelFromJson(file: string, keys: string[]): string | undefined {
  try {
    const value = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    for (const key of keys) if (typeof value[key] === "string" && value[key]) return String(value[key]);
  } catch { /* missing or invalid metadata */ }
  return undefined;
}

function workstreamLabel(id: string): string {
  return labelFromJson(join(workstreamsRoot(), id, "workstream.json"), ["title"]) ?? id;
}

function missionLabel(id: string): string {
  try {
    for (const sessionId of readdirSync(missionsRoot()).slice(0, 500)) {
      if (!/^[a-zA-Z0-9_-]+$/.test(sessionId)) continue;
      const dir = join(missionsRoot(), sessionId);
      const state = labelFromJson(join(dir, "state.json"), ["missionId"]);
      if (state !== id) continue;
      const title = labelFromJson(join(dir, "mission.md"), []) ?? (() => {
        try { return readFileSync(join(dir, "mission.md"), "utf8").split("\n")[0]?.replace(/^#\s*/, "").trim(); } catch { return undefined; }
      })();
      return title || id;
    }
  } catch { /* no missions */ }
  return id;
}

export function workstreamMemoryScope(id: string, cwd: string, label?: string): MemoryScopeSpec {
  const sid = safeId(id);
  return {
    scope: "workstream", label: label || workstreamLabel(sid), root: workstreamMemoryRoot(sid),
    trashRoot: memoryTrashRoot("workstream", sid), sourceBase: cwd, write: true,
  };
}

export function missionMemoryScope(id: string, cwd: string, label?: string): MemoryScopeSpec {
  const sid = safeId(id);
  return {
    scope: "mission", label: label || missionLabel(sid), root: missionMemoryRoot(sid),
    trashRoot: memoryTrashRoot("mission", sid), sourceBase: cwd, write: true,
  };
}

export function scopeRoot(ref: MemoryScopeRef): string {
  const id = safeId(ref.id);
  if (ref.kind === "project") return join(projectsRoot(), id);
  if (ref.kind === "workstream") return workstreamMemoryRoot(id);
  return missionMemoryRoot(id);
}

function storedPath(file: string, key: string): string | undefined {
  try {
    const value = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    return typeof value[key] === "string" && value[key] ? String(value[key]) : undefined;
  } catch { return undefined; }
}

function missionWorkingDirectory(id: string): string | undefined {
  try {
    for (const sessionId of readdirSync(missionsRoot()).slice(0, 500)) {
      const dir = join(missionsRoot(), sessionId);
      if (storedPath(join(dir, "state.json"), "missionId") !== id) continue;
      return storedPath(join(dir, "state.json"), "workingDirectory");
    }
  } catch { /* no missions */ }
  return undefined;
}

/** A full scope spec for store operations outside an active session (CLI, desktop, sync). */
export function scopeSpecOf(ref: MemoryScopeRef): MemoryScopeSpec {
  const id = safeId(ref.id);
  const info = resolveScopeRef(ref.kind, id);
  const sourceBase = ref.kind === "project"
    ? storedPath(join(info.root, "project.json"), "root") ?? process.cwd()
    : ref.kind === "workstream"
      ? storedPath(join(workstreamsRoot(), id, "workstream.json"), "cwd") ?? process.cwd()
      : missionWorkingDirectory(id) ?? process.cwd();
  return {
    scope: ref.kind, label: info.label, root: info.root, trashRoot: scopeTrashRoot(ref),
    sourceBase, fallbackSourceBase: ref.kind === "project" ? storedPath(join(info.root, "project.json"), "root") : undefined,
    write: true,
  };
}

export function scopeTrashRoot(ref: MemoryScopeRef): string {
  return memoryTrashRoot(ref.kind, ref.id);
}

export function projectMemoryScope(identity: ProjectIdentity, cwd: string): MemoryScopeSpec {
  return {
    scope: "project", label: identity.name, root: projectDirFor(identity), trashRoot: memoryTrashRoot("project", identity.id),
    sourceBase: cwd, fallbackSourceBase: identity.root, write: true,
  };
}

function dirs(root: string): string[] {
  try {
    return readdirSync(root).filter((name) => /^[a-zA-Z0-9_-]+$/.test(name)).sort();
  } catch {
    return [];
  }
}

export function listMemoryScopes(): MemoryScopeInfo[] {
  const out: MemoryScopeInfo[] = [];
  const seen = new Set<string>();
  const add = (kind: MemoryScopeKind, id: string, label: string, root: string) => {
    const key = `${kind}/${id}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ kind, id, label, root });
  };
  for (const id of dirs(projectsRoot())) {
    const label = labelFromJson(join(projectsRoot(), id, "project.json"), ["name"]) ?? id;
    add("project", id, label, join(projectsRoot(), id));
  }
  for (const id of dirs(join(memoryRoot(), "workstreams"))) add("workstream", id, workstreamLabel(id), workstreamMemoryRoot(id));
  for (const id of dirs(workstreamsRoot())) {
    if (existsSync(join(workstreamsRoot(), id, "workstream.json"))) add("workstream", id, workstreamLabel(id), workstreamMemoryRoot(id));
  }
  for (const id of dirs(join(memoryRoot(), "missions"))) add("mission", id, missionLabel(id), missionMemoryRoot(id));
  try {
    for (const sessionId of readdirSync(missionsRoot()).slice(0, 500)) {
      if (!/^[a-zA-Z0-9_-]+$/.test(sessionId)) continue;
      const id = labelFromJson(join(missionsRoot(), sessionId, "state.json"), ["missionId"]);
      if (id) add("mission", id, missionLabel(id), missionMemoryRoot(id));
    }
  } catch { /* no missions */ }
  return out;
}

export function resolveScopeRef(kind: string, id: string): MemoryScopeInfo {
  if (kind !== "project" && kind !== "workstream" && kind !== "mission") throw new Error(`Unknown memory scope kind: ${kind}`);
  const sid = safeId(id);
  const root = scopeRoot({ kind, id: sid });
  const label = kind === "project"
    ? labelFromJson(join(root, "project.json"), ["name"]) ?? sid
    : kind === "workstream" ? workstreamLabel(sid) : missionLabel(sid);
  return { kind, id: sid, label, root };
}

export function projectScopeForCwd(cwd: string): MemoryScopeInfo {
  const identity = resolveProjectIdentity(cwd);
  if (!identity) throw new Error("No project identity for this folder");
  const dir = projectDirFor(identity);
  return { kind: "project", id: identity.id, label: identity.name, root: dir };
}
