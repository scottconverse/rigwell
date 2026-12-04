// Pure reducer and helpers for 2-pane split-view tiling.
import {
  clampSplitRatio,
  DEFAULT_TILE_STATE,
  sanitizeTileState,
  type SplitDirection,
  type TileState,
} from "../../main/settings.ts";
import type { SessionRow } from "./sessions.ts";

export type { SplitDirection, TileState };
export { clampSplitRatio, DEFAULT_TILE_STATE, sanitizeTileState };

export type SplitPaneAction =
  | { type: "hydrate"; state: Partial<TileState> }
  | { type: "open"; sessionId?: string | null; direction?: SplitDirection }
  | { type: "close" }
  | { type: "toggle" }
  | { type: "setDirection"; direction: SplitDirection }
  | { type: "toggleDirection" }
  | { type: "setRatio"; ratio: number }
  | { type: "setSecondarySession"; sessionId: string | null }
  | { type: "swap"; primarySessionId?: string | null };

export function splitPaneReducer(state: TileState, action: SplitPaneAction): TileState {
  switch (action.type) {
    case "hydrate":
      return sanitizeTileState({ ...state, ...action.state });
    case "open":
      return sanitizeTileState({
        ...state,
        splitOpen: true,
        direction: action.direction ?? state.direction,
        secondarySessionId:
          action.sessionId !== undefined ? action.sessionId : state.secondarySessionId,
      });
    case "close":
      return { ...state, splitOpen: false };
    case "toggle":
      return { ...state, splitOpen: !state.splitOpen };
    case "setDirection":
      return { ...state, direction: action.direction === "vertical" ? "vertical" : "horizontal" };
    case "toggleDirection":
      return { ...state, direction: state.direction === "horizontal" ? "vertical" : "horizontal" };
    case "setRatio":
      return { ...state, ratio: clampSplitRatio(action.ratio) };
    case "setSecondarySession": {
      const cleaned =
        typeof action.sessionId === "string" && action.sessionId.trim().length > 0
          ? action.sessionId.trim()
          : null;
      return { ...state, splitOpen: true, secondarySessionId: cleaned };
    }
    case "swap": {
      const nextSecondary =
        typeof action.primarySessionId === "string" && action.primarySessionId.trim().length > 0
          ? action.primarySessionId.trim()
          : null;
      return { ...state, splitOpen: true, secondarySessionId: nextSecondary };
    }
  }
}

/**
 * Computes the swapped primary/secondary session pair.
 * If primary is a session and secondary is a session, they exchange places.
 * If primary is not a session (e.g. Workstreams) and secondary has a session, primary navigates to secondary and secondary clears.
 */
export function computeSwapPanes(
  state: TileState,
  primarySessionId?: string | null,
): { nextState: TileState; nextPrimarySessionId: string | null } {
  const nextPrimarySessionId = state.secondarySessionId;
  const nextState = splitPaneReducer(state, { type: "swap", primarySessionId });
  return { nextState, nextPrimarySessionId };
}

/** Recent non-archived, non-subagent sessions sorted by most recently updated. */
export function pickableSessions(sessions: SessionRow[], excludeIds: (string | undefined | null)[] = []): SessionRow[] {
  const excluded = new Set(excludeIds.filter((x): x is string => !!x));
  return sessions
    .filter((s) => s.archivedAt == null && !s.isSubagent && !excluded.has(s.id))
    .slice()
    .sort((a, b) => b.updatedAt - a.updatedAt);
}
