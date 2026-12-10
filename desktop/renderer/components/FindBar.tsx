import { countLabel } from "../lib/find.ts";

/** The Find in chat bar: query box, match count, Previous/Next and close. Enter/Shift+Enter step matches, Esc closes. */
export function FindBar({ query, total, current, onQuery, onPrev, onNext, onClose }: {
  query: string; total: number; current: number;
  onQuery(q: string): void; onPrev(): void; onNext(): void; onClose(): void;
}) {
  return (
    <div className="find-bar" role="search">
      <input
        className="find-input" aria-label="Find in chat" placeholder="Find in chat" value={query} autoFocus
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); if (e.shiftKey) onPrev(); else onNext(); }
          else if (e.key === "Escape") { e.preventDefault(); onClose(); }
        }}
      />
      <span className="find-count" aria-live="polite">{countLabel(current, total)}</span>
      <button type="button" onClick={onPrev} disabled={!total} title="Previous match (Shift+Enter)">Previous</button>
      <button type="button" onClick={onNext} disabled={!total} title="Next match (Enter)">Next</button>
      <button type="button" className="find-close" onClick={onClose} aria-label="Close find" title="Close (Esc)">×</button>
    </div>
  );
}
