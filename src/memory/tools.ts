// Six agent tools for project memory. Paths are relative to a server-resolved
// scope root; the model never supplies an absolute path or an arbitrary root.
import { statSync } from "node:fs";
import { join } from "node:path";
import type { Tool, ToolOutput } from "../core/types.ts";
import { fail, intArg, ok, promptDesc, promptSchema, strArg } from "../tools/util.ts";
import { auditNotes, deleteNote, editNote, listNoteEntriesPage, readNote, searchNotesPage, writeNote, type MemorySearchMode } from "./store.ts";
import type { MemoryAccess, MemoryScopeSpec } from "./types.ts";
import type { MemoryConfidence, MemoryStatus } from "./frontmatter.ts";

function pickScope(access: MemoryAccess, input: Record<string, unknown>): MemoryScopeSpec {
  const wanted = typeof input.scope === "string" ? input.scope : undefined;
  if (wanted) {
    const found = access.scopes.find((s) => s.scope === wanted);
    if (!found) throw new Error(`Memory scope "${wanted}" is not available in this session.`);
    return found;
  }
  return access.scopes[0];
}

function strings(input: Record<string, unknown>, key: string): string[] | undefined {
  const v = input[key];
  if (!Array.isArray(v)) return undefined;
  return v.filter((x): x is string => typeof x === "string");
}

function statuses(value: unknown): MemoryStatus | undefined {
  return value === "current" || value === "tentative" || value === "superseded" || value === "stale" ? value : undefined;
}

function confidences(value: unknown): MemoryConfidence | undefined {
  return value === "high" || value === "medium" || value === "low" ? value : undefined;
}

function searchMode(value: unknown): MemorySearchMode {
  return value === "semantic" || value === "hybrid" ? value : "lexical";
}

function result(value: unknown): ToolOutput {
  return ok(JSON.stringify(value));
}

function error(e: unknown): ToolOutput {
  return fail(e instanceof Error ? e.message : String(e));
}

function requirePath(input: Record<string, unknown>): string {
  const path = strArg(input, "path");
  if (!path || !path.trim()) throw new Error("path is required.");
  return path;
}

function scanLimit(access: MemoryAccess): number {
  const configured = access.settings.maxNotes;
  return typeof configured === "number" && Number.isFinite(configured)
    ? Math.max(50, Math.min(2000, Math.floor(configured)))
    : 500;
}

export function createMemoryTools(access: MemoryAccess, readOnly: boolean): Tool[] {
  const tools: Tool[] = [
    {
      name: "MemoryList",
      description: promptDesc("MemoryList"),
      inputSchema: promptSchema("MemoryList"),
      category: "read",
      async run(input) {
        try {
          const scope = pickScope(access, input);
          const prefix = (strArg(input, "prefix") ?? "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
          const tag = strArg(input, "tag");
          const limit = Math.max(1, Math.min(200, intArg(input, "limit") ?? 50));
          const page = listNoteEntriesPage(scope.root, {
            sourceBase: scope.sourceBase, fallbackSourceBase: scope.fallbackSourceBase, maxFiles: scanLimit(access),
          });
          const filtered = page.entries.filter((n) => {
            if (prefix && n.path !== prefix && !n.path.startsWith(`${prefix}/`)) return false;
            if (tag && !n.tags.some((t) => t.toLowerCase() === tag.toLowerCase())) return false;
            return true;
          });
          const output: Record<string, unknown> = {
            scope: scope.scope, notes: filtered.slice(0, limit), matched: filtered.length,
            scanned: page.scanned, truncated: page.truncated || filtered.length > limit, totalExact: !page.truncated,
          };
          if (!page.truncated) output.total = filtered.length;
          return result(output);
        } catch (e) { return error(e); }
      },
    },
    {
      name: "MemoryRead",
      description: promptDesc("MemoryRead"),
      inputSchema: promptSchema("MemoryRead"),
      category: "read",
      async run(input, ctx) {
        try {
          const scope = pickScope(access, input);
          const note = readNote(scope.root, requirePath(input), {
            sourceBase: scope.sourceBase, fallbackSourceBase: scope.fallbackSourceBase,
          });
          const abs = join(scope.root, note.path);
          const st = statSync(abs);
          ctx.readFiles.set(abs, { mtimeMs: st.mtimeMs, size: st.size });
          const offset = Math.max(1, intArg(input, "offset") ?? 1);
          const limit = Math.max(1, Math.min(2000, intArg(input, "limit") ?? 400));
          const lines = note.body === "" ? [] : (note.body.endsWith("\n") ? note.body.slice(0, -1) : note.body).split("\n");
          if (offset > lines.length) throw new Error(`offset ${offset} is past the end of the note, which has ${lines.length} lines.`);
          const selected = lines.slice(offset - 1, offset - 1 + limit);
          const warning = note.sourcesChanged
            ? "A source changed after this note was written; verify it before relying on the note."
            : note.sourcesMissing.length
              ? `Source not found: ${note.sourcesMissing.slice(0, 3).join(", ")}. Verify the note.`
              : "";
          return result({
            path: note.path, scope: scope.scope, title: note.title, meta: note.meta,
            content: selected.join("\n"), offset, lines: selected.length, totalLines: lines.length,
            more: offset - 1 + selected.length < lines.length, bytes: note.sizeBytes, sha256: note.sha256,
            ...(warning ? { warning } : {}),
          });
        } catch (e) { return error(e); }
      },
    },
    {
      name: "MemorySearch",
      description: promptDesc("MemorySearch"),
      inputSchema: promptSchema("MemorySearch"),
      category: "read",
      async run(input) {
        try {
          const scope = pickScope(access, input);
          const query = strArg(input, "query");
          if (!query || !query.trim()) throw new Error("query is required.");
          const mode = searchMode(input.mode);
          const page = searchNotesPage(scope.root, query, {
            sourceBase: scope.sourceBase, fallbackSourceBase: scope.fallbackSourceBase,
            limit: Math.max(1, Math.min(20, intArg(input, "limit") ?? 10)), tag: strArg(input, "tag"),
            maxFiles: scanLimit(access), mode,
          });
          const output: Record<string, unknown> = {
            scope: scope.scope, query, mode, hits: page.hits, matched: page.matched,
            scanned: page.scanned, truncated: page.truncated || page.matched > page.hits.length,
            totalExact: !page.truncated,
          };
          if (!page.truncated) output.total = page.matched;
          return result(output);
        } catch (e) { return error(e); }
      },
    },
    {
      name: "MemoryAudit",
      description: promptDesc("MemoryAudit"),
      inputSchema: promptSchema("MemoryAudit"),
      category: "read",
      async run(input) {
        try {
          const scope = pickScope(access, input);
          const report = auditNotes(scope.root, {
            sourceBase: scope.sourceBase, fallbackSourceBase: scope.fallbackSourceBase, maxFiles: scanLimit(access),
          });
          return result({ scope: scope.scope, ...report });
        } catch (e) { return error(e); }
      },
    },
  ];

  if (readOnly) return tools;

  tools.push(
    {
      name: "MemoryWrite",
      description: promptDesc("MemoryWrite"),
      inputSchema: promptSchema("MemoryWrite"),
      category: "edit",
      async run(input, ctx) {
        try {
          const scope = pickScope(access, input);
          if (!scope.write) throw new Error(`Memory scope "${scope.scope}" is read-only in this session.`);
          const path = requirePath(input);
          const content = strArg(input, "content");
          if (content === undefined) throw new Error("content is required.");
          const mode = input.mode === "replace" || input.mode === "append" ? input.mode : "create";
          const out = await writeNote(scope.root, path, content, {
            mode,
            title: strArg(input, "title"),
            tags: strings(input, "tags"),
            sources: strings(input, "sources"),
            summary: strArg(input, "summary"),
            status: statuses(input.status),
            confidence: confidences(input.confidence),
            supersedes: strArg(input, "supersedes"),
            expectedSha256: strArg(input, "expectedSha256"),
            author: ctx.sessionId,
            maxBytes: access.settings.maxNoteBytes,
            sourceBase: scope.sourceBase,
            fallbackSourceBase: scope.fallbackSourceBase,
          });
          try {
            const st = statSync(join(scope.root, out.path));
            ctx.readFiles.set(join(scope.root, out.path), { mtimeMs: st.mtimeMs, size: st.size });
          } catch { /* the note was just written; a stat failure only affects the next freshness check */ }
          return result({ scope: scope.scope, ...out });
        } catch (e) { return error(e); }
      },
    },
    {
      name: "MemoryEdit",
      description: promptDesc("MemoryEdit"),
      inputSchema: promptSchema("MemoryEdit"),
      category: "edit",
      async run(input, ctx) {
        try {
          const scope = pickScope(access, input);
          if (!scope.write) throw new Error(`Memory scope "${scope.scope}" is read-only in this session.`);
          const newText = strArg(input, "newText") ?? "";
          const out = await editNote(scope.root, requirePath(input), strArg(input, "oldText") ?? "", newText, {
            author: ctx.sessionId,
            expectedSha256: strArg(input, "expectedSha256"),
            renameTo: strArg(input, "renameTo"),
            title: strArg(input, "title"),
            summary: strArg(input, "summary"),
            tags: strings(input, "tags"),
            sources: strings(input, "sources"),
            status: statuses(input.status),
            confidence: confidences(input.confidence),
            maxBytes: access.settings.maxNoteBytes,
            sourceBase: scope.sourceBase,
            fallbackSourceBase: scope.fallbackSourceBase,
          });
          try {
            const st = statSync(join(scope.root, out.path));
            ctx.readFiles.set(join(scope.root, out.path), { mtimeMs: st.mtimeMs, size: st.size });
          } catch { /* see MemoryWrite */ }
          return result({ scope: scope.scope, ...out });
        } catch (e) { return error(e); }
      },
    },
    {
      name: "MemoryDelete",
      description: promptDesc("MemoryDelete"),
      inputSchema: promptSchema("MemoryDelete"),
      category: "edit",
      async run(input, ctx) {
        try {
          const scope = pickScope(access, input);
          if (!scope.write) throw new Error(`Memory scope "${scope.scope}" is read-only in this session.`);
          const path = requirePath(input);
          const abs = join(scope.root, path);
          const rec = ctx.readFiles.get(abs);
          if (!rec) throw new Error(`${path} has not been read in this session. Read it first, then delete it.`);
          let st;
          try { st = statSync(abs); } catch { throw new Error(`Memory note not found: ${path}`); }
          if (st.mtimeMs !== rec.mtimeMs || st.size !== rec.size) throw new Error(`${path} changed since you read it. Read it again, then delete it.`);
          const out = await deleteNote(scope.root, path, {
            trashRoot: scope.trashRoot, expectedSha256: strArg(input, "expectedSha256"), readFiles: ctx.readFiles,
          });
          ctx.readFiles.delete(abs);
          return result({ scope: scope.scope, ...out });
        } catch (e) { return error(e); }
      },
    },
  );
  return tools;
}
