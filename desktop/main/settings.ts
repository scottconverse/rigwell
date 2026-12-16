// Desktop settings file (spec §14.4): separate from the agent settings. Lives at <home>/desktop-settings.json.
// Read synchronously, before the first window exists, so appearance can be applied before first paint (§19.4).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DEFAULT_DICTATION, type DictationSettings } from "./dictation.ts";
import { LINUX_UPDATE_PUBLIC_KEY, RELEASE_FEED_URL } from "./release-config.ts";

export type ThemePref = "system" | "light" | "dark";
export type SoundValue = "off" | "bell" | "ok" | "ack" | { file: string };
export type SplitDirection = "horizontal" | "vertical";

export interface TileState {
  splitOpen: boolean;
  direction: SplitDirection;
  /** Fraction of the primary pane (0.2 to 0.8). */
  ratio: number;
  /** Session ID currently displayed in the secondary pane, or null. */
  secondarySessionId: string | null;
}

export const MIN_SPLIT_RATIO = 0.2;
export const MAX_SPLIT_RATIO = 0.8;

export const DEFAULT_TILE_STATE: TileState = {
  splitOpen: false,
  direction: "horizontal",
  ratio: 0.5,
  secondarySessionId: null,
};

export function clampSplitRatio(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_TILE_STATE.ratio;
  return Math.round(Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, n)) * 1000) / 1000;
}

export function sanitizeTileState(raw: unknown): TileState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...DEFAULT_TILE_STATE };
  const obj = raw as Record<string, unknown>;
  const direction: SplitDirection = obj.direction === "vertical" ? "vertical" : "horizontal";
  const splitOpen = obj.splitOpen === true;
  const ratio = clampSplitRatio(obj.ratio);
  const secondarySessionId =
    typeof obj.secondarySessionId === "string" && obj.secondarySessionId.trim().length > 0
      ? obj.secondarySessionId.trim()
      : null;
  return { splitOpen, direction, ratio, secondarySessionId };
}

export interface AppearanceSettings {
  theme: ThemePref;
  /** Background used for the window before the page paints, per resolved theme (spec §19.4 defaults). */
  startupBackground: { dark: string; light: string };
  accent?: string;
  /** Named color token overrides per theme (the importable and exportable theme format). */
  tokens?: { dark?: Record<string, string>; light?: Record<string, string> };
  contrast: "normal" | "high";
  uiFont: string;
  contentFont: string;
  codeFont: string;
  uiFontSize: number;
  contentFontSize: number;
  codeFontSize: number;
  diffView: { mode: "unified" | "split"; wrap: boolean; markers: boolean };
  reduceMotion: boolean;
}

export interface SoundSettings {
  completionSound: SoundValue;
  awaitingInputSound: SoundValue;
  soundVolume: number;
  soundFocusMode: "always" | "focused" | "unfocused";
  subagentSounds: "off" | "quiet";
}

export interface DesktopSettings {
  /** One-time settings migrations (currently the built-in dictation default). */
  settingsRevision?: number;
  keepAwakeEnabled: boolean;
  desktopAutoUpdateEnabled: boolean;
  /** Base URL of the update feed (see update-feed.ts). Empty means no feed. */
  updateFeedUrl: string;
  /** Ed25519 public key (PEM, or base64 of the raw 32 bytes) that signed Linux updates must verify against. Empty: updates are refused. */
  updatePublicKey: string;
  /** Tray / menu-bar item (spec 14.2). */
  menuBarEnabled: boolean;
  /** Voice dictation backend (offline first, see dictation.ts). */
  dictation: DictationSettings;
  locale: string;
  windowZoomLevel: number;
  automationQuitWarningDismissed: boolean;
  autoOpenFilePreviews: boolean;
  appearance: AppearanceSettings;
  /** Desktop alerts: the two categories of spec §19.2. */
  notifications: { finished: boolean; needsInput: boolean };
  sounds: SoundSettings;
  /** Shortcuts that can be switched off by id. */
  disabledShortcuts: string[];
  /** The user hid the sidebar. Kept between launches. */
  sidebarHidden: boolean;
  /** Split-pane tiling layout state persisted across launches. */
  tileState: TileState;
  windowBounds?: { x?: number; y?: number; width: number; height: number; maximized?: boolean };
}

export const DEFAULT_STARTUP_BACKGROUND = { dark: "#161413", light: "#f2f0f0" };

export const SETTINGS_REVISION = 1;

export const DEFAULT_SETTINGS: DesktopSettings = {
  settingsRevision: SETTINGS_REVISION,
  keepAwakeEnabled: false,
  desktopAutoUpdateEnabled: true,
  updateFeedUrl: RELEASE_FEED_URL,
  updatePublicKey: LINUX_UPDATE_PUBLIC_KEY,
  menuBarEnabled: true,
  dictation: { ...DEFAULT_DICTATION },
  locale: "en",
  windowZoomLevel: 0,
  automationQuitWarningDismissed: false,
  autoOpenFilePreviews: true,
  appearance: {
    theme: "system",
    startupBackground: { ...DEFAULT_STARTUP_BACKGROUND },
    contrast: "normal",
    uiFont: "system-ui, -apple-system, 'Segoe UI', sans-serif",
    contentFont: "system-ui, -apple-system, 'Segoe UI', sans-serif",
    codeFont: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
    uiFontSize: 14, contentFontSize: 15, codeFontSize: 13,
    diffView: { mode: "unified", wrap: false, markers: true },
    reduceMotion: false,
  },
  notifications: { finished: true, needsInput: true },
  sounds: { completionSound: "off", awaitingInputSound: "ack", soundVolume: 100, soundFocusMode: "always", subagentSounds: "off" },
  disabledShortcuts: [],
  sidebarHidden: false,
  tileState: { ...DEFAULT_TILE_STATE },
};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Deep merge of plain objects; arrays and scalars from `over` win. Unknown keys are kept. */
function merge<T>(base: T, over: unknown): T {
  if (!isObj(base) || !isObj(over)) return (over === undefined ? base : (over as T));
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = k in base ? merge((base as any)[k], v) : v;
  return out as T;
}

const HEX = /^#[0-9a-fA-F]{6}$/;

/** Fixes values that would break the UI (bad colors, out-of-range numbers) and falls back to defaults. */
export function sanitize(s: DesktopSettings): DesktopSettings {
  const revision = Number(s.settingsRevision);
  s.settingsRevision = Number.isFinite(revision) && revision >= 0 ? Math.floor(revision) : 0;
  const a = s.appearance;
  if (!["system", "light", "dark"].includes(a.theme)) a.theme = "system";
  for (const k of ["dark", "light"] as const) if (!HEX.test(a.startupBackground[k])) a.startupBackground[k] = DEFAULT_STARTUP_BACKGROUND[k];
  s.sounds.soundVolume = Math.min(100, Math.max(0, Math.round(Number(s.sounds.soundVolume) || 0)));
  if (!["always", "focused", "unfocused"].includes(s.sounds.soundFocusMode)) s.sounds.soundFocusMode = "always";
  if (!["off", "quiet"].includes(s.sounds.subagentSounds)) s.sounds.subagentSounds = "off";
  if (!["off", "command", "remote", "whistle"].includes(s.dictation.backend)) s.dictation.backend = "whistle";
  for (const k of ["command", "model", "language", "remoteEndpoint", "remoteApiKeyEnv"] as const) if (typeof s.dictation[k] !== "string") s.dictation[k] = "";
  s.sidebarHidden = s.sidebarHidden === true;
  s.tileState = sanitizeTileState(s.tileState);
  return s;
}

export const settingsPath = (home: string) => join(home, "desktop-settings.json");

export function loadDesktopSettings(home: string): DesktopSettings {
  const file = settingsPath(home);
  const hasDesktopFile = existsSync(file);
  let raw: unknown;
  let readable = false;
  try { raw = JSON.parse(readFileSync(file, "utf8")); readable = true; } catch { raw = undefined; }
  // The merge fills a missing revision from the defaults, so remember what the file actually stored.
  const storedRevision = isObj(raw) && Number.isFinite(Number(raw.settingsRevision)) ? Number(raw.settingsRevision) : 0;
  const settings = sanitize(merge(structuredClone(DEFAULT_SETTINGS), raw));
  if (storedRevision < SETTINGS_REVISION) {
    // Before this revision dictation was an opt-in setting. Turn on the built-in engine for installs that never
    // configured another backend, and remember the migration so a later explicit "Off" is kept.
    const d = settings.dictation;
    if (d.backend === "off" || (d.backend === "command" && !d.command.trim()) || (d.backend === "remote" && !d.remoteEndpoint.trim())) d.backend = "whistle";
    settings.settingsRevision = SETTINGS_REVISION;
    if (readable || (!hasDesktopFile && existsSync(join(home, "settings.json")))) {
      try { saveDesktopSettings(home, settings); } catch { /* read-only home: keep the in-memory migration */ }
    }
  }
  return settings;
}

export function saveDesktopSettings(home: string, s: DesktopSettings) {
  const p = settingsPath(home);
  mkdirSync(dirname(p), { recursive: true });
  const tmp = p + ".tmp";
  writeFileSync(tmp, JSON.stringify(s, null, 2) + "\n");
  renameSync(tmp, p);
}

/** Applies a partial update (deep merge), sanitizes and saves. */
export function updateDesktopSettings(home: string, patch: unknown): DesktopSettings {
  const next = sanitize(merge(loadDesktopSettings(home), patch));
  saveDesktopSettings(home, next);
  return next;
}
