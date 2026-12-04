// Multi-window coordination and split-pane tile state persistence (no Electron imports; unit-tested directly).
import {
  clampSplitRatio,
  DEFAULT_TILE_STATE,
  loadDesktopSettings,
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  sanitizeTileState,
  updateDesktopSettings,
  type DesktopSettings,
  type SplitDirection,
  type TileState,
} from "./settings.ts";

export {
  clampSplitRatio,
  DEFAULT_TILE_STATE,
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  sanitizeTileState,
  type SplitDirection,
  type TileState,
};

/** Validates an in-app hash route for opening a new window. Rejects external URLs or non-route strings. */
export function normalizeWindowRoute(route?: unknown): string {
  if (typeof route !== "string") return "/";
  const trimmed = route.trim();
  if (!trimmed) return "/";
  const cleaned = trimmed.startsWith("#") ? trimmed.slice(1) : trimmed;
  if (!cleaned.startsWith("/") || cleaned.startsWith("//")) return "/";
  return cleaned;
}

/** Computes a cascaded window position when additional windows are opened. */
export function cascadeWindowBounds(
  base: DesktopSettings["windowBounds"],
  openCount: number,
): { x?: number; y?: number; width: number; height: number } {
  const width = base?.width ?? 1200;
  const height = base?.height ?? 800;
  if (base?.x === undefined || base?.y === undefined) return { width, height };
  const offset = Math.max(0, openCount) * 28;
  return { x: base.x + offset, y: base.y + offset, width, height };
}

export function loadTileState(home: string): TileState {
  return sanitizeTileState(loadDesktopSettings(home).tileState);
}

export function saveTileState(home: string, patch: Partial<TileState>): TileState {
  const current = loadTileState(home);
  const merged = sanitizeTileState({ ...current, ...patch });
  updateDesktopSettings(home, { tileState: merged });
  return merged;
}

export interface ManagedWindowHandle {
  id: number;
  route: string;
}

export interface MultiWindowControllerDeps {
  home: string;
  createWindow: (route: string) => ManagedWindowHandle;
  onTileStateChanged?: (state: TileState) => void;
  onAllWindowsClosed?: () => void;
}

/**
 * Pure coordinator for multi-window lifecycle and tile-state IPC handlers.
 * Ensures closing one window never shuts down the daemon while other windows remain open.
 */
export class MultiWindowController {
  private readonly openWindows = new Map<number, ManagedWindowHandle>();
  private tileState: TileState;

  constructor(private readonly deps: MultiWindowControllerDeps) {
    this.tileState = loadTileState(deps.home);
  }

  get windowCount(): number {
    return this.openWindows.size;
  }

  listWindows(): ManagedWindowHandle[] {
    return [...this.openWindows.values()];
  }

  registerWindow(handle: ManagedWindowHandle): void {
    this.openWindows.set(handle.id, handle);
  }

  /** IPC handler for `window:openNew`. */
  openNewWindow(route?: unknown): ManagedWindowHandle {
    const normalized = normalizeWindowRoute(route);
    const handle = this.deps.createWindow(normalized);
    this.openWindows.set(handle.id, handle);
    return handle;
  }

  /** Called when a BrowserWindow is closed. Returns true only when no windows remain open. */
  handleWindowClosed(windowId: number): boolean {
    this.openWindows.delete(windowId);
    const allClosed = this.openWindows.size === 0;
    if (allClosed) this.deps.onAllWindowsClosed?.();
    return allClosed;
  }

  /** IPC handler for `window:getTileState`. */
  getTileState(): TileState {
    return { ...this.tileState };
  }

  /** IPC handler for `window:updateTileState`. */
  updateTileState(patch: unknown): TileState {
    const safePatch = patch && typeof patch === "object" && !Array.isArray(patch) ? (patch as Partial<TileState>) : {};
    this.tileState = saveTileState(this.deps.home, safePatch);
    this.deps.onTileStateChanged?.(this.tileState);
    return { ...this.tileState };
  }
}
