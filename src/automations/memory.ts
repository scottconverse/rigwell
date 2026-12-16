// Per-automation persistent memory stored under <automationDir>/memory/.
// All operations enforce strict path-traversal protection and a 1 MiB per-file cap.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  DEFAULT_MEMORY_FILE_BYTES, deleteMemoryFile, listMemoryFiles, readMemoryFile,
  resolveMemoryPathInRoot, writeMemoryFile,
  type MemoryFileContent, type MemoryFileEntry, type MemoryWriteResult,
} from "../memory/files.ts";

export const MAX_MEMORY_FILE_BYTES = DEFAULT_MEMORY_FILE_BYTES; // 1 MiB
export const MEMORY_PROMPT_OPEN = "<automation_memory>";
export const MEMORY_PROMPT_CLOSE = "</automation_memory>";

/** Internal daemon state files that live in memory/ but are not user/agent memory notes. */
const INTERNAL_MEMORY_FILES = new Set(["state.json", "runs.json", "deliveries.json"]);

export type { MemoryFileContent, MemoryFileEntry, MemoryWriteResult };

export interface MemoryEditResult extends MemoryWriteResult {
  content: string;
}

function memoryRoot(automationDir: string): string {
  return resolve(automationDir, "memory");
}

/** Validates and resolves a relative path inside `<automationDir>/memory/`. */
export function resolveMemoryPath(automationDir: string, relPath: string): { absPath: string; relPath: string } {
  return resolveMemoryPathInRoot(memoryRoot(automationDir), relPath);
}

export function listAutomationMemory(
  automationDir: string,
  opts: { includeInternal?: boolean } = {},
): MemoryFileEntry[] {
  return listMemoryFiles(memoryRoot(automationDir), {
    hiddenRoot: opts.includeInternal ? undefined : INTERNAL_MEMORY_FILES,
  });
}

export function readAutomationMemory(automationDir: string, relPath: string): MemoryFileContent {
  return readMemoryFile(memoryRoot(automationDir), relPath);
}

export function writeAutomationMemory(automationDir: string, relPath: string, content: string): MemoryWriteResult {
  const { relPath: norm } = resolveMemoryPath(automationDir, relPath);
  const sizeBytes = Buffer.byteLength(content, "utf8");
  if (sizeBytes > MAX_MEMORY_FILE_BYTES) {
    throw new Error(`Memory file "${norm}" exceeds the 1 MiB size limit (${sizeBytes} bytes)`);
  }
  return writeMemoryFile(memoryRoot(automationDir), norm, content, { maxBytes: MAX_MEMORY_FILE_BYTES });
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
  return deleteMemoryFile(memoryRoot(automationDir), relPath);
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
