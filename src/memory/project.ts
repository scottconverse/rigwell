// Canonical project identity for memory. A repository is one project across all
// of its worktrees, so the key comes from the main worktree (or the Git common
// directory when the main worktree is gone), never from the current worktree path.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { canonicalPath } from "../worktree/git.ts";
import { rigwellHome, userHomeDir } from "../storage/paths.ts";
import { sha256 } from "../storage/search-text.ts";
import { atomicWrite } from "./files.ts";

export interface ProjectIdentity {
  id: string;
  name: string;
  root: string;
  gitCommonDir?: string;
}

export interface ProjectManifest extends ProjectIdentity {
  schema: 1;
  createdAt: string;
  aliases?: string[];
  disabled?: boolean;
}

function git(cwd: string, args: string[]): string | null {
  try {
    return execFileSync("git", ["-C", cwd, ...args], {
      encoding: "utf8", timeout: 1500, windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim() || null;
  } catch {
    return null;
  }
}

function safeName(name: string): string {
  const s = name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return s || "project";
}

function insideHome(root: string): boolean {
  const home = canonicalPath(userHomeDir());
  return root === home;
}

/** The shared memory key and the root paths a worktree's notes resolve against. */
export function resolveProjectIdentity(cwd: string): ProjectIdentity | null {
  const start = canonicalPath(cwd);
  const top = git(start, ["rev-parse", "--show-toplevel"]);
  const commonRaw = git(start, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
    ?? git(start, ["rev-parse", "--git-common-dir"]);
  const commonDir = commonRaw ? canonicalPath(isAbsolute(commonRaw) ? commonRaw : join(start, commonRaw)) : undefined;

  let root = top ? canonicalPath(top) : start;
  const worktrees = git(start, ["worktree", "list", "--porcelain"]);
  if (worktrees) {
    const first = /^worktree\s+(.+)$/m.exec(worktrees)?.[1]?.trim();
    if (first && existsSync(first)) root = canonicalPath(first);
  }
  if (!top && commonDir) {
    const parent = canonicalPath(join(commonDir, ".."));
    if (existsSync(parent)) root = parent;
  }
  if (insideHome(root)) return null;
  const name = basename(root) || "project";
  return { id: `${safeName(name)}-${sha256(root).slice(0, 8)}`, name, root, ...(commonDir ? { gitCommonDir: commonDir } : {}) };
}

export function projectsRoot(): string {
  return join(rigwellHome(), "memory", "projects");
}

export function projectDirFor(identity: ProjectIdentity): string {
  return join(projectsRoot(), identity.id);
}

function readManifest(dir: string): ProjectManifest | null {
  try {
    const value = JSON.parse(readFileSync(join(dir, "project.json"), "utf8")) as ProjectManifest;
    if (!value || typeof value !== "object" || typeof value.id !== "string" || typeof value.root !== "string") return null;
    return value;
  } catch {
    return null;
  }
}

function sameProject(a: ProjectManifest, b: ProjectIdentity): boolean {
  const aliases = a.aliases ?? [];
  return a.id === b.id || a.root === b.root || (!!a.gitCommonDir && a.gitCommonDir === b.gitCommonDir)
    || aliases.includes(b.root) || (!!b.gitCommonDir && aliases.includes(b.gitCommonDir));
}

/**
 * Finds an existing project directory by key, then by canonical root or common
 * directory, so a moved or renamed checkout keeps its notes. Creates the folder
 * and manifest when no match exists.
 */
export function ensureProjectDir(identity: ProjectIdentity): { dir: string; manifest: ProjectManifest } {
  const direct = projectDirFor(identity);
  const existing = readManifest(direct);
  if (existing) return { dir: direct, manifest: existing };

  try {
    for (const name of readdirSync(projectsRoot()).slice(0, 500)) {
      const dir = join(projectsRoot(), name);
      const manifest = readManifest(dir);
      if (manifest && sameProject(manifest, identity)) return { dir, manifest };
    }
  } catch {
    /* no projects yet */
  }

  mkdirSync(direct, { recursive: true, mode: 0o700 });
  const manifest: ProjectManifest = {
    ...identity,
    schema: 1,
    createdAt: new Date().toISOString(),
    aliases: [],
  };
  atomicWrite(join(direct, "project.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return { dir: direct, manifest };
}

export function readProjectManifest(dir: string): ProjectManifest | null {
  return readManifest(dir);
}
