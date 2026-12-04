import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadDesktopSettings } from "../../desktop/main/settings.ts";
import {
  cascadeWindowBounds,
  clampSplitRatio,
  DEFAULT_TILE_STATE,
  loadTileState,
  MultiWindowController,
  normalizeWindowRoute,
  sanitizeTileState,
  saveTileState,
} from "../../desktop/main/window-manager.ts";
import {
  computeSwapPanes,
  pickableSessions,
  splitPaneReducer,
} from "../../desktop/renderer/lib/split-pane.ts";
import type { SessionRow } from "../../desktop/renderer/lib/sessions.ts";
import { homeRoute } from "../../desktop/renderer/lib/workstream-templates.ts";

function withTempHome(fn: (home: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "rigwell-split-win-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("tile state persistence", () => {
  test("defaults and sanitization clamp ratio and clean invalid fields", () => {
    expect(sanitizeTileState(undefined)).toEqual(DEFAULT_TILE_STATE);
    expect(sanitizeTileState(null)).toEqual(DEFAULT_TILE_STATE);
    expect(clampSplitRatio(0.05)).toBe(0.2);
    expect(clampSplitRatio(0.95)).toBe(0.8);
    expect(clampSplitRatio(Number.NaN)).toBe(0.5);

    expect(
      sanitizeTileState({
        splitOpen: true,
        direction: "vertical",
        ratio: 0.65,
        secondarySessionId: "  sess-42  ",
      }),
    ).toEqual({
      splitOpen: true,
      direction: "vertical",
      ratio: 0.65,
      secondarySessionId: "sess-42",
    });

    expect(
      sanitizeTileState({
        splitOpen: "yes",
        direction: "diagonal",
        ratio: 99,
        secondarySessionId: "   ",
      }),
    ).toEqual({
      splitOpen: false,
      direction: "horizontal",
      ratio: 0.8,
      secondarySessionId: null,
    });
  });

  test("persists tileState inside desktop-settings.json across reloads", () => {
    withTempHome((home) => {
      expect(loadTileState(home)).toEqual(DEFAULT_TILE_STATE);

      const saved = saveTileState(home, {
        splitOpen: true,
        direction: "vertical",
        ratio: 0.62,
        secondarySessionId: "sess-abc",
      });
      expect(saved).toEqual({
        splitOpen: true,
        direction: "vertical",
        ratio: 0.62,
        secondarySessionId: "sess-abc",
      });

      // Reload from disk via both loadTileState and loadDesktopSettings
      expect(loadTileState(home)).toEqual(saved);
      expect(loadDesktopSettings(home).tileState).toEqual(saved);

      // Partial update preserves untouched fields
      const updated = saveTileState(home, { ratio: 0.35 });
      expect(updated).toEqual({
        splitOpen: true,
        direction: "vertical",
        ratio: 0.35,
        secondarySessionId: "sess-abc",
      });
    });
  });
});

describe("split-pane reducer and helpers", () => {
  test("handles open, close, toggle, direction, ratio, and secondary session transitions", () => {
    let state = DEFAULT_TILE_STATE;

    state = splitPaneReducer(state, { type: "open", sessionId: "sess-2", direction: "horizontal" });
    expect(state).toEqual({
      splitOpen: true,
      direction: "horizontal",
      ratio: 0.5,
      secondarySessionId: "sess-2",
    });

    state = splitPaneReducer(state, { type: "toggleDirection" });
    expect(state.direction).toBe("vertical");

    state = splitPaneReducer(state, { type: "setDirection", direction: "horizontal" });
    expect(state.direction).toBe("horizontal");

    state = splitPaneReducer(state, { type: "setRatio", ratio: 0.1 });
    expect(state.ratio).toBe(0.2);

    state = splitPaneReducer(state, { type: "setRatio", ratio: 0.99 });
    expect(state.ratio).toBe(0.8);

    state = splitPaneReducer(state, { type: "setSecondarySession", sessionId: "sess-9" });
    expect(state.secondarySessionId).toBe("sess-9");

    state = splitPaneReducer(state, { type: "close" });
    expect(state.splitOpen).toBe(false);
    // Remembers last secondary session for quick re-open
    expect(state.secondarySessionId).toBe("sess-9");

    state = splitPaneReducer(state, { type: "toggle" });
    expect(state.splitOpen).toBe(true);

    state = splitPaneReducer(state, { type: "hydrate", state: { direction: "vertical", ratio: 0.45 } });
    expect(state.direction).toBe("vertical");
    expect(state.ratio).toBe(0.45);
  });

  test("computeSwapPanes exchanges primary and secondary sessions cleanly", () => {
    const initial = {
      splitOpen: true,
      direction: "horizontal" as const,
      ratio: 0.5,
      secondarySessionId: "sess-B",
    };

    const swapped = computeSwapPanes(initial, "sess-A");
    expect(swapped.nextPrimarySessionId).toBe("sess-B");
    expect(swapped.nextState.secondarySessionId).toBe("sess-A");
    expect(swapped.nextState.splitOpen).toBe(true);

    // When primary is a non-session page (e.g. Workstreams), primary navigates to secondary and secondary clears
    const fromPage = computeSwapPanes(initial, undefined);
    expect(fromPage.nextPrimarySessionId).toBe("sess-B");
    expect(fromPage.nextState.secondarySessionId).toBeNull();
  });

  test("pickableSessions filters archived, subagent, and excluded sessions and sorts newest first", () => {
    const rows: SessionRow[] = [
      { id: "s1", title: "Older", cwd: "/a", updatedAt: 100 },
      { id: "s2", title: "Archived", cwd: "/a", updatedAt: 500, archivedAt: 400 },
      { id: "s3", title: "Subagent", cwd: "/a", updatedAt: 600, isSubagent: true },
      { id: "s4", title: "Newest", cwd: "/b", updatedAt: 300 },
      { id: "s5", title: "Primary", cwd: "/b", updatedAt: 900 },
    ];
    const list = pickableSessions(rows, ["s5"]);
    expect(list.map((s) => s.id)).toEqual(["s4", "s1"]);
  });
});

describe("multi-window IPC controller", () => {
  test("normalizes routes and rejects external or protocol-relative URLs", () => {
    expect(normalizeWindowRoute(undefined)).toBe("/");
    expect(normalizeWindowRoute("")).toBe("/");
    expect(normalizeWindowRoute("#/sessions/abc")).toBe("/sessions/abc");
    expect(normalizeWindowRoute("/workstreams/ws-1")).toBe("/workstreams/ws-1");
    expect(normalizeWindowRoute("https://evil.example/x")).toBe("/");
    expect(normalizeWindowRoute("//evil.example/x")).toBe("/");
  });

  test("cascades bounds for additional windows", () => {
    expect(cascadeWindowBounds(undefined, 2)).toEqual({ width: 1200, height: 800 });
    expect(cascadeWindowBounds({ x: 100, y: 80, width: 1400, height: 900 }, 0)).toEqual({
      x: 100,
      y: 80,
      width: 1400,
      height: 900,
    });
    expect(cascadeWindowBounds({ x: 100, y: 80, width: 1400, height: 900 }, 2)).toEqual({
      x: 156,
      y: 136,
      width: 1400,
      height: 900,
    });
  });

  test("opens multiple windows, keeps daemon alive until last window closes, and persists tile state", () => {
    withTempHome((home) => {
      let nextId = 10;
      let allClosedCount = 0;
      const created: { id: number; route: string }[] = [];
      const broadcasts: unknown[] = [];

      const ctl = new MultiWindowController({
        home,
        createWindow: (route) => {
          const handle = { id: ++nextId, route };
          created.push(handle);
          return handle;
        },
        onTileStateChanged: (st) => broadcasts.push(st),
        onAllWindowsClosed: () => { allClosedCount++; },
      });

      const w1 = ctl.openNewWindow("/");
      const w2 = ctl.openNewWindow("/sessions/s-2");
      const w3 = ctl.openNewWindow("https://malicious.invalid");

      expect(created).toEqual([
        { id: 11, route: "/" },
        { id: 12, route: "/sessions/s-2" },
        { id: 13, route: "/" },
      ]);
      expect(ctl.windowCount).toBe(3);

      // Closing one window does NOT trigger all-closed / daemon shutdown
      expect(ctl.handleWindowClosed(w1.id)).toBe(false);
      expect(ctl.windowCount).toBe(2);
      expect(allClosedCount).toBe(0);

      expect(ctl.handleWindowClosed(w2.id)).toBe(false);
      expect(ctl.windowCount).toBe(1);
      expect(allClosedCount).toBe(0);

      // Tile state IPC get/update works while windows are open and persists to disk
      expect(ctl.getTileState()).toEqual(DEFAULT_TILE_STATE);
      const next = ctl.updateTileState({ splitOpen: true, direction: "vertical", ratio: 0.7, secondarySessionId: "s-2" });
      expect(next).toEqual({ splitOpen: true, direction: "vertical", ratio: 0.7, secondarySessionId: "s-2" });
      expect(broadcasts).toHaveLength(1);
      expect(loadTileState(home)).toEqual(next);

      // Closing the final window notifies all-closed
      expect(ctl.handleWindowClosed(w3.id)).toBe(true);
      expect(ctl.windowCount).toBe(0);
      expect(allClosedCount).toBe(1);
    });
  });

  test("homeRoute encodes optional SSH machine for WorkstreamNew", () => {
    expect(homeRoute("/repo", "hello")).toBe("/?folder=%2Frepo&draft=hello");
    expect(homeRoute("/srv/app", "hello", "prod-ssh")).toBe("/?folder=%2Fsrv%2Fapp&draft=hello&machine=prod-ssh");
  });
});
