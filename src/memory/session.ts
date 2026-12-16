// Builds the per-session memory view: project scope, workstream/mission scopes, ranked index, and tools.
import { join } from "node:path";
import { rigwellHome } from "../storage/paths.ts";
import { renderMemoryBlock, type MemoryBlockScope } from "./index.ts";
import { ensureProjectDir, resolveProjectIdentity } from "./project.ts";
import { listNotesPage, rankNotes } from "./store.ts";
import { createMemoryTools } from "./tools.ts";
import type { MemoryNote } from "./store.ts";
import type { MemoryNoteEntry } from "./store.ts";
import type { MemorySession, MemorySessionOptions, MemoryScopeSpec, MemorySettings } from "./types.ts";

function bounded(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(min, Math.min(max, Math.floor(value))) : fallback;
}

function entryOf(note: MemoryNote): MemoryNoteEntry {
  const { content: _content, body: _body, meta: _meta, sha256: _sha, sourcesMissing: _missing, ...entry } = note;
  return entry;
}

/**
 * Returns undefined when memory is off, the project is untrusted, or the working
 * directory is the user's home. That keeps the feature invisible when disabled.
 */
export function createMemorySession(opts: MemorySessionOptions): MemorySession | undefined {
  if (!opts.enabled) return undefined;
  if (opts.projectTrusted === false) return undefined;
  const identity = resolveProjectIdentity(opts.cwd);
  if (!identity) return undefined;
  const { dir } = ensureProjectDir(identity);
  const maxChars = bounded(opts.settings?.indexMaxChars, 1000, 12000, 6000);
  const maxNotes = bounded(opts.settings?.maxNotes, 50, 2000, 500);
  const settings: MemorySettings = { ...(opts.settings ?? {}), maxNotes };

  const project: MemoryScopeSpec = {
    scope: "project",
    label: identity.name,
    root: dir,
    trashRoot: join(rigwellHome(), "memory", "trash", "project", identity.id),
    sourceBase: opts.cwd,
    fallbackSourceBase: identity.root,
    write: true,
  };
  const scopes: MemoryScopeSpec[] = [
    project,
    ...(opts.extraScopes ?? []).map((scope) => ({ ...scope, write: true })),
  ];

  const session: MemorySession = {
    enabled: true,
    project: identity,
    scopes,
    settings,
    blocks(query?: string) {
      return this.refresh(query);
    },
    refresh(query?: string) {
      const blocks: string[] = [];
      for (const scope of scopes) {
        const page = listNotesPage(scope.root, {
          sourceBase: scope.sourceBase,
          fallbackSourceBase: scope.fallbackSourceBase,
          maxFiles: maxNotes,
        });
        const ranked = rankNotes(page.notes, query).slice(0, maxNotes).map(entryOf);
        const block = renderMemoryBlock(scope.scope as MemoryBlockScope, scope.label, ranked, {
          maxChars: scope.scope === "project" ? maxChars : Math.min(3000, maxChars),
          maxEntries: scope.scope === "project" ? 30 : 15,
        });
        if (block) blocks.push(block);
      }
      return blocks;
    },
    addScope(scope) {
      const current = scopes.findIndex((s) => s.scope === scope.scope);
      if (current >= 0) scopes[current] = { ...scope, write: scope.write !== false };
      else scopes.push({ ...scope, write: scope.write !== false });
    },
    tools(toolOpts) {
      return createMemoryTools(session, toolOpts.readOnly || toolOpts.isChild);
    },
    status() {
      const page = listNotesPage(project.root, {
        sourceBase: project.sourceBase,
        fallbackSourceBase: project.fallbackSourceBase,
        maxFiles: maxNotes,
      });
      const blocks = this.blocks();
      return { projectId: identity.id, projectName: identity.name, notes: page.notes.length, indexChars: blocks.join("\n").length, truncated: page.truncated };
    },
  };

  return session;
}

/** Children in the same repository share the parent's view; a child in another repo gets its own project scope. */
export function childMemorySession(parent: MemorySession | undefined, sessionId: string, cwd: string): MemorySession | undefined {
  if (!parent) return undefined;
  const child = resolveProjectIdentity(cwd);
  if (!child) return undefined;
  if (child.id === parent.project.id) return parent;
  return createMemorySession({
    cwd, sessionId, enabled: true, projectTrusted: true, settings: parent.settings,
  });
}
