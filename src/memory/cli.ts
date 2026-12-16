// `rigwell memory`: list, search, read, write, edit, delete, restore, audit, repair, export, import.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ensureProjectDir, resolveProjectIdentity } from "./project.ts";
import { projectMemoryScope, listMemoryScopes, resolveScopeRef, scopeSpecOf, type MemoryScopeKind } from "./scopes.ts";
import {
  auditNotes, deleteNote, editNote, listNoteEntriesPage, listTrashNotes, readNote, restoreTrashedNote, searchNotesPage, writeNote,
  type MemorySearchMode,
} from "./store.ts";
import type { MemoryConfidence, MemoryStatus } from "./frontmatter.ts";
import type { MemoryScopeSpec } from "./types.ts";
import { exportMemoryBundle, importMemoryBundle, parseMemoryBundle } from "./share.ts";

interface Flags { _: string[]; [key: string]: unknown }

function parse(argv: string[]): Flags {
  const out: Flags = { _: [] };
  const bool = new Set(["overwrite", "json", "help"]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) { out._.push(arg); continue; }
    const key = arg.slice(2);
    if (bool.has(key)) { out[key] = true; continue; }
    const value = argv[++i];
    if (value === undefined) throw new Error(`--${key} needs a value`);
    if (key === "tag" || key === "source") {
      const list = (out[key] as string[] | undefined) ?? [];
      list.push(value);
      out[key] = list;
    } else out[key] = value;
  }
  return out;
}

function flag(flags: Flags, key: string): string | undefined {
  const value = flags[key];
  return typeof value === "string" ? value : undefined;
}

function listFlags(flags: Flags, key: string): string[] | undefined {
  const value = flags[key];
  if (Array.isArray(value)) return value as string[];
  return typeof value === "string" ? [value] : undefined;
}

function scopeFrom(flags: Flags, required = true): MemoryScopeSpec | undefined {
  const kind = flag(flags, "scope") as MemoryScopeKind | undefined;
  const id = flag(flags, "id");
  if (kind === "workstream" || kind === "mission") {
    if (!id) throw new Error(`--id is required for ${kind} scope`);
    return scopeSpecOf({ kind, id });
  }
  if (kind === "project" && id) return scopeSpecOf({ kind, id });
  const cwd = resolve(flag(flags, "cwd") ?? process.cwd());
  const identity = resolveProjectIdentity(cwd);
  if (!identity) {
    if (required) throw new Error("No project identity for this folder");
    return undefined;
  }
  const { dir, manifest } = ensureProjectDir(identity);
  return projectMemoryScope({ ...identity, ...manifest, root: manifest.root ?? identity.root }, cwd);
}

function status(value: string | undefined): MemoryStatus | undefined {
  return value === "current" || value === "tentative" || value === "superseded" || value === "stale" ? value : undefined;
}

function confidence(value: string | undefined): MemoryConfidence | undefined {
  return value === "high" || value === "medium" || value === "low" ? value : undefined;
}

function mode(value: string | undefined): MemorySearchMode {
  return value === "semantic" || value === "hybrid" ? value : "lexical";
}

function contentFrom(flags: Flags, prefix = ""): string | undefined {
  const file = flag(flags, prefix ? `${prefix}File` : "file");
  if (file) return readFileSync(resolve(file), "utf8");
  return flag(flags, prefix ? `${prefix}Text` : "content");
}

export async function memoryMain(argv: string[]): Promise<void> {
  const flags = parse(argv);
  const [command = "help", ...rest] = flags._;
  if (command === "help" || flags.help) {
    process.stdout.write("Usage: rigwell memory <list|search|read|write|edit|delete|trash|restore|audit|repair|export|import|scopes> [options]\n");
    return;
  }
  if (command === "scopes") {
    process.stdout.write(JSON.stringify({ scopes: listMemoryScopes() }) + "\n");
    return;
  }
  const scope = scopeFrom(flags);
  if (!scope) throw new Error("A memory scope is required");
  switch (command) {
    case "list": {
      const page = listNoteEntriesPage(scope.root, { sourceBase: scope.sourceBase, fallbackSourceBase: scope.fallbackSourceBase, maxFiles: 2000 });
      const prefix = (flag(flags, "prefix") ?? "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
      const tag = flag(flags, "tag");
      const limit = Math.max(1, Math.min(500, Number(flag(flags, "limit") ?? 100)));
      const notes = page.entries.filter((n) => (!prefix || n.path === prefix || n.path.startsWith(`${prefix}/`)) && (!tag || n.tags.some((t) => t.toLowerCase() === tag.toLowerCase())));
      process.stdout.write(JSON.stringify({ scope: scope.scope, label: scope.label, notes: notes.slice(0, limit), matched: notes.length, scanned: page.scanned, truncated: page.truncated || notes.length > limit }) + "\n");
      return;
    }
    case "search": {
      const query = rest.join(" ").trim();
      if (!query) throw new Error("memory search needs a query");
      const page = searchNotesPage(scope.root, query, {
        sourceBase: scope.sourceBase, fallbackSourceBase: scope.fallbackSourceBase, tag: flag(flags, "tag"),
        limit: Math.max(1, Math.min(100, Number(flag(flags, "limit") ?? 20))), mode: mode(flag(flags, "mode")), maxFiles: 2000,
      });
      process.stdout.write(JSON.stringify({ scope: scope.scope, query, mode: mode(flag(flags, "mode")), ...page }) + "\n");
      return;
    }
    case "read": {
      const path = rest[0];
      if (!path) throw new Error("memory read needs a path");
      const note = readNote(scope.root, path, { sourceBase: scope.sourceBase, fallbackSourceBase: scope.fallbackSourceBase });
      process.stdout.write(JSON.stringify({ scope: scope.scope, path: note.path, title: note.title, meta: note.meta, content: note.body, sha256: note.sha256, bytes: note.sizeBytes, updated: note.updated, sourcesChanged: note.sourcesChanged, sourcesMissing: note.sourcesMissing }) + "\n");
      return;
    }
    case "write": {
      const path = rest[0];
      const content = contentFrom(flags);
      if (!path || content === undefined) throw new Error("memory write needs <path> and --content or --file");
      const modeValue = flag(flags, "mode");
      const out = await writeNote(scope.root, path, content, {
        mode: modeValue === "replace" || modeValue === "append" ? modeValue : "create",
        title: flag(flags, "title"), summary: flag(flags, "summary"), tags: listFlags(flags, "tag"), sources: listFlags(flags, "source"),
        status: status(flag(flags, "status")), confidence: confidence(flag(flags, "confidence")), supersedes: flag(flags, "supersedes"),
        expectedSha256: flag(flags, "expected-sha"), author: flag(flags, "author") ?? "cli", sourceBase: scope.sourceBase, fallbackSourceBase: scope.fallbackSourceBase,
      });
      process.stdout.write(JSON.stringify({ scope: scope.scope, ...out }) + "\n");
      return;
    }
    case "edit":
    case "repair": {
      const path = rest[0];
      if (!path) throw new Error(`memory ${command} needs a path`);
      const oldText = flag(flags, "old") ?? "";
      const newText = command === "repair" && flags.content === undefined && flags.file === undefined && flags.newText === undefined && flags.new === undefined
        ? ""
        : contentFrom(flags) ?? contentFrom(flags, "new") ?? flag(flags, "new") ?? "";
      const out = await editNote(scope.root, path, oldText, newText, {
        title: flag(flags, "title"), summary: flag(flags, "summary"), tags: listFlags(flags, "tag"), sources: listFlags(flags, "source"),
        status: status(flag(flags, "status")), confidence: confidence(flag(flags, "confidence")),
        expectedSha256: flag(flags, "expected-sha"), renameTo: flag(flags, "rename-to"), author: flag(flags, "author") ?? "cli",
        sourceBase: scope.sourceBase, fallbackSourceBase: scope.fallbackSourceBase,
      });
      process.stdout.write(JSON.stringify({ scope: scope.scope, ...out }) + "\n");
      return;
    }
    case "delete": {
      const path = rest[0];
      if (!path) throw new Error("memory delete needs a path");
      const out = await deleteNote(scope.root, path, { trashRoot: scope.trashRoot, expectedSha256: flag(flags, "expected-sha") });
      process.stdout.write(JSON.stringify({ scope: scope.scope, ...out }) + "\n");
      return;
    }
    case "trash": {
      process.stdout.write(JSON.stringify({ scope: scope.scope, entries: listTrashNotes(scope.trashRoot) }) + "\n");
      return;
    }
    case "restore": {
      const name = rest[0];
      if (!name) throw new Error("memory restore needs a trash entry name");
      process.stdout.write(JSON.stringify({ scope: scope.scope, ...restoreTrashedNote(scope.root, scope.trashRoot, name) }) + "\n");
      return;
    }
    case "audit": {
      process.stdout.write(JSON.stringify({ scope: scope.scope, ...auditNotes(scope.root, { sourceBase: scope.sourceBase, fallbackSourceBase: scope.fallbackSourceBase, maxFiles: 2000 }) }) + "\n");
      return;
    }
    case "export": {
      const file = rest[0] ?? flag(flags, "file");
      if (!file) throw new Error("memory export needs an output file");
      const bundle = exportMemoryBundle({ kind: scope.scope, id: scopeIdOf(scope) }, { cwd: scope.sourceBase });
      writeFileSync(resolve(file), JSON.stringify(bundle, null, 2) + "\n", { flag: "wx", mode: 0o600 });
      process.stdout.write(JSON.stringify({ file: resolve(file), scope: bundle.scope, notes: bundle.notes.length }) + "\n");
      return;
    }
    case "import": {
      const file = rest[0] ?? flag(flags, "file");
      if (!file) throw new Error("memory import needs a bundle file");
      const bundle = parseMemoryBundle(readFileSync(resolve(file), "utf8"));
      const out = await importMemoryBundle({ kind: scope.scope, id: scopeIdOf(scope) }, bundle, { overwrite: flags.overwrite === true, author: "cli-import" });
      process.stdout.write(JSON.stringify(out) + "\n");
      return;
    }
    default:
      throw new Error(`Unknown memory command: ${command}`);
  }
}

function scopeIdOf(scope: MemoryScopeSpec): string {
  // Project id is the last path segment under projects/; workstream/mission roots also end in the id.
  const parts = scope.root.replace(/\\/g, "/").split("/").filter(Boolean);
  const id = parts.at(-1) ?? "";
  resolveScopeRef(scope.scope, id);
  return id;
}
