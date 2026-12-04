// Two-pane resizable split view (horizontal or vertical) for viewing a secondary session alongside the primary view.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { bridge } from "../lib/rpc.ts";
import { ago, projectName, type SessionRow } from "../lib/sessions.ts";
import {
  clampSplitRatio,
  pickableSessions,
  type SplitDirection,
  type TileState,
} from "../lib/split-pane.ts";
import { ICONS24, NavIcon } from "./NavIcon.tsx";
import { SessionScreen } from "./SessionScreen.tsx";

export interface SplitViewProps {
  state: TileState;
  primary: ReactNode;
  primarySessionId?: string;
  sessions: SessionRow[];
  onSetDirection(direction: SplitDirection): void;
  onSetRatio(ratio: number): void;
  onSelectSecondary(sessionId: string | null): void;
  onSwap(): void;
  onClose(): void;
}

export function SplitView({
  state,
  primary,
  primarySessionId,
  sessions,
  onSetDirection,
  onSetRatio,
  onSelectSecondary,
  onSwap,
  onClose,
}: SplitViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const [manualId, setManualId] = useState("");

  const recent = useMemo(
    () => pickableSessions(sessions, [primarySessionId]),
    [sessions, primarySessionId],
  );
  const secondaryRow = useMemo(
    () => (state.secondarySessionId ? sessions.find((s) => s.id === state.secondarySessionId) : undefined),
    [sessions, state.secondarySessionId],
  );

  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: MouseEvent) => {
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (state.direction === "horizontal") {
        if (rect.width <= 0) return;
        onSetRatio(clampSplitRatio((e.clientX - rect.left) / rect.width));
      } else {
        if (rect.height <= 0) return;
        onSetRatio(clampSplitRatio((e.clientY - rect.top) / rect.height));
      }
    };
    const onUp = () => setDragging(false);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [dragging, state.direction, onSetRatio]);

  const onDividerKey = useCallback(
    (e: React.KeyboardEvent) => {
      const step = e.shiftKey ? 0.1 : 0.04;
      if ((state.direction === "horizontal" && e.key === "ArrowLeft") || (state.direction === "vertical" && e.key === "ArrowUp")) {
        e.preventDefault();
        onSetRatio(clampSplitRatio(state.ratio - step));
      } else if ((state.direction === "horizontal" && e.key === "ArrowRight") || (state.direction === "vertical" && e.key === "ArrowDown")) {
        e.preventDefault();
        onSetRatio(clampSplitRatio(state.ratio + step));
      } else if (e.key === "Home") {
        e.preventDefault();
        onSetRatio(0.5);
      }
    },
    [state.direction, state.ratio, onSetRatio],
  );

  const openManual = (e: React.FormEvent) => {
    e.preventDefault();
    const id = manualId.trim();
    if (!id) return;
    onSelectSecondary(id);
    setManualId("");
  };

  if (!state.splitOpen) {
    return (
      <div className="split-view single" ref={containerRef}>
        <div className="split-pane split-primary">{primary}</div>
      </div>
    );
  }

  const primaryPct = `${Math.round(state.ratio * 1000) / 10}%`;
  const secondaryPct = `${Math.round((1 - state.ratio) * 1000) / 10}%`;
  const nextDir: SplitDirection = state.direction === "horizontal" ? "vertical" : "horizontal";

  return (
    <div
      className={`split-view ${state.direction} ${dragging ? "dragging" : ""}`}
      ref={containerRef}
      data-testid="split-view"
    >
      <div className="split-pane split-primary" style={{ flexBasis: primaryPct }}>
        {primary}
      </div>
      <div
        className="split-divider"
        role="separator"
        aria-orientation={state.direction === "horizontal" ? "vertical" : "horizontal"}
        aria-label="Resize split panes"
        aria-valuenow={Math.round(state.ratio * 100)}
        aria-valuemin={20}
        aria-valuemax={80}
        tabIndex={0}
        onMouseDown={(e) => { e.preventDefault(); setDragging(true); }}
        onDoubleClick={() => onSetRatio(0.5)}
        onKeyDown={onDividerKey}
      />
      <section
        className="split-pane split-secondary"
        style={{ flexBasis: secondaryPct }}
        aria-label="Secondary split pane"
      >
        <div className="split-bar">
          <select
            className="split-select"
            aria-label="Secondary pane session"
            value={state.secondarySessionId ?? ""}
            onChange={(e) => onSelectSecondary(e.target.value || null)}
          >
            <option value="">Choose a session…</option>
            {state.secondarySessionId && !recent.some((s) => s.id === state.secondarySessionId) && (
              <option value={state.secondarySessionId}>
                {secondaryRow?.title ?? state.secondarySessionId}
              </option>
            )}
            {recent.slice(0, 30).map((s) => (
              <option key={s.id} value={s.id}>
                {s.title} ({projectName(s.cwd)})
              </option>
            ))}
          </select>
          <span className="spacer" />
          <button
            className="side-icon-btn"
            aria-label={nextDir === "vertical" ? "Split vertically" : "Split horizontally"}
            title={nextDir === "vertical" ? "Switch to vertical split" : "Switch to horizontal split"}
            onClick={() => onSetDirection(nextDir)}
          >
            <NavIcon d={nextDir === "vertical" ? ICONS24.splitV : ICONS24.splitH} grid={24} size={15} />
          </button>
          <button
            className="side-icon-btn"
            aria-label="Swap panes"
            title="Swap panes"
            disabled={!state.secondarySessionId && !primarySessionId}
            onClick={onSwap}
          >
            <NavIcon d={ICONS24.swap} grid={24} size={15} />
          </button>
          {state.secondarySessionId && (
            <button
              className="side-icon-btn"
              aria-label="Open secondary session in new window"
              title="Open in new window"
              onClick={() => void bridge().openNewWindow?.(`/sessions/${state.secondarySessionId}`)}
            >
              <NavIcon d={ICONS24.newWindow} grid={24} size={15} />
            </button>
          )}
          <button
            className="side-icon-btn"
            aria-label="Close split pane"
            title="Close split pane"
            onClick={onClose}
          >
            <NavIcon d={ICONS24.close} grid={24} size={15} />
          </button>
        </div>
        <div className="split-secondary-body">
          {state.secondarySessionId ? (
            <SessionScreen key={state.secondarySessionId} sessionId={state.secondarySessionId} />
          ) : (
            <div className="split-picker">
              <h2>Open a session in split pane</h2>
              <form className="split-id-form" onSubmit={openManual}>
                <input
                  aria-label="Open session by ID"
                  value={manualId}
                  onChange={(e) => setManualId(e.target.value)}
                  placeholder="Paste session ID…"
                />
                <button type="submit" disabled={!manualId.trim()}>Open</button>
              </form>
              {recent.length > 0 ? (
                <ul className="plain-list split-recent" aria-label="Recent sessions">
                  {recent.slice(0, 12).map((s) => (
                    <li key={s.id}>
                      <button className="card-row" onClick={() => onSelectSecondary(s.id)}>
                        <span className="card-title">{s.title}</span>
                        <span className="muted small">{projectName(s.cwd)}</span>
                        <span className="muted small">{ago(s.updatedAt)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted small">No recent sessions available yet.</p>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
