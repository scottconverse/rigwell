/** Paths drawn on a 24 by 24 grid. */
export const ICONS24 = {
  plus: "M12 5v14M5 12h14",
  sync: "M4 12a8 8 0 0 1 14-5l2 2M20 12a8 8 0 0 1-14 5l-2-2M20 4v5h-5M4 20v-5h5",
  search: "M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM20 20l-4-4",
  more: "M4 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0M11 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0M18 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0",
  flag: "M6 4v16M6 5h11l-2 4 2 4H6",
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  pin: "M9 4h6l-1 6 3 3H7l3-3zM12 13v7",
  gear: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1",
  send: "M12 19V5M5 12l7-7 7 7",
  stop: "M7 7h10v10H7z",
  panel: "M4 5h16v14H4zM15 5v14",
  splitH: "M3 5h18v14H3zM12 5v14",
  splitV: "M3 5h18v14H3zM3 12h18",
  swap: "M7 8h11M14 4l4 4-4 4M17 16H6M10 12l-4 4 4 4",
  newWindow: "M4 6a2 2 0 0 1 2-2h6M4 6v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6M14 4h6v6M11 13l9-9",
  close: "M6 6l12 12M18 6L6 18",
  chevronDown: "M6 9l6 6 6-6",
  check: "M5 12l4 4 10-10",
  model: "M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2z",
  mode: "M4 7h9M17 7h3M4 17h3M11 17h9M15 4v6M9 14v6",
  autonomy: "M12 3l7 3v5c0 4.2-2.9 7.2-7 9-4.1-1.8-7-4.8-7-9V6zM9 12l2 2 4-4",
  reasoning: "M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.4.3.5.7.5 1.1v1h6v-1c0-.4.1-.8.5-1.1A6 6 0 0 0 12 3z",
  connectors: "M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4",
  skills: "M5 4h9a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM17 7h2v13h-2M8 8h5M8 12h5",
  mic: "M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3M9 21h6",
  attach: "M21 11l-8.5 8.5a5 5 0 0 1-7-7L14 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L16 6",
  chat: "M4 5h16v10H9l-5 4z",
};

/** A small line icon. Hidden from screen readers, so the button keeps its text name. */
export function NavIcon({ d, grid = 16, size = 14 }: { d: string; grid?: number; size?: number }) {
  return <svg className="nav-icon" viewBox={`0 0 ${grid} ${grid}`} width={size} height={size} fill="none" stroke="currentColor" strokeWidth={grid === 24 ? 2 : 1.3} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;
}
