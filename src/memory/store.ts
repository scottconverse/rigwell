// Markdown notes with frontmatter, atomic writes, locks, hash checks, trash, and
// lexical search. The files are the source of truth; the index is derived.
import {
  closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync, statSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { scanLine } from "../permissions/secretscan.ts";
import { sha256, tokenize } from "../storage/search-text.ts";
import { HashingEmbedder } from "../storage/embedder.ts";
import {
  deleteMemoryFile, listMemoryFiles, listTrash, readMemoryFile, restoreMemoryFile, trashMemoryFile, writeMemoryFile,
  type MemoryFileEntry, type MemoryTrashEntry,
} from "./files.ts";
import {
  EMPTY_META, isoTimestamp, parseNoteText, serializeNote, summaryFromBody, titleFromBody,
  type MemoryConfidence, type MemoryMeta, type MemoryStatus,
} from "./frontmatter.ts";

const HIDDEN_INDEX_NAMES = new Set(["project.json", "events.jsonl", "events.1.jsonl"]);
const RESERVED_NOTE_NAMES = new Set(["project.json", "events.jsonl", "events.1.jsonl"]);
const SOFT_NOTE_BYTES = 32 * 1024;

export interface MemoryNoteEntry {
  path: string;
  title: string;
  summary: string;
  tags: string[];
  status: MemoryStatus;
  confidence: MemoryConfidence;
  updated: string;
  created?: string;
  author?: string;
  sizeBytes: number;
  sourcesChanged: boolean;
}

export interface MemoryNote extends MemoryNoteEntry {
  content: string;
  body: string;
  meta: MemoryMeta;
  sha256: string;
  sourcesMissing: string[];
}

export interface MemoryWriteOptions {
  mode?: "create" | "replace" | "append";
  title?: string;
  tags?: string[];
  sources?: string[];
  summary?: string;
  status?: MemoryStatus;
  confidence?: MemoryConfidence;
  supersedes?: string;
  expectedSha256?: string;
  author?: string;
  model?: string;
  branch?: string;
  maxBytes?: number;
  sourceBase?: string;
  fallbackSourceBase?: string;
  now?: Date;
}

export interface MemoryWriteOutcome {
  path: string;
  bytes: number;
  sha256: string;
  created: boolean;
  title: string;
  warnings: string[];
}

export interface MemorySearchHit {
  path: string;
  title: string;
  snippet: string;
  score: number;
  updated: string;
  status: MemoryStatus;
}

export interface MemoryNotePage {
  entries: MemoryNoteEntry[];
  scanned: number;
  truncated: boolean;
}

export interface MemorySearchPage {
  hits: MemorySearchHit[];
  matched: number;
  scanned: number;
  truncated: boolean;
}

export type MemorySearchMode = "lexical" | "semantic" | "hybrid";

export interface MemoryAuditIssue {
  kind: "source_changed" | "source_missing" | "no_sources" | "stale_status" | "duplicate_title" | "large_note" | "empty_note";
  severity: "warning" | "error";
  message: string;
}

export interface MemoryAuditEntry {
  path: string;
  title: string;
  sha256: string;
  status: MemoryStatus;
  confidence: MemoryConfidence;
  issues: MemoryAuditIssue[];
  suggestedAction: string;
}

export interface MemoryAuditReport {
  entries: MemoryAuditEntry[];
  scanned: number;
  truncated: boolean;
}

export { type MemoryTrashEntry };

function hidden(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === ".locks" || lower === ".trash";
}

function reservedNoteName(name: string): boolean {
  return RESERVED_NOTE_NAMES.has(name.toLowerCase());
}

/** Internal manifest and event files are not notes, at any depth. */
function assertNotePath(relPath: string): void {
  if (typeof relPath !== "string") throw new Error("Invalid memory path: path is required");
  for (const seg of relPath.replace(/\\/g, "/").split("/")) {
    if (!seg) continue;
    const lower = seg.toLowerCase();
    if (lower === ".locks" || lower === ".trash") {
      throw new Error(`Invalid memory path "${relPath}": that folder is managed by Rigwell`);
    }
    if (RESERVED_NOTE_NAMES.has(lower)) {
      throw new Error(`Invalid memory path "${relPath}": that name is reserved by Rigwell`);
    }
  }
}

function metaOf(parsed: Partial<MemoryMeta>, fallback: MemoryMeta): MemoryMeta {
  return {
    ...fallback,
    ...parsed,
    tags: parsed.tags ?? fallback.tags,
    sources: parsed.sources ?? fallback.sources,
    status: parsed.status ?? fallback.status,
    confidence: parsed.confidence ?? fallback.confidence,
  };
}

function sourceState(
  meta: MemoryMeta,
  updated: string,
  sourceBase?: string,
  fallbackSourceBase?: string,
): { changed: boolean; missing: string[] } {
  const changedAfter = Date.parse(updated);
  const missing: string[] = [];
  for (const source of meta.sources) {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source)) continue;
    const candidates = isAbsolute(source)
      ? [source]
      : [sourceBase, fallbackSourceBase].filter((x): x is string => !!x).map((base) => join(base, source));
    let found = false;
    for (const candidate of candidates) {
      try {
        const st = statSync(candidate);
        found = true;
        if (Number.isFinite(changedAfter) && st.mtimeMs > changedAfter + 1000) return { changed: true, missing };
      } catch {
        /* try the next base */
      }
    }
    if (!found && candidates.length) missing.push(source);
  }
  return { changed: false, missing };
}

function noteFromContent(
  root: string,
  file: MemoryFileEntry,
  opts: { sourceBase?: string; fallbackSourceBase?: string } = {},
): MemoryNote {
  const content = readFileSync(join(root, file.path), "utf8");
  const parsed = parseNoteText(content);
  const meta = metaOf(parsed.meta, EMPTY_META());
  const updated = isoTimestamp(meta.updated ?? new Date(file.updatedAt).toISOString());
  const state = sourceState(meta, updated, opts.sourceBase, opts.fallbackSourceBase);
  return {
    path: file.path,
    title: meta.title?.trim() || titleFromBody(parsed.body, file.path),
    summary: meta.summary ?? summaryFromBody(parsed.body, 200),
    tags: meta.tags,
    status: meta.status,
    confidence: meta.confidence,
    updated,
    created: meta.created,
    author: meta.author,
    sizeBytes: file.sizeBytes,
    sourcesChanged: state.changed,
    sourcesMissing: state.missing,
    content,
    body: parsed.body,
    meta,
    sha256: sha256(content),
  };
}

/** Notes in a root, newest first, plus whether the file scan hit its cap. */
function notePage(
  root: string,
  opts: { sourceBase?: string; fallbackSourceBase?: string; maxFiles?: number } = {},
): { notes: MemoryNote[]; scanned: number; truncated: boolean } {
  const maxFiles = opts.maxFiles ?? 500;
  const files = listMemoryFiles(root, { hiddenRoot: HIDDEN_INDEX_NAMES, maxFiles });
  const notes: MemoryNote[] = [];
  for (const file of files) {
    const segments = file.path.split("/");
    if (hidden(segments[0] ?? "") || segments.some(reservedNoteName)) continue;
    try {
      notes.push(noteFromContent(root, file, opts));
    } catch {
      /* unreadable note: skip it rather than break the index */
    }
  }
  return {
    notes: notes.sort((a, b) => b.updated.localeCompare(a.updated) || a.path.localeCompare(b.path)),
    scanned: notes.length,
    truncated: files.length >= maxFiles,
  };
}

/** Notes in a root, newest first. Internal metadata files and managed folders are skipped. */
export function listNotes(
  root: string,
  opts: { sourceBase?: string; fallbackSourceBase?: string; maxFiles?: number } = {},
): MemoryNote[] {
  return notePage(root, opts).notes;
}

export function listNotesPage(
  root: string,
  opts: { sourceBase?: string; fallbackSourceBase?: string; maxFiles?: number } = {},
): { notes: MemoryNote[]; scanned: number; truncated: boolean } {
  return notePage(root, opts);
}

export function listNoteEntriesPage(
  root: string,
  opts: { sourceBase?: string; fallbackSourceBase?: string; maxFiles?: number } = {},
): MemoryNotePage {
  const page = notePage(root, opts);
  return {
    entries: page.notes.map(({ content: _content, body: _body, meta: _meta, sha256: _sha, sourcesMissing: _missing, ...entry }) => entry),
    scanned: page.scanned,
    truncated: page.truncated,
  };
}

export function listNoteEntries(root: string, opts: { sourceBase?: string; fallbackSourceBase?: string; maxFiles?: number } = {}): MemoryNoteEntry[] {
  return listNoteEntriesPage(root, opts).entries;
}

export function readNote(
  root: string,
  relPath: string,
  opts: { sourceBase?: string; fallbackSourceBase?: string } = {},
): MemoryNote {
  assertNotePath(relPath);
  const file = readMemoryFile(root, relPath);
  const st = lstatSync(join(root, file.path));
  return noteFromContent(root, { path: file.path, sizeBytes: st.size, updatedAt: file.updatedAt }, opts);
}

function warningsFor(meta: MemoryMeta, body: string, bytes: number, duplicate: string | undefined): string[] {
  const warnings: string[] = [];
  if (bytes > SOFT_NOTE_BYTES) warnings.push(`This note is ${Math.round(bytes / 1024)} KiB. Memory should hold distilled knowledge; consider shortening it.`);
  if (!meta.sources.length) warnings.push("No sources were recorded. Add the file paths or URLs that support this note.");
  if (duplicate) warnings.push(`A note with this title already exists at ${duplicate}. Prefer MemoryEdit over a duplicate.`);
  return warnings;
}

function metaText(meta: MemoryMeta): string {
  return [
    meta.title, meta.summary, meta.author, meta.model, meta.branch, meta.supersedes,
    ...meta.tags, ...meta.sources,
  ].filter((x): x is string => typeof x === "string" && x.length > 0).join("\n");
}

function secretProblem(text: string): string | null {
  const findings: { rule: string; line: number; preview: string }[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    for (const found of scanLine(lines[i])) {
      findings.push({
        rule: found.rule.id,
        line: i + 1,
        preview: `${found.match.slice(0, Math.min(4, found.match.length))}...`,
      });
    }
  }
  if (!findings.length) return null;
  const first = findings.slice(0, 4).map((f) => `${f.rule} at line ${f.line} (${f.preview})`).join(", ");
  return `Memory write refused: possible secret detected (${first}). Remove the secret and try again.`;
}

/**
 * Async lock wait: a daemon must not block its event loop while another writer
 * holds a lock. The 40 ms backoff keeps the wait cheap without freezing sessions.
 */
async function withLockAsync<T>(root: string, relPath: string, fn: () => T | Promise<T>): Promise<T> {
  const lockDir = join(root, ".locks");
  mkdirSync(lockDir, { recursive: true, mode: 0o700 });
  const lock = join(lockDir, `${sha256(relPath).slice(0, 24)}.lock`);
  const started = Date.now();
  for (;;) {
    let fd: number;
    try {
      fd = openSync(lock, "wx", 0o600);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      try {
        if (Date.now() - statSync(lock).mtimeMs > 30_000) { rmSync(lock, { force: true }); continue; }
      } catch { /* lock vanished */ }
      if (Date.now() - started > 5_000) throw new Error(`Memory note "${relPath}" is locked by another writer`);
      await new Promise((resolve) => setTimeout(resolve, 40));
      continue;
    }
    try {
      return await fn();
    } finally {
      closeSync(fd);
      try { rmSync(lock, { force: true }); } catch { /* best effort */ }
    }
  }
}

interface WriteOutcomeInternal extends MemoryWriteOutcome {
  supersedes?: string;
}

function writeNoteUnlocked(
  root: string,
  relPath: string,
  body: string,
  opts: MemoryWriteOptions,
): WriteOutcomeInternal {
  assertNotePath(relPath);
  const now = opts.now ?? new Date();
  let existing: MemoryNote | undefined;
  try { existing = readNote(root, relPath, opts); } catch { /* new note */ }
  const parsed = parseNoteText(body);
  const meta = metaOf(parsed.meta, existing?.meta ?? EMPTY_META());
  const mode = opts.mode ?? "create";
  if (existing && mode === "create") throw new Error(`Memory note already exists: ${relPath}. Use MemoryEdit or mode: "replace".`);
  if (existing && mode === "replace" && !opts.expectedSha256) {
    throw new Error(`Memory note already exists: ${relPath}. Read it and pass expectedSha256 to replace it.`);
  }
  if (existing && opts.expectedSha256 && opts.expectedSha256 !== existing.sha256) {
    throw new Error(`Memory note changed since it was read: ${relPath}. Read it again.`);
  }
  const finalBody = mode === "append" && existing ? `${existing.body.replace(/\s+$/, "")}\n\n${parsed.body.trim()}\n` : parsed.body;
  meta.title = opts.title ?? meta.title ?? titleFromBody(finalBody, relPath);
  meta.tags = opts.tags ?? meta.tags;
  meta.sources = opts.sources ?? meta.sources;
  meta.status = opts.status ?? meta.status ?? "current";
  meta.confidence = opts.confidence ?? meta.confidence ?? "medium";
  meta.summary = opts.summary ?? summaryFromBody(finalBody, 200);
  meta.created = existing?.meta.created ?? isoTimestamp(meta.created);
  meta.updated = now.toISOString();
  meta.author = opts.author ?? meta.author;
  meta.model = opts.model ?? meta.model;
  meta.branch = opts.branch ?? meta.branch;
  meta.supersedes = opts.supersedes ?? meta.supersedes;
  if (meta.created && Date.parse(meta.created) > Date.parse(meta.updated)) meta.created = meta.updated;

  const text = serializeNote(meta, finalBody);
  const problem = secretProblem(`${metaText(meta)}\n${finalBody}`);
  if (problem) throw new Error(problem);
  const bytes = Buffer.byteLength(text, "utf8");
  const duplicate = !existing
    ? listNotes(root, opts).find((n) => n.path !== relPath && n.title.toLowerCase() === (meta.title ?? "").toLowerCase())?.path
    : undefined;
  const written = writeMemoryFile(root, relPath, text, { maxBytes: opts.maxBytes });
  const created = !existing;

  return {
    path: written.path,
    bytes: written.sizeBytes,
    sha256: sha256(text),
    created,
    title: meta.title,
    warnings: warningsFor(meta, finalBody, bytes, duplicate),
    supersedes: meta.supersedes,
  };
}

/** Marks an older note superseded without copying the new note's provenance onto it. */
async function markSuperseded(root: string, relPath: string, opts: MemoryWriteOptions): Promise<void> {
  const target = relPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!target) return;
  assertNotePath(target);
  if (!existsSync(join(root, target))) return;
  await withLockAsync(root, target, () => {
    const old = readNote(root, target, opts);
    if (old.status === "superseded") return;
    writeNoteUnlocked(root, target, old.body, {
      mode: "replace",
      expectedSha256: old.sha256,
      status: "superseded",
      title: old.title,
      summary: old.meta.summary,
      tags: old.meta.tags,
      sources: old.meta.sources,
      confidence: old.meta.confidence,
      author: old.meta.author,
      model: old.meta.model,
      branch: old.meta.branch,
      maxBytes: opts.maxBytes,
      sourceBase: opts.sourceBase,
      fallbackSourceBase: opts.fallbackSourceBase,
      now: opts.now,
    });
  });
}

function withoutSupersedes(out: WriteOutcomeInternal): MemoryWriteOutcome {
  const { supersedes: _supersedes, ...rest } = out;
  return rest;
}

export async function writeNote(root: string, relPath: string, body: string, opts: MemoryWriteOptions): Promise<MemoryWriteOutcome> {
  return withLockAsync(root, relPath, async () => {
    const out = writeNoteUnlocked(root, relPath, body, opts);
    if (out.supersedes && out.supersedes.replace(/\\/g, "/") !== out.path) {
      try { await markSuperseded(root, out.supersedes, opts); } catch { /* the new note is already written */ }
    }
    return withoutSupersedes(out);
  });
}

export async function editNote(
  root: string,
  relPath: string,
  oldText: string,
  newText: string,
  opts: MemoryWriteOptions & { renameTo?: string },
): Promise<MemoryWriteOutcome & { replacements: number }> {
  return withLockAsync(root, relPath, async () => {
    const existing = readNote(root, relPath, opts);
    if (opts.expectedSha256 && opts.expectedSha256 !== existing.sha256) {
      throw new Error(`Memory note changed since it was read: ${relPath}. Read it again.`);
    }
    let body: string;
    let replacements = 0;
    if (!oldText && !newText) {
      body = existing.body;
    } else if (!oldText) {
      body = `${existing.body.replace(/\s+$/, "")}\n\n${newText.trim()}\n`;
      replacements = 1;
    } else {
      const at = existing.body.indexOf(oldText);
      if (at < 0) throw new Error(`oldText not found in memory note: ${relPath}`);
      const again = existing.body.indexOf(oldText, at + oldText.length);
      if (again >= 0) throw new Error(`oldText occurs more than once in ${relPath}; include more surrounding text.`);
      body = existing.body.slice(0, at) + newText + existing.body.slice(at + oldText.length);
      replacements = 1;
    }
    const target = opts.renameTo?.replace(/\\/g, "/").trim() || relPath;
    assertNotePath(target);
    if (target !== relPath && existsSync(join(root, target))) throw new Error(`Cannot rename to ${target}: a note already exists there`);
    const out = writeNoteUnlocked(root, target, body, {
      ...opts, mode: existing ? "replace" : "create", expectedSha256: existing.sha256,
      title: opts.title ?? existing.title, tags: opts.tags ?? existing.meta.tags, sources: opts.sources ?? existing.meta.sources,
      summary: opts.summary ?? existing.meta.summary, status: opts.status ?? existing.meta.status,
      confidence: opts.confidence ?? existing.meta.confidence, author: opts.author ?? existing.meta.author,
      model: opts.model ?? existing.meta.model, branch: opts.branch ?? existing.meta.branch,
      supersedes: opts.supersedes ?? existing.meta.supersedes,
    });
    if (out.supersedes && out.supersedes.replace(/\\/g, "/") !== out.path) {
      try { await markSuperseded(root, out.supersedes, opts); } catch { /* the new note is already written */ }
    }
    if (target !== relPath) {
      try { rmSync(join(root, relPath), { force: true }); } catch { /* the new note is already written */ }
    }
    return { ...withoutSupersedes(out), replacements };
  });
}

export async function deleteNote(
  root: string,
  relPath: string,
  opts: { trashRoot: string; expectedSha256?: string; readFiles?: Map<string, { mtimeMs: number; size: number }> },
): Promise<{ path: string; trashedTo: string }> {
  return withLockAsync(root, relPath, () => {
    const existing = readNote(root, relPath);
    if (opts.expectedSha256 && opts.expectedSha256 !== existing.sha256) {
      throw new Error(`Memory note changed since it was read: ${relPath}. Read it again.`);
    }
    return trashMemoryFile(root, relPath, opts.trashRoot);
  });
}

function snippet(body: string, words: string[]): string {
  const lower = body.toLowerCase();
  const at = Math.max(0, Math.min(...words.map((w) => {
    const i = lower.indexOf(w);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  })));
  if (!Number.isFinite(at) || at === Number.MAX_SAFE_INTEGER) return body.replace(/\s+/g, " ").slice(0, 160);
  const start = Math.max(0, at - 60);
  return body.slice(start, start + 160).replace(/\s+/g, " ").trim();
}

function lexicalMatch(note: MemoryNote, words: string[]): { ok: boolean; score: number } {
  const title = note.title.toLowerCase();
  const tags = note.tags.join(" ").toLowerCase();
  const summary = note.summary.toLowerCase();
  const body = note.body.toLowerCase();
  let score = 0;
  for (const word of words) {
    let found = 0;
    if (title.split(/[^\p{L}\p{N}_]+/u).some((t) => t.startsWith(word))) found += 8;
    if (tokenize(tags).some((t) => t.startsWith(word))) found += 5;
    if (tokenize(summary).some((t) => t.startsWith(word))) found += 3;
    if (tokenize(body).some((t) => t.startsWith(word))) found += 1;
    if (!found) return { ok: false, score: 0 };
    score += found;
  }
  return { ok: true, score };
}

/** Ranks notes for the index: matching notes first by score, then the rest by recency. */
export function rankNotes(notes: MemoryNote[], query?: string): MemoryNote[] {
  const words = [...new Set(tokenize(query ?? ""))];
  if (!words.length) return notes;
  return [...notes].sort((a, b) => {
    const as = lexicalMatch(a, words), bs = lexicalMatch(b, words);
    const aRank = as.ok ? 1 : 0, bRank = bs.ok ? 1 : 0;
    return bRank - aRank || bs.score - as.score || b.updated.localeCompare(a.updated) || a.path.localeCompare(b.path);
  });
}

const noteEmbedder = new HashingEmbedder();

function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i]! * b[i]!;
  return dot;
}

function noteVector(note: MemoryNote): Float32Array {
  return noteEmbedder.vectorOf(`${note.title}\n${note.tags.join(" ")}\n${note.summary}\n${note.body}`);
}

/** Search over title, tags, summary, and body. Lexical requires every word; semantic uses local vectors. */
export function searchNotesPage(
  root: string,
  query: string,
  opts: {
    sourceBase?: string; fallbackSourceBase?: string; limit?: number; tag?: string; maxFiles?: number;
    mode?: MemorySearchMode;
  } = {},
): MemorySearchPage {
  const words = [...new Set(tokenize(query))];
  if (!words.length) return { hits: [], matched: 0, scanned: 0, truncated: false };
  const mode = opts.mode ?? "lexical";
  const page = notePage(root, { ...opts, maxFiles: opts.maxFiles ?? 500 });
  const queryVector = mode === "lexical" ? undefined : noteEmbedder.vectorOf(query);
  const hits: MemorySearchHit[] = [];
  for (const note of page.notes) {
    if (opts.tag && !note.tags.some((t) => t.toLowerCase() === opts.tag!.toLowerCase())) continue;
    const lex = lexicalMatch(note, words);
    let score: number;
    if (mode === "lexical") {
      if (!lex.ok) continue;
      score = lex.score;
    } else {
      const semantic = cosine(queryVector!, noteVector(note));
      if (mode === "semantic") {
        if (semantic <= 0.04) continue;
        score = semantic;
      } else {
        if (!lex.ok && semantic <= 0.15) continue;
        score = (lex.ok ? lex.score : 0) + semantic * 10;
      }
    }
    hits.push({ path: note.path, title: note.title, snippet: snippet(note.body, words), score, updated: note.updated, status: note.status });
  }
  const sorted = hits.sort((a, b) => b.score - a.score || b.updated.localeCompare(a.updated));
  return {
    hits: sorted.slice(0, opts.limit ?? 10),
    matched: sorted.length,
    scanned: page.scanned,
    truncated: page.truncated,
  };
}

export function searchNotes(
  root: string,
  query: string,
  opts: {
    sourceBase?: string; fallbackSourceBase?: string; limit?: number; tag?: string; maxFiles?: number;
    mode?: MemorySearchMode;
  } = {},
): MemorySearchHit[] {
  return searchNotesPage(root, query, opts).hits;
}

/** Finds stale, unsupported, duplicated, or malformed notes and returns the hash needed for repair. */
export function auditNotes(
  root: string,
  opts: { sourceBase?: string; fallbackSourceBase?: string; maxFiles?: number } = {},
): MemoryAuditReport {
  const page = notePage(root, { ...opts, maxFiles: opts.maxFiles ?? 500 });
  const titleCounts = new Map<string, number>();
  for (const note of page.notes) {
    const key = note.title.trim().toLowerCase();
    titleCounts.set(key, (titleCounts.get(key) ?? 0) + 1);
  }
  const entries: MemoryAuditEntry[] = [];
  for (const note of page.notes) {
    const issues: MemoryAuditIssue[] = [];
    if (note.sourcesChanged) issues.push({ kind: "source_changed", severity: "warning", message: "A recorded source changed after this note was updated." });
    if (note.sourcesMissing.length) issues.push({ kind: "source_missing", severity: "warning", message: `Source not found: ${note.sourcesMissing.slice(0, 3).join(", ")}.` });
    if (!note.meta.sources.length) issues.push({ kind: "no_sources", severity: "warning", message: "No sources are recorded." });
    if (note.status === "stale") issues.push({ kind: "stale_status", severity: "warning", message: "The note is marked stale." });
    if ((titleCounts.get(note.title.trim().toLowerCase()) ?? 0) > 1) issues.push({ kind: "duplicate_title", severity: "warning", message: "Another note has the same title." });
    if (note.sizeBytes > SOFT_NOTE_BYTES) issues.push({ kind: "large_note", severity: "warning", message: "The note is larger than the recommended size." });
    if (!note.body.trim()) issues.push({ kind: "empty_note", severity: "error", message: "The note body is empty." });
    if (!issues.length) continue;
    entries.push({
      path: note.path, title: note.title, sha256: note.sha256, status: note.status, confidence: note.confidence, issues,
      suggestedAction: "Read the note, verify the sources, then repair it with MemoryEdit using expectedSha256 from this report.",
    });
  }
  return { entries, scanned: page.scanned, truncated: page.truncated };
}

export function listTrashNotes(trashRoot: string): MemoryTrashEntry[] {
  return listTrash(trashRoot);
}

export function restoreTrashedNote(root: string, trashRoot: string, name: string): { path: string; restored: true } {
  const entry = listTrash(trashRoot).find((item) => item.name === name);
  if (!entry) throw new Error(`Trash entry not found: ${name}`);
  assertNotePath(entry.originalPath);
  return restoreMemoryFile(root, trashRoot, name);
}

export function deleteMemoryFilePermanently(root: string, relPath: string): void {
  deleteMemoryFile(root, relPath);
}
