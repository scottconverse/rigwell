// Match finding for Find in chat. Pure: no DOM. A match is a half-open [start, end) range of UTF-16 code units
// in one text string. Searching is case-insensitive and finds every non-overlapping match.

export type Match = { start: number; end: number };

/** Every non-overlapping match of `query` in `text`, left to right. Empty query finds nothing. */
export function findMatches(text: string, query: string): Match[] {
  if (!query) return [];
  const hay = text.toLowerCase();
  const needle = query.toLowerCase();
  const out: Match[] = [];
  let i = hay.indexOf(needle);
  while (i !== -1) {
    out.push({ start: i, end: i + needle.length });
    i = hay.indexOf(needle, i + needle.length);
  }
  return out;
}

/** The next match index in `dir` (1 = next, -1 = previous), wrapping at either end. 0 when there is no match. */
export function stepIndex(current: number, total: number, dir: 1 | -1): number {
  if (total <= 0) return 0;
  return (((current + dir) % total) + total) % total;
}

/** "N of M" for the find bar; "0 of 0" when the query has no matches. */
export function countLabel(current: number, total: number): string {
  return total > 0 ? `${current + 1} of ${total}` : "0 of 0";
}
