import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { bridge } from "../lib/rpc.ts";
import { renderMarkdown } from "../lib/markdown.ts";
import { enhance } from "../lib/enhance.ts";
import { mainArg, toolIcon, type Item } from "../lib/transcript.ts";
import { activityLabel, groupActivity, liveStep, type TranscriptRow } from "../lib/activity.ts";
import { withDividers } from "../lib/timeline.ts";
import { findMatches, stepIndex } from "../lib/find.ts";
import { copyText } from "../lib/clipboard.ts";
import { FindBar } from "./FindBar.tsx";

/** A small Copy button that says "Copied" for two seconds, or shows the failure. */
function CopyButton({ text, what }: { text: string; what: string }) {
  const [state, setState] = useState<"idle" | "copied" | "error">("idle");
  const [error, setError] = useState("");
  const copy = () => {
    copyText(text).then(
      () => { setState("copied"); setTimeout(() => setState("idle"), 2000); },
      (e) => { setState("error"); setError(e instanceof Error ? e.message : String(e)); },
    );
  };
  return (
    <>
      <button type="button" className="copy-btn" title={`Copy ${what}`} onClick={copy}>{state === "copied" ? "Copied" : state === "error" ? "Copy failed" : "Copy"}</button>
      {state === "error" && <span className="copy-error" role="alert">{error}</span>}
    </>
  );
}

export function Markdown({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  const ref = useRef<HTMLDivElement>(null);
  // The HTML is written here, not with dangerouslySetInnerHTML: React rewrites that on every render, which would throw away the
  // upgraded nodes (shiki, KaTeX, mermaid). It is written only when the text changes, then upgraded after paint.
  // `stale` stops upgrades for text that has since changed (streaming).
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.innerHTML = html;
    let stale = false;
    if (/data-lang=|data-tex=/.test(html)) void enhance(el, () => stale).catch(() => {});
    return () => { stale = true; };
  }, [html]);
  return (
    <div
      ref={ref}
      className="md"
      onClick={(e) => {
        const btn = (e.target as HTMLElement).closest("button.code-copy") as HTMLButtonElement | null;
        if (btn) {
          const code = btn.parentElement?.querySelector("pre")?.textContent ?? "";
          copyText(code).then(
            () => { btn.textContent = "Copied"; setTimeout(() => { btn.textContent = "Copy"; }, 2000); },
            (err) => { btn.textContent = "Copy failed"; btn.title = err instanceof Error ? err.message : String(err); },
          );
          return;
        }
        const a = (e.target as HTMLElement).closest("a[data-ext]") as HTMLAnchorElement | null;
        if (a) { e.preventDefault(); void bridge().shell.openExternal(a.href); }
      }}
    />
  );
}

function ToolRow({ item }: { item: Extract<Item, { kind: "tool" }> }) {
  const [open, setOpen] = useState(false);
  const arg = mainArg(item.name, item.input);
  const body = item.output ?? item.live ?? "";
  return (
    <div className={`tool ${item.status}`}>
      <button className="tool-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="tool-icon" aria-hidden>{toolIcon(item.name)}</span>
        <span className="tool-name">{item.name}</span>
        <span className="tool-arg">{arg}</span>
        <span className="tool-state">{item.status === "running" ? (item.phase ?? "running") : item.status === "error" ? "failed" : ""}</span>
      </button>
      {open && <pre className="tool-body">{body || JSON.stringify(item.input, null, 2)}</pre>}
    </div>
  );
}

type UserItem = Extract<Item, { kind: "user" }>;

/** Edit, Rewind and Fork for one of the user's own messages; small, shown on hover and on keyboard focus. */
export interface MessageActions {
  busy: boolean;
  onEdit?(item: UserItem): void;
  onRewind?(item: UserItem): void;
  onFork?(item: UserItem): void;
}

function UserBubble({ item, actions }: { item: UserItem; actions?: MessageActions }) {
  const hint = actions?.busy ? "Stop the agent first" : undefined;
  return (
    <div className="user-turn">
      <div className="bubble user">
        <div className="bubble-text">{item.text}</div>
      </div>
      {actions && (actions.onEdit || actions.onRewind || actions.onFork) && (
        <div className="bubble-actions">
          {actions.onEdit && <button className="bubble-btn" aria-label="Edit this text" disabled={actions.busy} title={hint ?? "Edit and send this message again"} onClick={() => actions.onEdit!(item)}>Edit</button>}
          {actions.onRewind && <button className="bubble-btn" disabled={actions.busy} title={hint ?? "Rewind the conversation to this message"} onClick={() => actions.onRewind!(item)}>Rewind</button>}
          {actions.onFork && <button className="bubble-btn" disabled={actions.busy} title={hint ?? "Start a new session with the messages before this one"} onClick={() => actions.onFork!(item)}>Fork from here</button>}
        </div>
      )}
    </div>
  );
}

function ItemRow({ item: i, actions }: { item: Item; actions?: MessageActions }) {
  switch (i.kind) {
    case "user": return <UserBubble item={i} actions={actions} />;
    case "assistant": return <div className="assistant"><div className="reply-copy"><CopyButton text={i.text} what="reply" /></div><Markdown text={i.text} /></div>;
    case "thinking": return <details className="thinking"><summary>Thinking</summary><pre>{i.text}</pre></details>;
    case "tool": return <ToolRow item={i} />;
    case "info": return <div className={`notice ${i.level}`}>{i.text}</div>;
  }
}

function ActivityGroup({ group }: { group: Extract<TranscriptRow, { kind: "group" }> }) {
  const [choice, setChoice] = useState<boolean>();
  const open = choice ?? group.autoOpen;
  return (
    <div className={`activity${group.failed ? " error" : ""}`}>
      <button className="activity-head" onClick={() => setChoice(!open)} aria-expanded={open}>
        <span className="activity-caret" aria-hidden>{open ? "v" : ">"}</span>
        <span>{activityLabel(group)}</span>
      </button>
      {open && <div className="activity-body">{group.items.map((x) => <ItemRow key={x.id} item={x} />)}</div>}
    </div>
  );
}

const lastUserBubble = (b: HTMLElement) => [...b.querySelectorAll<HTMLElement>(".bubble.user")].at(-1);

export function Transcript({ items, working, promptProgress, actions }: { items: Item[]; working: string; promptProgress?: number; actions?: MessageActions }) {
  const end = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const jumping = useRef(false);
  const [pinShown, setPinShown] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [total, setTotal] = useState(0);
  const [cur, setCur] = useState(0);
  const [ver, setVer] = useState(0);
  const found = useRef<{ node: Text; start: number; end: number }[]>([]);
  const lastQuery = useRef("");
  const rows = useMemo(() => withDividers(groupActivity(items, working !== "idle"), Date.now()), [items, working]);
  const lastUser = useMemo(() => items.findLast((i) => i.kind === "user"), [items]);
  const checkPin = () => {
    const b = box.current;
    const real = b && lastUserBubble(b);
    setPinShown(!!b && !!real && real.getBoundingClientRect().bottom < b.getBoundingClientRect().top);
  };
  useEffect(() => { if (stick.current) end.current?.scrollIntoView({ block: "end" }); checkPin(); }, [items, working]);

  // Ctrl+F / Cmd+F opens the find bar while this chat is on screen; Esc closes it.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") { e.preventDefault(); setFindOpen(true); return; }
      if (findOpen && e.key === "Escape") setFindOpen(false);
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [findOpen]);

  const clearHighlights = () => {
    const reg = (globalThis as any).CSS?.highlights;
    if (reg) { reg.delete("find-match"); reg.delete("find-current"); }
  };

  // Matches in the rendered text of the user and agent messages and tool output.
  useLayoutEffect(() => {
    if (!findOpen || !query) {
      found.current = []; clearHighlights(); setTotal(0); setCur(0); lastQuery.current = query; setVer((v) => v + 1);
      return;
    }
    const b = box.current;
    const list: { node: Text; start: number; end: number }[] = [];
    if (b) for (const root of Array.from(b.querySelectorAll<HTMLElement>(".bubble.user, .md, .tool-body"))) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let n: Node | null;
      while ((n = walker.nextNode())) for (const m of findMatches(n.nodeValue ?? "", query)) list.push({ node: n as Text, ...m });
    }
    found.current = list;
    setTotal(list.length);
    if (lastQuery.current !== query) { lastQuery.current = query; setCur(0); } else setCur((c) => Math.min(c, Math.max(0, list.length - 1)));
    setVer((v) => v + 1);
  }, [findOpen, query, items]);

  // Paint the matches (the current one more strongly) and bring the current one into view.
  useLayoutEffect(() => {
    if (!findOpen) { clearHighlights(); return; }
    const list = found.current;
    const ranges = list.map((m) => { const r = document.createRange(); r.setStart(m.node, m.start); r.setEnd(m.node, m.end); return r; });
    const reg = (globalThis as any).CSS?.highlights;
    const HighlightCtor = (globalThis as any).Highlight;
    if (reg && HighlightCtor) {
      reg.set("find-match", new HighlightCtor(...ranges.filter((_, i) => i !== cur)));
      reg.set("find-current", new HighlightCtor(...ranges.filter((_, i) => i === cur)));
    }
    const b = box.current, range = ranges[cur];
    if (b && range) {
      const rect = range.getBoundingClientRect(), br = b.getBoundingClientRect();
      if (rect.top < br.top + 60 || rect.bottom > br.bottom - 20) b.scrollBy({ top: rect.top - br.top - br.height / 2, behavior: "smooth" });
    }
  }, [ver, cur, total, findOpen]);

  const step = (dir: 1 | -1) => setCur((c) => stepIndex(c, total, dir));
  return (
    <div className="transcript" ref={box} onScroll={() => {
      const b = box.current!;
      const near = b.scrollHeight - b.scrollTop - b.clientHeight < 80;
      if (jumping.current) { if (!near) return; jumping.current = false; }
      stick.current = near; setAtBottom(near); checkPin();
    }}>
      {findOpen && <FindBar query={query} total={total} current={cur} onQuery={setQuery} onPrev={() => step(-1)} onNext={() => step(1)} onClose={() => setFindOpen(false)} />}
      <div className="pin-slot">
        {pinShown && lastUser && (
          <button className="pin-message" title="Jump to your last message" aria-label={`Jump to your last message: ${lastUser.text}`} onClick={() => { if (box.current) lastUserBubble(box.current)?.scrollIntoView({ block: "center" }); }}>
            {lastUser.text}
          </button>
        )}
      </div>
      {rows.map((r) => r.kind === "divider"
        ? <div key={r.id} className="time-divider" role="separator"><span>{r.label}</span></div>
        : r.kind === "group" ? <ActivityGroup key={r.id} group={r} /> : <ItemRow key={r.item.id} item={r.item} actions={actions} />)}
      {working !== "idle" && <div className="working" aria-live="polite">{working === "waiting_for_tool_confirmation" ? "Waiting for your approval" : promptProgress !== undefined ? `Reading prompt ${promptProgress}%` : liveStep(items)}<span className="dots" /></div>}
      {!atBottom && (
        <button className="jump-latest" aria-label="Jump to latest" title="Jump to latest" onClick={() => {
          jumping.current = true; stick.current = true; setAtBottom(true);
          box.current?.scrollTo({ top: box.current.scrollHeight, behavior: "smooth" });
        }}>↓</button>
      )}
      <div ref={end} />
    </div>
  );
}
