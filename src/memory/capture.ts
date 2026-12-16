// Opt-in automatic capture: a completed writable turn appends a low-confidence
// tentative note with the request, outcome, and touched files. Off unless memory.autoCapture is true.
import { existsSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import type { Message } from "../core/types.ts";
import { writeNote } from "./store.ts";
import type { MemorySession } from "./types.ts";

export interface CaptureTurnInput {
  sessionId: string;
  userText: string;
  assistantText: string;
  messages: Message[];
  cwd: string;
}

function toolSources(messages: Message[], cwd: string): string[] {
  const out = new Set<string>();
  for (const message of messages) {
    if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
    for (const block of message.content as any[]) {
      if (block?.type !== "tool_use" || !block.input || typeof block.input !== "object") continue;
      if (!["Edit", "Create"].includes(String(block.name))) continue;
      const raw = (block.input as Record<string, unknown>).path;
      if (typeof raw !== "string" || !raw.trim()) continue;
      const abs = isAbsolute(raw) ? raw : join(cwd, raw);
      const rel = relative(cwd, abs).replace(/\\/g, "/");
      if (!rel || rel.startsWith("..") || isAbsolute(rel)) continue;
      out.add(rel);
      if (out.size >= 12) return [...out];
    }
  }
  return [...out];
}

function titleOf(text: string): string {
  const line = text.trim().split(/\r?\n/).find((x) => x.trim()) ?? "";
  const clean = line.replace(/\s+/g, " ").trim();
  return clean.length > 80 ? `${clean.slice(0, 77)}...` : clean || "Session capture";
}

export async function captureTurnMemory(memory: MemorySession | undefined, input: CaptureTurnInput): Promise<{ path?: string; skipped?: string }> {
  if (!memory || !memory.enabled) return { skipped: "memory disabled" };
  if (memory.settings.autoCapture !== true) return { skipped: "autoCapture off" };
  const scope = memory.scopes.find((s) => s.scope === "project") ?? memory.scopes[0];
  if (!scope || !scope.write) return { skipped: "no writable scope" };
  const user = input.userText.trim();
  const answer = input.assistantText.trim();
  if (!user && !answer) return { skipped: "empty turn" };
  const safeSession = input.sessionId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48) || "session";
  const date = new Date().toISOString().slice(0, 10);
  const path = `captures/${date}-${safeSession}.md`;
  const exists = existsSync(join(scope.root, path));
  const body = [
    `# Capture: ${titleOf(user || answer)}`,
    "",
    "## Request",
    "",
    user.slice(0, 2000) || "(none)",
    "",
    "## Outcome",
    "",
    answer.slice(0, 4000) || "(no final text)",
    "",
  ].join("\n");
  const sources = toolSources(input.messages, input.cwd);
  try {
    const out = await writeNote(scope.root, path, body, {
      mode: exists ? "append" : "create",
      title: titleOf(user || answer),
      summary: answer.replace(/\s+/g, " ").slice(0, 200) || titleOf(user),
      tags: ["capture", "tentative"],
      sources,
      status: "tentative",
      confidence: "low",
      author: input.sessionId,
      sourceBase: scope.sourceBase,
      fallbackSourceBase: scope.fallbackSourceBase,
    });
    return { path: out.path };
  } catch (e) {
    return { skipped: (e as Error).message };
  }
}
