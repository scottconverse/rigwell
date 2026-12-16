// Daemon RPC methods for the desktop memory browser and other clients without a session.
import { statSync } from "node:fs";
import { join } from "node:path";
import { auditNotes, deleteNote, editNote, listNoteEntriesPage, listTrashNotes, readNote, restoreTrashedNote, searchNotesPage, writeNote, type MemorySearchMode } from "./store.ts";
import type { MemoryConfidence, MemoryStatus } from "./frontmatter.ts";
import { listMemoryScopes, resolveScopeRef, scopeSpecOf, type MemoryScopeKind } from "./scopes.ts";

type Params = Record<string, unknown>;

function scopeOf(p: Params) {
  const kind = (p.scopeKind ?? p.kind) as MemoryScopeKind | undefined;
  const id = (p.scopeId ?? p.id) as string | undefined;
  if (!kind || !id) throw new Error("scopeKind and scopeId are required");
  const ref = { kind, id };
  resolveScopeRef(kind, id);
  return scopeSpecOf(ref);
}

function strings(p: Params, key: string): string[] | undefined {
  const v = p[key];
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined;
}

function text(p: Params, key: string): string | undefined {
  return typeof p[key] === "string" ? p[key] as string : undefined;
}

function status(value: unknown): MemoryStatus | undefined {
  return value === "current" || value === "tentative" || value === "superseded" || value === "stale" ? value : undefined;
}

function confidence(value: unknown): MemoryConfidence | undefined {
  return value === "high" || value === "medium" || value === "low" ? value : undefined;
}

function mode(value: unknown): MemorySearchMode {
  return value === "semantic" || value === "hybrid" ? value : "lexical";
}

export function memoryMethods(): Record<string, (p: Params) => unknown> {
  return {
    memory_scopes: () => ({
      scopes: listMemoryScopes().map((scope) => {
        const spec = scopeSpecOf(scope);
        const page = listNoteEntriesPage(scope.root, { sourceBase: spec.sourceBase, fallbackSourceBase: spec.fallbackSourceBase, maxFiles: 500 });
        return { ...scope, notes: page.entries.length, truncated: page.truncated, updated: page.entries[0]?.updated };
      }),
    }),
    memory_list: (p) => {
      const scope = scopeOf(p);
      const prefix = (text(p, "prefix") ?? "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
      const tag = text(p, "tag");
      const limit = Math.max(1, Math.min(500, typeof p.limit === "number" ? Math.floor(p.limit) : 100));
      const page = listNoteEntriesPage(scope.root, { sourceBase: scope.sourceBase, fallbackSourceBase: scope.fallbackSourceBase, maxFiles: 2000 });
      const filtered = page.entries.filter((n) => (!prefix || n.path === prefix || n.path.startsWith(`${prefix}/`)) && (!tag || n.tags.some((t) => t.toLowerCase() === tag.toLowerCase())));
      return { scope: scope.scope, label: scope.label, notes: filtered.slice(0, limit), matched: filtered.length, scanned: page.scanned, truncated: page.truncated || filtered.length > limit };
    },
    memory_search: (p) => {
      const scope = scopeOf(p);
      const query = text(p, "query") ?? "";
      if (!query.trim()) throw new Error("query is required");
      return { scope: scope.scope, query, ...searchNotesPage(scope.root, query, {
        sourceBase: scope.sourceBase, fallbackSourceBase: scope.fallbackSourceBase,
        limit: Math.max(1, Math.min(100, typeof p.limit === "number" ? Math.floor(p.limit) : 20)),
        tag: text(p, "tag"), mode: mode(p.mode), maxFiles: 2000,
      }) };
    },
    memory_audit: (p) => {
      const scope = scopeOf(p);
      return { scope: scope.scope, ...auditNotes(scope.root, { sourceBase: scope.sourceBase, fallbackSourceBase: scope.fallbackSourceBase, maxFiles: 2000 }) };
    },
    memory_read: (p) => {
      const scope = scopeOf(p);
      const path = text(p, "path");
      if (!path) throw new Error("path is required");
      const note = readNote(scope.root, path, { sourceBase: scope.sourceBase, fallbackSourceBase: scope.fallbackSourceBase });
      const abs = join(scope.root, note.path);
      const st = statSync(abs);
      return {
        scope: scope.scope, path: note.path, title: note.title, meta: note.meta, content: note.body, sha256: note.sha256,
        bytes: note.sizeBytes, updated: note.updated, mtimeMs: st.mtimeMs, sourcesChanged: note.sourcesChanged, sourcesMissing: note.sourcesMissing,
      };
    },
    memory_write: async (p) => {
      const scope = scopeOf(p);
      const path = text(p, "path");
      const content = text(p, "content");
      if (!path || content === undefined) throw new Error("path and content are required");
      const modeValue = p.mode === "replace" || p.mode === "append" ? p.mode : "create";
      return { scope: scope.scope, ...(await writeNote(scope.root, path, content, {
        mode: modeValue, title: text(p, "title"), tags: strings(p, "tags"), sources: strings(p, "sources"), summary: text(p, "summary"),
        status: status(p.status), confidence: confidence(p.confidence), supersedes: text(p, "supersedes"), expectedSha256: text(p, "expectedSha256"),
        author: text(p, "author") ?? "memory-browser", maxBytes: 1024 * 1024, sourceBase: scope.sourceBase, fallbackSourceBase: scope.fallbackSourceBase,
      })) };
    },
    memory_edit: async (p) => {
      const scope = scopeOf(p);
      const path = text(p, "path");
      if (!path) throw new Error("path is required");
      return { scope: scope.scope, ...(await editNote(scope.root, path, text(p, "oldText") ?? "", text(p, "newText") ?? "", {
        author: text(p, "author") ?? "memory-browser", expectedSha256: text(p, "expectedSha256"), renameTo: text(p, "renameTo"),
        title: text(p, "title"), summary: text(p, "summary"), tags: strings(p, "tags"), sources: strings(p, "sources"),
        status: status(p.status), confidence: confidence(p.confidence), maxBytes: 1024 * 1024,
        sourceBase: scope.sourceBase, fallbackSourceBase: scope.fallbackSourceBase,
      })) };
    },
    memory_delete: async (p) => {
      const scope = scopeOf(p);
      const path = text(p, "path");
      if (!path) throw new Error("path is required");
      return { scope: scope.scope, ...(await deleteNote(scope.root, path, { trashRoot: scope.trashRoot, expectedSha256: text(p, "expectedSha256") })) };
    },
    memory_trash: (p) => {
      const scope = scopeOf(p);
      return { scope: scope.scope, entries: listTrashNotes(scope.trashRoot) };
    },
    memory_restore: (p) => {
      const scope = scopeOf(p);
      const name = text(p, "name");
      if (!name) throw new Error("name is required");
      return { scope: scope.scope, ...restoreTrashedNote(scope.root, scope.trashRoot, name) };
    },
  };
}
