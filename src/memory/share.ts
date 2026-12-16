// Portable, redacted memory bundles for team sharing or moving notes between machines.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configuredSecretValues, redactSharedText } from "../sharing/redact.ts";
import { listMemoryFiles } from "./files.ts";
import { readNote, writeNote } from "./store.ts";
import { resolveScopeRef, scopeSpecOf, type MemoryScopeRef } from "./scopes.ts";

export interface MemoryShareNote { path: string; content: string }
export interface MemoryShareBundle {
  schemaVersion: 1;
  kind: "rigwell-memory-bundle";
  exportedAt: string;
  scope: { kind: string; id: string; label: string };
  notes: MemoryShareNote[];
}

const MAX_BUNDLE_BYTES = 10 * 1024 * 1024;
const RESERVED = new Set(["project.json", "events.jsonl", "events.1.jsonl"]);

function validNotePath(path: string): boolean {
  if (!path || path.startsWith("/") || path.startsWith("\\") || path.includes("\\") || path.includes("\0")) return false;
  const parts = path.split("/");
  return parts.every((p) => p && p !== "." && p !== ".." && p.toLowerCase() !== ".locks" && p.toLowerCase() !== ".trash" && !RESERVED.has(p.toLowerCase()));
}

export function exportMemoryBundle(ref: MemoryScopeRef, opts: { secrets?: string[]; cwd?: string } = {}): MemoryShareBundle {
  const scope = resolveScopeRef(ref.kind, ref.id);
  const secrets = opts.secrets ?? configuredSecretValues(opts.cwd ?? process.cwd());
  const files = listMemoryFiles(scope.root, { hiddenRoot: RESERVED, maxFiles: 2000 });
  const seen = new Set<string>();
  const notes: MemoryShareNote[] = [];
  for (const file of files) {
    if (!validNotePath(file.path) || seen.has(file.path)) continue;
    seen.add(file.path);
    const content = redactSharedText(readFileSync(join(scope.root, file.path), "utf8"), secrets);
    notes.push({ path: file.path, content });
  }
  const bundle: MemoryShareBundle = {
    schemaVersion: 1, kind: "rigwell-memory-bundle", exportedAt: new Date().toISOString(),
    scope: { kind: scope.kind, id: scope.id, label: scope.label }, notes,
  };
  const text = JSON.stringify(bundle, null, 2) + "\n";
  if (Buffer.byteLength(text) > MAX_BUNDLE_BYTES) throw new Error("Memory bundle exceeds the 10 MiB limit");
  return bundle;
}

export function parseMemoryBundle(text: string): MemoryShareBundle {
  if (Buffer.byteLength(text) > MAX_BUNDLE_BYTES) throw new Error("Memory bundle exceeds the 10 MiB limit");
  let value: any;
  try { value = JSON.parse(text); } catch { throw new Error("Not a valid Rigwell memory bundle"); }
  if (!value || value.schemaVersion !== 1 || value.kind !== "rigwell-memory-bundle" || !value.scope || typeof value.scope.kind !== "string" || typeof value.scope.id !== "string" || !Array.isArray(value.notes)) throw new Error("Not a valid Rigwell memory bundle");
  if (value.notes.length > 2000) throw new Error("Memory bundle has too many notes");
  const notes = value.notes.map((n: any) => {
    if (!n || typeof n.path !== "string" || typeof n.content !== "string" || !validNotePath(n.path)) throw new Error("Memory bundle contains an invalid note path");
    return { path: n.path, content: n.content };
  });
  return { schemaVersion: 1, kind: "rigwell-memory-bundle", exportedAt: String(value.exportedAt ?? new Date().toISOString()), scope: { kind: value.scope.kind, id: value.scope.id, label: String(value.scope.label ?? value.scope.id) }, notes };
}

export async function importMemoryBundle(ref: MemoryScopeRef, bundle: MemoryShareBundle, opts: { overwrite?: boolean; author?: string } = {}) {
  const scope = scopeSpecOf(ref);
  let written = 0, skipped = 0;
  for (const note of bundle.notes) {
    if (!validNotePath(note.path)) { skipped++; continue; }
    let existing: ReturnType<typeof readNote> | undefined;
    try { existing = readNote(scope.root, note.path, { sourceBase: scope.sourceBase }); } catch { /* new note */ }
    if (existing && !opts.overwrite) { skipped++; continue; }
    await writeNote(scope.root, note.path, note.content, {
      mode: existing ? "replace" : "create",
      expectedSha256: existing?.sha256,
      author: opts.author ?? "memory-import",
      sourceBase: scope.sourceBase,
    });
    written++;
  }
  return { scope: { kind: scope.scope, id: ref.id }, written, skipped };
}

export function writeMemoryBundleFile(file: string, bundle: MemoryShareBundle) {
  writeFileSync(file, JSON.stringify(bundle, null, 2) + "\n", { flag: "wx", mode: 0o600 });
}
