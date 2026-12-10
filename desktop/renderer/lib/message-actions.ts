// Pure helpers for Edit, Rewind and Fork on the user's own messages.

export interface RewindResult { removedCount: number; restoredFiles: string[] }

/** A user item id is `${messageId}:${blockIndex}`; the service wants the message id. */
export const messageIdOfItem = (itemId: string): string => itemId.replace(/:\d+$/, "");

/**
 * The items left after a rewind: the target message and everything after it are gone.
 * The service keeps the prompt itself (the rewind record ends the conversation at it); the view drops it too,
 * as the TUI does, so its text can go back into the message box without being shown twice.
 */
export function cutAtPrompt<T extends { kind: string; id: string }>(items: T[], messageId: string): T[] {
  const at = items.findIndex((i) => i.kind === "user" && i.id.startsWith(`${messageId}:`));
  return at < 0 ? items : items.slice(0, at);
}

/** One line for the toast after a rewind. */
export function rewindSummary(r: RewindResult): string {
  const messages = `${r.removedCount} message${r.removedCount === 1 ? "" : "s"} removed`;
  if (!r.restoredFiles.length) return `${messages}.`;
  return `${messages}; ${r.restoredFiles.length} file${r.restoredFiles.length === 1 ? "" : "s"} restored.`;
}
