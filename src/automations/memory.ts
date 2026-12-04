// Per-automation persistent memory stored under <automationDir>/memory/.
// All operations enforce strict path-traversal protection and a 1 MiB per-file cap.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { atomicWrite } from "./store.ts";

export const MAX_MEMORY_FILE_BYTES = 1024 * 1024; // 1 MiB
export const MEMORY_PROMPT_OPEN = "<automation_memory>";
export const MEMORY_PROMPT_CLOSE = "</automation_memory>";

/** Internal daemon state files that live in memory/ but are not user/agent memory notes. */
const INTERNAL_MEMORY_FILES = new Set(["state.json", "runs.json", "deliveries.json"]);

export interface MemoryFileEntry {
  path: string;
  sizeBytes: number;
  updatedAt: number;
}

export interface MemoryFileContent {
  path: string;
  content: string;
  updatedAt: number;
}

export interface MemoryWriteResult {
  path: string;
  sizeBytes: number;
  updatedAt: number;
}

export interface MemoryEditResult extends MemoryWriteResult {
  content: string;
}

function memoryRoot(automationDir: string): string {
  return resolve(automationDir, "memory");
}

/** Validates and resolves a relative path inside `<automationDir>/memory/`. */
export function resolveMemoryPath(automationDir: string, relPath: string): { absPath: string; relPath: string } {
  if (typeof relPath !== "string" || !relPath.trim()) {
    throw new Error("Invalid memory path: path is required");
  }
  if (relPath.includes("\0")) {
    throw new Error("Invalid memory path: null byte is not allowed");
  }
  const normalizedInput = relPath.replace(/\\/g, "/").trim();
  if (
    normalizedInput.startsWith("/") ||
    /^[a-zA-Z]:/.test(normalizedInput) ||
    isAbsolute(relPath)
  ) {
    throw new Error(`Invalid memory path "${relPath}": absolute paths are not allowed`);
  }
  const segments = normalizedInput.split("/").filter((s) => s.length > 0);
  if (segments.length === 0) {
    throw new Error("Invalid memory path: path is required");
  }
  for (const seg of segments) {
    if (seg === "." || seg === "..") {
      throw new Error(`Invalid memory path "${relPath}": path traversal is not allowed`);
    }
  }

  const root = memoryRoot(automationDir);
  const absPath = resolve(root, ...segments);
  const rel = relative(root, absPath);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`Invalid memory path "${relPath}": escapes memory directory`);
  }

  // Reject symlinked components along the existing path prefix.
  if (existsSync(root)) {
    const realRoot = realpathSync(root);
    let cur = root;
    for (const seg of segments) {
      cur = join(cur, seg);
      if (!existsSync(cur)) break;
      const st = lstatSync(cur);
      if (st.isSymbolicLink()) {
        throw new Error(`Invalid memory path "${relPath}": symlinks are not allowed`);
      }
      const realCur = realpathSync(cur);
      const realRel = relative(realRoot, realCur);
      if (realRel.startsWith("..") || isAbsolute(realRel)) {
        throw new Error(`Invalid memory path "${relPath}": escapes memory directory`);
      }
    }
  }

  return { absPath, relPath: segments.join("/") };
}

export function listAutomationMemory(
  automationDir: string,
  opts: { includeInternal?: boolean } = {},
): MemoryFileEntry[] {
  const root = memoryRoot(automationDir);
  if (!existsSync(root)) return [];
  const entries: MemoryFileEntry[] = [];

  const walk = (dir: string, prefix: string) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      let st;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      const rel = prefix ? `${prefix}/${name}` : name;
      if (st.isDirectory()) {
        walk(full, rel);
      } else if (st.isFile()) {
        if (!opts.includeInternal && !prefix && INTERNAL_MEMORY_FILES.has(name)) continue;
        entries.push({
          path: rel.split(sep).join("/"),
          sizeBytes: st.size,
          updatedAt: Math.floor(st.mtimeMs),
        });
      }
    }
  };

  walk(root, "");
  return entries;
}

export function readAutomationMemory(automationDir: string, relPath: string): MemoryFileContent {
  const { absPath, relPath: norm } = resolveMemoryPath(automationDir, relPath);
  if (!existsSync(absPath)) {
    throw new Error(`Memory file not found: ${norm}`);
  }
  const st = lstatSync(absPath);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`Memory file not found: ${norm}`);
  }
  return {
    path: norm,
    content: readFileSync(absPath, "utf8"),
    updatedAt: Math.floor(st.mtimeMs),
  };
}

export function writeAutomationMemory(automationDir: string, relPath: string, content: string): MemoryWriteResult {
  const { absPath, relPath: norm } = resolveMemoryPath(automationDir, relPath);
  const sizeBytes = Buffer.byteLength(content, "utf8");
  if (sizeBytes > MAX_MEMORY_FILE_BYTES) {
    throw new Error(`Memory file "${norm}" exceeds the 1 MiB size limit (${sizeBytes} bytes)`);
  }
  mkdirSync(dirname(absPath), { recursive: true });
  atomicWrite(absPath, content);
  const st = lstatSync(absPath);
  return {
    path: norm,
    sizeBytes: st.size,
    updatedAt: Math.floor(st.mtimeMs),
  };
}

export function editAutomationMemory(
  automationDir: string,
  relPath: string,
  oldText: string,
  newText: string,
): MemoryEditResult {
  const { absPath, relPath: norm } = resolveMemoryPath(automationDir, relPath);
  let next: string;
  if (!oldText) {
    // Append mode (creates the file if it does not yet exist).
    const existing = existsSync(absPath) ? readAutomationMemory(automationDir, norm).content : "";
    next = existing + newText;
  } else {
    const existing = readAutomationMemory(automationDir, norm).content;
    const idx = existing.indexOf(oldText);
    if (idx === -1) {
      throw new Error(`oldText not found in memory file: ${norm}`);
    }
    next = existing.slice(0, idx) + newText + existing.slice(idx + oldText.length);
  }
  const written = writeAutomationMemory(automationDir, norm, next);
  return { ...written, content: next };
}

export function deleteAutomationMemory(automationDir: string, relPath: string): { path: string; deleted: boolean } {
  const { absPath, relPath: norm } = resolveMemoryPath(automationDir, relPath);
  if (!existsSync(absPath)) {
    throw new Error(`Memory file not found: ${norm}`);
  }
  const st = lstatSync(absPath);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`Memory file not found: ${norm}`);
  }
  rmSync(absPath);
  return { path: norm, deleted: true };
}

/**
 * Formats a concise summary of an automation's persistent memory files for injection
 * into unattended run prompts. Returns an empty string when no memory files exist.
 */
export function formatAutomationMemorySummary(
  automationDir: string,
  opts: { maxFiles?: number; maxPreviewChars?: number; maxTotalChars?: number } = {},
): string {
  const files = listAutomationMemory(automationDir);
  if (!files.length) return "";
  const maxFiles = opts.maxFiles ?? 20;
  const maxPreviewChars = opts.maxPreviewChars ?? 240;
  const maxTotalChars = opts.maxTotalChars ?? 4000;

  const lines: string[] = [
    "Persistent memory files from previous runs (located in this automation's memory/ directory):",
    MEMORY_PROMPT_OPEN,
  ];
  let usedChars = lines.join("\n").length;

  const shown = files.slice(0, maxFiles);
  for (const f of shown) {
    let preview = "";
    try {
      const raw = readAutomationMemory(automationDir, f.path).content.replace(/\s+/g, " ").trim();
      preview = raw.length > maxPreviewChars ? `${raw.slice(0, maxPreviewChars)}...` : raw;
    } catch {
      preview = "(unreadable)";
    }
    const entry = preview
      ? `- ${f.path} (${f.sizeBytes} bytes): ${preview}`
      : `- ${f.path} (${f.sizeBytes} bytes)`;
    if (usedChars + entry.length + 1 > maxTotalChars) {
      lines.push(`... (${files.length - (lines.length - 2)} more memory files omitted)`);
      break;
    }
    lines.push(entry);
    usedChars += entry.length + 1;
  }

  if (files.length > maxFiles) {
    lines.push(`... (${files.length - maxFiles} more memory files not shown)`);
  }
  lines.push(MEMORY_PROMPT_CLOSE);
  return lines.join("\n");
}
