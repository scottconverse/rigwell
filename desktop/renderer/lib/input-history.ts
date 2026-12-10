// Up/Down message history for the composer. Pure: the composer keeps `HistoryCursor` in a ref and asks these
// functions for the next text. Entries are oldest first. `index` is -1 while the user is not browsing history;
// `draft` is what was in the box when browsing started, returned when Down passes the newest entry.

export interface HistoryCursor {
  /** Position in the entries array, or -1 when the draft is showing. */
  index: number;
  /** The text that was in the box before the first Up press. */
  draft: string;
}

export interface HistoryStep {
  cursor: HistoryCursor;
  text: string;
}

export const EMPTY_HISTORY: HistoryCursor = { index: -1, draft: "" };

/** The user messages of a session, oldest first, for Up/Down. */
export function messageHistory(items: { kind: string; text?: string }[]): string[] {
  return items.filter((i) => i.kind === "user" && typeof i.text === "string" && i.text.trim() !== "").map((i) => i.text!);
}

/** Up: newest entry first, then further back; keeps the current text as the draft. Null: nothing to show. */
export function historyUp(entries: string[], cursor: HistoryCursor, currentText: string): HistoryStep | null {
  if (!entries.length) return null;
  if (cursor.index < 0) return { cursor: { index: entries.length - 1, draft: currentText }, text: entries[entries.length - 1]! };
  if (cursor.index === 0) return null;
  return { cursor: { ...cursor, index: cursor.index - 1 }, text: entries[cursor.index - 1]! };
}

/** Down: forward through history, then back to the kept draft after the newest entry. Null: not browsing. */
export function historyDown(entries: string[], cursor: HistoryCursor): HistoryStep | null {
  if (cursor.index < 0 || !entries.length) return null;
  if (cursor.index >= entries.length - 1) return { cursor: { index: -1, draft: cursor.draft }, text: cursor.draft };
  return { cursor: { ...cursor, index: cursor.index + 1 }, text: entries[cursor.index + 1]! };
}
