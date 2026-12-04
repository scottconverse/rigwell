// Pure multi-tab state reducer for the desktop browser pane.

export interface BrowserTabItem {
  id: string;
  /** Initial address the <webview> was created with; never changes so state updates do not re-navigate it. */
  src: string;
  url: string;
  title: string;
  requestId?: string;
  wcId?: number;
  canBack: boolean;
  canForward: boolean;
  loading: boolean;
}

export interface BrowserTabsState {
  tabs: BrowserTabItem[];
  activeId: string;
  nextId: number;
}

export type BrowserTabsAction =
  | { type: "openTab"; url?: string; id?: string; requestId?: string; title?: string; activate?: boolean }
  | { type: "closeTab"; id: string }
  | { type: "selectTab"; id: string }
  | { type: "updateTabUrl"; id: string; url: string }
  | { type: "updateTabTitle"; id: string; title: string }
  | { type: "patchTab"; id: string; patch: Partial<Omit<BrowserTabItem, "id" | "src">> }
  | { type: "moveTab"; id: string; dir: -1 | 1 }
  | { type: "stepTab"; dir: -1 | 1 };

export function normalizeBrowserUrl(input: string): string {
  const t = input.trim();
  if (!t) return "about:blank";
  if (/^(https?:|about:)/i.test(t)) return t;
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?(\/|$)/i.test(t)) return `http://${t}`;
  if (/^[^\s/]+\.[a-z]{2,}(:\d+)?(\/|$)/i.test(t)) return `https://${t}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(t)}`;
}

export const initialBrowserTabsState: BrowserTabsState = {
  tabs: [],
  activeId: "",
  nextId: 1,
};

export function createBrowserTabsState(initialUrl?: string): BrowserTabsState {
  if (!initialUrl) return initialBrowserTabsState;
  return browserTabsReducer(initialBrowserTabsState, { type: "openTab", url: initialUrl });
}

export function browserTabsReducer(state: BrowserTabsState, action: BrowserTabsAction): BrowserTabsState {
  switch (action.type) {
    case "openTab": {
      const id = action.id ?? `tab-${state.nextId}`;
      const normalized = normalizeBrowserUrl(action.url ?? "about:blank");
      const tab: BrowserTabItem = {
        id,
        src: normalized,
        url: normalized,
        title: action.title ?? "",
        requestId: action.requestId,
        canBack: false,
        canForward: false,
        loading: normalized !== "about:blank",
      };
      const nextId = action.id ? state.nextId : state.nextId + 1;
      const activeId = action.activate === false && state.activeId ? state.activeId : id;
      return {
        tabs: [...state.tabs, tab],
        activeId,
        nextId,
      };
    }

    case "closeTab": {
      const idx = state.tabs.findIndex((t) => t.id === action.id);
      if (idx < 0) return state;
      const tabs = state.tabs.filter((t) => t.id !== action.id);
      let activeId = state.activeId;
      if (activeId === action.id) {
        activeId = tabs[idx]?.id ?? tabs[idx - 1]?.id ?? "";
      }
      return { ...state, tabs, activeId };
    }

    case "selectTab": {
      if (state.activeId === action.id) return state;
      if (!state.tabs.some((t) => t.id === action.id)) return state;
      return { ...state, activeId: action.id };
    }

    case "updateTabUrl": {
      const idx = state.tabs.findIndex((t) => t.id === action.id);
      if (idx < 0 || state.tabs[idx].url === action.url) return state;
      const tabs = state.tabs.slice();
      tabs[idx] = { ...tabs[idx], url: action.url };
      return { ...state, tabs };
    }

    case "updateTabTitle": {
      const idx = state.tabs.findIndex((t) => t.id === action.id);
      if (idx < 0 || state.tabs[idx].title === action.title) return state;
      const tabs = state.tabs.slice();
      tabs[idx] = { ...tabs[idx], title: action.title };
      return { ...state, tabs };
    }

    case "patchTab": {
      const idx = state.tabs.findIndex((t) => t.id === action.id);
      if (idx < 0) return state;
      const tabs = state.tabs.slice();
      tabs[idx] = { ...tabs[idx], ...action.patch };
      return { ...state, tabs };
    }

    case "moveTab": {
      const i = state.tabs.findIndex((t) => t.id === action.id);
      const j = i + action.dir;
      if (i < 0 || j < 0 || j >= state.tabs.length) return state;
      const tabs = state.tabs.slice();
      [tabs[i], tabs[j]] = [tabs[j], tabs[i]];
      return { ...state, tabs };
    }

    case "stepTab": {
      if (state.tabs.length < 2) return state;
      const i = state.tabs.findIndex((t) => t.id === state.activeId);
      const nextIndex = (i + action.dir + state.tabs.length) % state.tabs.length;
      return { ...state, activeId: state.tabs[nextIndex].id };
    }

    default:
      return state;
  }
}

export const openTab = (
  state: BrowserTabsState,
  url?: string,
  opts?: { id?: string; requestId?: string; title?: string; activate?: boolean },
): BrowserTabsState => browserTabsReducer(state, { type: "openTab", url, ...opts });

export const closeTab = (state: BrowserTabsState, id: string): BrowserTabsState =>
  browserTabsReducer(state, { type: "closeTab", id });

export const selectTab = (state: BrowserTabsState, id: string): BrowserTabsState =>
  browserTabsReducer(state, { type: "selectTab", id });

export const updateTabUrl = (state: BrowserTabsState, id: string, url: string): BrowserTabsState =>
  browserTabsReducer(state, { type: "updateTabUrl", id, url });

export const updateTabTitle = (state: BrowserTabsState, id: string, title: string): BrowserTabsState =>
  browserTabsReducer(state, { type: "updateTabTitle", id, title });
