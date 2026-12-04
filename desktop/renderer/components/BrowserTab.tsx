// Browser tab (spec §17.3): <webview> tabs on their own persistent partition. Every webview registers with the main
// process, which exposes it to the agent through the CDP proxy. This component stays mounted while the pane is hidden so
// the agent can keep driving a page.
import { createElement, useCallback, useEffect, useReducer, useRef, useState, type MouseEvent } from "react";
import type { DetectedLocalhostUrl } from "../../main/localhost-ports.ts";
import {
  browserTabsReducer,
  initialBrowserTabsState,
  normalizeBrowserUrl,
  type BrowserTabItem,
} from "../lib/browser-tabs.ts";
import { bridge } from "../lib/rpc.ts";
import { pushClosed } from "../lib/tabs.ts";
import { CookieImportDialog } from "./CookieImport.tsx";

const PARTITION = "persist:browserpanel";

function WebviewTab({
  tab,
  sessionId,
  onPatch,
  onUrl,
  onTitle,
  onGone,
}: {
  tab: BrowserTabItem;
  sessionId?: string;
  onPatch(id: string, patch: Partial<Omit<BrowserTabItem, "id" | "src">>): void;
  onUrl(id: string, url: string): void;
  onTitle(id: string, title: string): void;
  onGone(id: string): void;
}) {
  const ref = useRef<any>(null);
  useEffect(() => {
    const wv = ref.current;
    if (!wv) return;
    const upd = () => {
      const nextUrl = wv.getURL?.();
      const nextTitle = wv.getTitle?.();
      if (typeof nextUrl === "string") onUrl(tab.id, nextUrl);
      if (typeof nextTitle === "string") onTitle(tab.id, nextTitle);
      onPatch(tab.id, {
        canBack: wv.canGoBack?.() ?? false,
        canForward: wv.canGoForward?.() ?? false,
      });
    };
    const ready = () => {
      const id = wv.getWebContentsId();
      void bridge()
        .browser.register(id, tab.requestId, sessionId)
        .then(() => onPatch(tab.id, { wcId: id }))
        .catch(() => {});
      upd();
    };
    const handlers: [string, (e?: any) => void][] = [
      ["dom-ready", ready],
      ["did-navigate", upd],
      ["did-navigate-in-page", upd],
      ["page-title-updated", upd],
      ["did-start-loading", () => onPatch(tab.id, { loading: true })],
      ["did-stop-loading", () => { onPatch(tab.id, { loading: false }); upd(); }],
      ["destroyed", () => onGone(tab.id)],
    ];
    for (const [n, h] of handlers) wv.addEventListener(n, h);
    return () => { for (const [n, h] of handlers) wv.removeEventListener(n, h); };
  }, [tab.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return createElement("webview", { ref, src: tab.src, partition: PARTITION, className: "webview" });
}

export function BrowserTab({
  visible,
  sessionId,
  onWantVisible,
  initialUrl,
}: {
  visible: boolean;
  sessionId?: string;
  onWantVisible(): void;
  initialUrl?: string;
}) {
  const [state, dispatch] = useReducer(browserTabsReducer, initialBrowserTabsState);
  const { tabs, activeId: active } = state;
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  const [address, setAddress] = useState("");
  const [closed, setClosed] = useState<string[]>([]);
  const [shot, setShot] = useState("");
  const [importing, setImporting] = useState(false);
  const [localhostUrls, setLocalhostUrls] = useState<DetectedLocalhostUrl[]>([]);
  const [scanningLocalhost, setScanningLocalhost] = useState(false);

  const open = useCallback((url: string, requestId?: string) => {
    dispatch({ type: "openTab", url, requestId });
  }, []);

  const patch = useCallback((id: string, p: Partial<Omit<BrowserTabItem, "id" | "src">>) => {
    dispatch({ type: "patchTab", id, patch: p });
  }, []);

  const updateUrl = useCallback((id: string, url: string) => {
    dispatch({ type: "updateTabUrl", id, url });
  }, []);

  const updateTitle = useCallback((id: string, title: string) => {
    dispatch({ type: "updateTabTitle", id, title });
  }, []);

  const close = useCallback((id: string) => {
    const gone = tabsRef.current.find((x) => x.id === id);
    if (gone) setClosed((c) => pushClosed(c, gone.url));
    dispatch({ type: "closeTab", id });
  }, []);

  const reopen = () =>
    setClosed((c) => {
      const url = c.at(-1);
      if (url) setTimeout(() => open(url));
      return c.slice(0, -1);
    });

  const refreshLocalhost = useCallback(async () => {
    const api = bridge();
    const detect = api?.detectLocalhostUrls ?? api?.browser?.detectLocalhostUrls;
    if (typeof detect !== "function") return;
    setScanningLocalhost(true);
    try {
      const detected = await detect();
      setLocalhostUrls(Array.isArray(detected) ? detected : []);
    } catch {
      setLocalhostUrls([]);
    } finally {
      setScanningLocalhost(false);
    }
  }, []);

  useEffect(() => {
    const b = bridge().browser;
    const offs = [
      b.onNewTab(({ requestId, url, sessionId: owner }) => {
        if (owner && owner !== sessionId) return;
        onWantVisible();
        open(url, requestId);
      }),
      b.onCloseTab(({ webContentsId }) => {
        const x = tabsRef.current.find((y) => y.wcId === webContentsId);
        if (x) close(x.id);
      }),
      b.onActivateTab(({ webContentsId }) => {
        const x = tabsRef.current.find((y) => y.wcId === webContentsId);
        if (x) dispatch({ type: "selectTab", id: x.id });
      }),
      b.onOpenUrl(({ url }) => open(url)),
    ];
    return () => offs.forEach((o) => o());
  }, [open, close, onWantVisible, sessionId]);

  const cur = tabs.find((t) => t.id === active);
  useEffect(() => {
    if (cur?.wcId) void bridge().browser.register(cur.wcId, undefined, sessionId, true).catch(() => {});
  }, [cur?.wcId, sessionId]);
  useEffect(() => { setAddress(cur?.url ?? ""); }, [cur?.id, cur?.url]);
  useEffect(() => {
    if (visible && !tabs.length) open(initialUrl ?? "about:blank");
  }, [visible, tabs.length, open, initialUrl]);
  useEffect(() => {
    if (visible) void refreshLocalhost();
  }, [visible, refreshLocalhost]);

  const nav = (fn: (w: any) => void) => {
    const w = document.querySelector(`.webview-slot[data-key="${active}"] webview`) as any;
    if (w) fn(w);
  };

  const openLocalhost = (entry: DetectedLocalhostUrl, e: MouseEvent<HTMLButtonElement>) => {
    const openInNewTab = e.ctrlKey || e.metaKey || e.shiftKey || !cur;
    if (openInNewTab) {
      open(entry.url);
      return;
    }
    setAddress(entry.url);
    dispatch({ type: "updateTabUrl", id: cur.id, url: entry.url });
    nav((w) => w.loadURL(entry.url));
  };

  return (
    <div className="browser" style={{ display: visible ? "flex" : "none" }}>
      <div className="tabbar" role="tablist">
        {tabs.map((t) => (
          <div
            key={t.id}
            role="tab"
            aria-selected={t.id === active}
            className={`btab ${t.id === active ? "on" : ""}`}
            onClick={() => dispatch({ type: "selectTab", id: t.id })}
          >
            <span className="btab-title">{t.title || t.url || "New tab"}</span>
            <button
              aria-label="Close tab"
              onClick={(e) => {
                e.stopPropagation();
                close(t.id);
              }}
            >
              ×
            </button>
          </div>
        ))}
        <button className="btab-new" aria-label="New tab" onClick={() => open("about:blank")}>+</button>
        <button aria-label="Reopen closed tab" disabled={!closed.length} onClick={reopen}>Reopen</button>
        <button aria-label="Previous tab" disabled={tabs.length < 2} onClick={() => dispatch({ type: "stepTab", dir: -1 })}>Prev</button>
        <button aria-label="Next tab" disabled={tabs.length < 2} onClick={() => dispatch({ type: "stepTab", dir: 1 })}>Next</button>
        <button aria-label="Move tab left" disabled={tabs.findIndex((t) => t.id === active) < 1} onClick={() => dispatch({ type: "moveTab", id: active, dir: -1 })}>Move left</button>
        <button aria-label="Move tab right" disabled={tabs.findIndex((t) => t.id === active) >= tabs.length - 1} onClick={() => dispatch({ type: "moveTab", id: active, dir: 1 })}>Move right</button>
      </div>
      <div className="addrbar">
        <button disabled={!cur?.canBack} onClick={() => nav((w) => w.goBack())} aria-label="Back">Back</button>
        <button disabled={!cur?.canForward} onClick={() => nav((w) => w.goForward())} aria-label="Forward">Forward</button>
        <button onClick={() => nav((w) => (cur?.loading ? w.stop() : w.reload()))}>{cur?.loading ? "Stop" : "Reload"}</button>
        <input
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              const u = normalizeBrowserUrl(address);
              if (cur) {
                dispatch({ type: "updateTabUrl", id: cur.id, url: u });
                nav((w) => w.loadURL(u));
              } else {
                open(u);
              }
            }
          }}
          aria-label="Address"
          placeholder="Enter a URL or search"
        />
        <button disabled={cur?.wcId == null} onClick={() => cur?.wcId != null && void bridge().browser.screenshot(cur.wcId).then(setShot).catch(() => {})} title="Take a screenshot of this tab">Screenshot</button>
        <button onClick={() => void bridge().browser.clearData()} title="Clear cache and cookies">Clear data</button>
        <button onClick={() => setImporting(true)} title="Copy cookies of chosen sites from Chrome into this pane">Import cookies</button>
      </div>
      <div
        className="localhost-bar"
        aria-label="Detected localhost servers"
        style={{
          display: "flex",
          alignItems: "center",
          gap: "6px",
          padding: "3px 6px",
          borderBottom: "1px solid var(--border)",
          fontSize: "12px",
          overflowX: "auto",
          flexWrap: "nowrap",
        }}
      >
        <span style={{ color: "var(--fg-muted)", whiteSpace: "nowrap", fontWeight: 500 }}>Detected localhost:</span>
        <button
          type="button"
          aria-label="Refresh detected localhost servers"
          disabled={scanningLocalhost}
          onClick={() => void refreshLocalhost()}
          style={{ padding: "1px 6px", fontSize: "11px", whiteSpace: "nowrap" }}
        >
          {scanningLocalhost ? "Scanning..." : "Refresh"}
        </button>
        {localhostUrls.length > 0 ? (
          localhostUrls.map((entry) => (
            <button
              key={entry.port}
              type="button"
              onClick={(e) => openLocalhost(entry, e)}
              title={`Open ${entry.url} (Ctrl/Cmd+click for new tab)`}
              style={{
                padding: "1px 8px",
                fontSize: "11px",
                borderRadius: "999px",
                whiteSpace: "nowrap",
              }}
            >
              localhost:{entry.port}{entry.label ? ` · ${entry.label}` : ""}
            </button>
          ))
        ) : (
          <span style={{ color: "var(--fg-muted)", whiteSpace: "nowrap" }}>
            {scanningLocalhost ? "" : "None detected"}
          </span>
        )}
      </div>
      <div className="webviews">
        {tabs.map((t) => (
          <div key={t.id} className="webview-slot" data-key={t.id} style={{ display: t.id === active ? "flex" : "none" }}>
            <WebviewTab
              tab={t}
              sessionId={sessionId}
              onPatch={patch}
              onUrl={updateUrl}
              onTitle={updateTitle}
              onGone={close}
            />
          </div>
        ))}
        {!tabs.length && <div className="empty">No tabs</div>}
      </div>
      {importing && <CookieImportDialog onClose={() => setImporting(false)} />}
      {shot && (
        <div className="overlay" onClick={() => setShot("")}>
          <div className="dialog wide" role="dialog" aria-label="Screenshot" onClick={(e) => e.stopPropagation()}>
            <img src={shot} alt="Screenshot of the tab" style={{ maxWidth: "100%" }} />
            <div className="dialog-actions">
              <a href={shot} download="screenshot.png">Save</a>
              <button onClick={() => setShot("")}>Close</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
