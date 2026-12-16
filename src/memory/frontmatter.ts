// Small frontmatter subset for memory notes. No YAML dependency: scalars and
// JSON arrays are enough for the fields Rigwell writes and reads.
export type MemoryStatus = "current" | "tentative" | "superseded" | "stale";
export type MemoryConfidence = "high" | "medium" | "low";

export interface MemoryMeta {
  title?: string;
  tags: string[];
  status: MemoryStatus;
  confidence: MemoryConfidence;
  sources: string[];
  summary?: string;
  created?: string;
  updated?: string;
  author?: string;
  model?: string;
  branch?: string;
  supersedes?: string;
}

export const EMPTY_META = (): MemoryMeta => ({ tags: [], status: "current", confidence: "medium", sources: [] });

function scalar(raw: string): unknown {
  const v = raw.trim();
  if (!v) return "";
  if (v === "true") return true;
  if (v === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    try { return v.startsWith('"') ? JSON.parse(v) : v.slice(1, -1); } catch { return v.slice(1, -1); }
  }
  return v;
}

/**
 * Parses the old quoted-scalar list form and the JSON array form. The old
 * serializer joined quoted values with commas, so this splitter must respect
 * quotes before splitting. JSON arrays are preferred for new writes.
 */
function listValue(raw: string): string[] {
  const v = raw.trim();
  if (!v) return [];
  if (v.startsWith("[") && v.endsWith("]")) {
    try {
      const parsed = JSON.parse(v);
      if (Array.isArray(parsed)) return parsed.map(String).map((s) => s.trim()).filter(Boolean);
    } catch {
      /* older notes used a comma list with square brackets */
    }
  }
  const body = v.startsWith("[") && v.endsWith("]") ? v.slice(1, -1) : v;
  const parts: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (const ch of body) {
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (quote === '"' && ch === "\\") {
      current += ch;
      escaped = true;
      continue;
    }
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ",") {
      parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts.map(listItem).filter(Boolean);
}

function listItem(raw: string): string {
  const v = raw.trim();
  if (!v) return "";
  if (v.startsWith('"') && v.endsWith('"')) {
    try {
      const parsed = JSON.parse(v);
      if (typeof parsed === "string") return parsed.trim();
    } catch {
      /* fall through to the unquoted form */
    }
    return v.slice(1, -1).trim();
  }
  if (v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).trim();
  return v;
}

/** Parses `---` frontmatter at the start of the text, returning the body unchanged when absent. */
export function parseNoteText(text: string): { meta: Partial<MemoryMeta>; body: string; hasFrontmatter: boolean } {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return { meta: {}, body: normalized, hasFrontmatter: false };
  const end = normalized.indexOf("\n---", 4);
  if (end < 0) return { meta: {}, body: normalized, hasFrontmatter: false };
  const after = normalized.indexOf("\n", end + 4);
  if (after < 0) return { meta: {}, body: "", hasFrontmatter: true };
  const head = normalized.slice(4, end).split("\n");
  const meta: Partial<MemoryMeta> = {};
  for (const line of head) {
    const m = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (!m) continue;
    const value = scalar(m[2]);
    switch (m[1]) {
      case "title": if (typeof value === "string") meta.title = value; break;
      case "tags": meta.tags = listValue(m[2]); break;
      case "sources": meta.sources = listValue(m[2]); break;
      case "status": if (value === "current" || value === "tentative" || value === "superseded" || value === "stale") meta.status = value; break;
      case "confidence": if (value === "high" || value === "medium" || value === "low") meta.confidence = value; break;
      case "summary": if (typeof value === "string") meta.summary = value; break;
      case "created": if (typeof value === "string") meta.created = value; break;
      case "updated": if (typeof value === "string") meta.updated = value; break;
      case "author": if (typeof value === "string") meta.author = value; break;
      case "model": if (typeof value === "string") meta.model = value; break;
      case "branch": if (typeof value === "string") meta.branch = value; break;
      case "supersedes": if (typeof value === "string") meta.supersedes = value; break;
    }
  }
  return { meta, body: normalized.slice(after + 1), hasFrontmatter: true };
}

function serialized(value: string): string {
  const v = value.replace(/\r?\n/g, " ").trim();
  return /^[A-Za-z0-9_./@+-][^:#]*$/.test(v) ? v : JSON.stringify(v);
}

/** Serializes metadata and a body. Undefined fields are omitted; timestamps are written as ISO strings. */
export function serializeNote(meta: MemoryMeta, body: string): string {
  const lines = ["---"];
  if (meta.title) lines.push(`title: ${serialized(meta.title)}`);
  if (meta.tags.length) lines.push(`tags: ${JSON.stringify(meta.tags)}`);
  lines.push(`status: ${meta.status}`);
  lines.push(`confidence: ${meta.confidence}`);
  if (meta.sources.length) lines.push(`sources: ${JSON.stringify(meta.sources)}`);
  if (meta.summary) lines.push(`summary: ${serialized(meta.summary)}`);
  if (meta.created) lines.push(`created: ${meta.created}`);
  if (meta.updated) lines.push(`updated: ${meta.updated}`);
  if (meta.author) lines.push(`author: ${serialized(meta.author)}`);
  if (meta.model) lines.push(`model: ${serialized(meta.model)}`);
  if (meta.branch) lines.push(`branch: ${serialized(meta.branch)}`);
  if (meta.supersedes) lines.push(`supersedes: ${serialized(meta.supersedes)}`);
  lines.push("---", "");
  return `${lines.join("\n")}${body.replace(/\r\n/g, "\n").replace(/^\n+/, "").replace(/\s+$/, "")}\n`;
}

/** A title from frontmatter or the first Markdown heading, capped for the index. */
export function titleFromBody(body: string, fallback = "Memory note"): string {
  const heading = /^#\s+(.+)$/m.exec(body);
  if (heading) return heading[1].trim().slice(0, 200);
  const first = body.split("\n").map((s) => s.trim()).find((s) => s && !s.startsWith("#") && !s.startsWith("```"));
  return (first ?? fallback).slice(0, 200);
}

/** One-line summary for the index: the first paragraph of prose, not a heading or code fence. */
export function summaryFromBody(body: string, max = 200): string {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let inFence = false;
  for (const line of lines) {
    const t = line.trim();
    if (t.startsWith("```")) { inFence = !inFence; continue; }
    if (inFence || !t || t.startsWith("#")) {
      if (out.length) break;
      continue;
    }
    out.push(t);
    if (out.join(" ").length > max) break;
  }
  const text = out.join(" ").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, Math.max(0, max - 3))}...` : text;
}

/** ISO timestamp for note metadata; accepts a valid existing string and otherwise returns now. */
export function isoTimestamp(value?: string): string {
  if (value && Number.isFinite(Date.parse(value))) return new Date(value).toISOString();
  return new Date().toISOString();
}
