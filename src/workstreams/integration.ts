// Workstream integration branches: a lead-owned branch and worktree where member work is merged.
// The user's own branch is never checked out or changed here.
import { existsSync } from "node:fs";
import path from "node:path";
import { classifyCommand } from "../permissions/command.ts";
import type { WorktreeManager, ManagedWorktree } from "../worktree/manager.ts";
import { git, repoTopLevel } from "../worktree/git.ts";
import type { WorkstreamIntegration } from "./store.ts";
import type { WorkstreamStore } from "./store.ts";

export interface IntegrationRequest {
  branch?: string;
  validators?: string[];
  autoMerge?: boolean;
}

export interface IntegrationSource {
  branch: string;
  path: string;
  cwd: string;
  worktree: ManagedWorktree;
}

const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,198}$/;

/** Validates the proposal's integration object before the user sees it. */
export function approvedIntegration(raw: unknown): IntegrationRequest | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("integration must be an object");
  const value = raw as Record<string, unknown>;
  if (value.branch !== undefined) {
    if (typeof value.branch !== "string" || !value.branch.trim() || value.branch !== value.branch.trim()) throw new Error("integration.branch must be a non-empty branch name");
    const branch = value.branch;
    const parts = branch.split("/");
    if (!BRANCH.test(branch) || branch.includes("..") || branch.includes("@{") || branch.includes("\\") || branch.endsWith("/") || branch.endsWith(".") || branch.endsWith(".lock") || parts.some((part) => !part || part.startsWith("."))) {
      throw new Error(`Unsafe integration branch name: ${branch}`);
    }
  }
  let validators: string[] | undefined;
  if (value.validators !== undefined) {
    if (!Array.isArray(value.validators) || value.validators.length > 20) throw new Error("integration.validators must be an array of at most 20 commands");
    validators = value.validators.map((command) => {
      if (typeof command !== "string" || !command.trim() || command !== command.trim() || /[\r\n\x00]/.test(command) || command.length > 2000) throw new Error("Each integration validator must be one exact command string");
      const kind = classifyCommand(command, { allow: [], deny: [], block: [] });
      if (kind.kind === "block") throw new Error(`Validator ${JSON.stringify(command)} is blocked: ${kind.match.reason}`);
      if (kind.kind === "ask") throw new Error(`Validator ${JSON.stringify(command)} needs interactive approval and cannot run automatically`);
      return command;
    });
    validators = [...new Set(validators)];
  }
  if (value.autoMerge !== undefined && typeof value.autoMerge !== "boolean") throw new Error("integration.autoMerge must be a boolean");
  const autoMerge = value.autoMerge === true;
  if (autoMerge && !validators?.length) throw new Error("integration.autoMerge requires at least one validator command");
  return {
    ...(typeof value.branch === "string" ? { branch: value.branch } : {}),
    ...(validators ? { validators } : {}),
    ...(autoMerge ? { autoMerge } : {}),
  };
}

function inside(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  if (!rel) return true;
  if (path.isAbsolute(rel)) return false;
  const first = rel.split(path.sep)[0]!;
  return process.platform === "win32" ? first.toLowerCase() !== ".." : first !== "..";
}

/** The session cwd inside a worktree, when the lead works below the repository root. */
async function cwdInside(repoRoot: string, cwd: string, worktreePath: string): Promise<string> {
  const rel = path.relative(path.resolve(repoRoot), path.resolve(cwd));
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return worktreePath;
  const candidate = path.join(worktreePath, rel);
  return existsSync(candidate) ? candidate : worktreePath;
}

/** Creates or reopens the integration worktree for a Workstream record. */
export async function openIntegration(w: Pick<import("./store.ts").Workstream, "id" | "title" | "cwd" | "integration">, manager: WorktreeManager, log?: (line: string) => void): Promise<IntegrationSource> {
  const integration = w.integration;
  if (!integration) throw new Error("This Workstream has no integration branch");
  const repoRoot = await repoTopLevel(w.cwd);
  if (!repoRoot) throw new Error("An integration branch requires the lead to work in a Git repository");
  const live = integration.path ? await manager.get(integration.path) : null;
  const worktree = live ?? await (async () => {
    const exists = (await git(repoRoot, ["show-ref", "--verify", "-q", `refs/heads/${integration.branch}`])).code === 0;
    const created = await manager.create({
      repoRoot,
      sessionId: `workstream-integration-${w.id}`,
      branchMode: exists ? "existing" : "copy",
      branch: integration.branch,
      lifecycle: "persistent",
      prompt: w.title,
    });
    log?.(`[workstream] integration branch ${integration.branch} at ${created.path}`);
    return created;
  })();
  const cwd = await cwdInside(repoRoot, w.cwd, worktree.path);
  return { branch: integration.branch, path: worktree.path, cwd, worktree };
}

/** Creates or reopens the integration worktree and records its path on the Workstream. */
export async function ensureIntegration(store: WorkstreamStore, manager: WorktreeManager, log?: (line: string) => void): Promise<IntegrationSource> {
  const w = store.read();
  const source = await openIntegration(w, manager, log);
  if (w.integration && w.integration.path !== source.path) {
    store.update({ integration: { ...w.integration, path: source.path } });
    store.event("workstream_integration_ready", { branch: source.branch, path: source.path });
  }
  return source;
}

/** True when `ancestor` is already in `branch`'s history. */
export async function isAncestor(repo: string, ancestor: string, branch: string): Promise<boolean> {
  return (await git(repo, ["merge-base", "--is-ancestor", ancestor, branch])).code === 0;
}

export async function abortStaleMerge(repo: string): Promise<boolean> {
  const merging = (await git(repo, ["rev-parse", "-q", "--verify", "MERGE_HEAD"])).code === 0;
  if (merging) await git(repo, ["merge", "--abort"]);
  return merging;
}

/** Commits all user changes in a worktree before a sync. Setup output is ignored by manager.status(). */
export async function checkpoint(repo: string, files: string[], message: string): Promise<string | null> {
  if (!files.length) return null;
  const added = await git(repo, ["add", "-A", "--", ...files]);
  if (added.code !== 0) throw new Error(`Cannot checkpoint worktree: ${(added.stderr || added.stdout).trim()}`);
  const identity = (await git(repo, ["config", "user.email"])).stdout.trim()
    ? []
    : ["-c", "user.name=Rigwell", "-c", "user.email=rigwell@localhost"];
  const commit = await git(repo, [...identity, "commit", "-m", message]);
  if (commit.code !== 0) throw new Error(`Cannot checkpoint worktree: ${(commit.stderr || commit.stdout).trim()}`);
  return (await git(repo, ["rev-parse", "HEAD"])).stdout.trim();
}

export function integrationConfigured(integration: WorkstreamIntegration | undefined): integration is WorkstreamIntegration {
  return !!integration;
}
