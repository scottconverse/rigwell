// Preload: one narrow bridge object through contextBridge (spec §14.1). No Node APIs reach the page.
import { contextBridge, ipcRenderer, webFrame, type IpcRendererEvent } from "electron";

type Cb<T> = (payload: T) => void;
const on = <T>(channel: string, cb: Cb<T>) => {
  const h = (_e: IpcRendererEvent, p: T) => cb(p);
  ipcRenderer.on(channel, h);
  return (): void => { ipcRenderer.removeListener(channel, h); };
};

// Boot values from the main process, passed as a process argument so the page can theme itself before it paints.
function readBoot(): unknown {
  const arg = process.argv.find((a) => a.startsWith("--rigwell-boot="));
  if (!arg) return undefined;
  try { return JSON.parse(Buffer.from(arg.slice("--rigwell-boot=".length), "base64").toString("utf8")); } catch { return undefined; }
}

const api = {
  boot: readBoot(),
  platform: process.platform,
  localProfiles: {
    list: (): Promise<{ active: string; profiles: import("../../src/storage/local-profiles.ts").LocalProfile[] }> => ipcRenderer.invoke("localProfiles:list"),
    create: (id: string, name: string, role: string): Promise<unknown> => ipcRenderer.invoke("localProfiles:create", id, name, role),
    update: (id: string, name: string, role: string): Promise<unknown> => ipcRenderer.invoke("localProfiles:update", id, name, role),
    switch: (id: string, confirmed: boolean): Promise<{ restarting: boolean }> => ipcRenderer.invoke("localProfiles:switch", id, confirmed),
  },
  daemon: {
    isIpcAvailable: (): Promise<boolean> => ipcRenderer.invoke("daemon:isIpcAvailable"),
    getTransportMode: (): Promise<string> => ipcRenderer.invoke("daemon:getTransportMode"),
    getPort: (): Promise<number | null> => ipcRenderer.invoke("daemon:getPort"),
    status: (): Promise<{ state: string; error?: string }> => ipcRenderer.invoke("daemon:status"),
    restart: (): Promise<string> => ipcRenderer.invoke("daemon:restart"),
    open: (): Promise<number> => ipcRenderer.invoke("daemon:open"),
    /** Strings only; the main process rejects anything else. */
    sendMessage: (connId: number, message: string): Promise<void> => ipcRenderer.invoke("daemon:sendMessage", connId, message),
    close: (connId: number): Promise<void> => ipcRenderer.invoke("daemon:close", connId),
    onMessage: (cb: Cb<{ connId: number; message: string }>) => on("daemon:message", cb),
    onClosed: (cb: Cb<{ connId: number }>) => on("daemon:closed", cb),
    onStatus: (cb: Cb<{ state: string; error?: string }>) => on("daemon:status", cb),
  },
  view: { set: (sessionId: string | null): Promise<void> => ipcRenderer.invoke("view:set", sessionId) },
  openNewWindow: (route?: string): Promise<{ id: number; route: string }> => ipcRenderer.invoke("window:openNew", route),
  getTileState: (): Promise<import("../main/window-manager.ts").TileState> => ipcRenderer.invoke("window:getTileState"),
  updateTileState: (state: Partial<import("../main/window-manager.ts").TileState>): Promise<import("../main/window-manager.ts").TileState> => ipcRenderer.invoke("window:updateTileState", state),
  remoteView: {
    open: (machine: string, port: number, kind: "browser" | "desktop"): Promise<{ id: string; url?: string }> => ipcRenderer.invoke("remoteView:open", machine, port, kind),
    receive: (id: string): Promise<void> => ipcRenderer.invoke("remoteView:receive", id),
    send: (id: string, data: Uint8Array): Promise<void> => ipcRenderer.invoke("remoteView:send", id, data),
    close: (id: string): Promise<void> => ipcRenderer.invoke("remoteView:close", id),
    onData: (cb: Cb<{ id: string; data?: Uint8Array; closed?: boolean; error?: string }>) => on("remoteView:data", cb),
  },
  settings: {
    get: (): Promise<unknown> => ipcRenderer.invoke("settings:get"),
    update: (patch: unknown): Promise<unknown> => ipcRenderer.invoke("settings:update", patch),
    onChanged: (cb: Cb<unknown>) => on("settings:changed", cb),
  },
  userSettings: {
    get: (): Promise<Record<string, any>> => ipcRenderer.invoke("userSettings:get"),
    update: (patch: unknown): Promise<Record<string, any>> => ipcRenderer.invoke("userSettings:update", patch),
    trustFolder: (folder: string): Promise<Record<string, any>> => ipcRenderer.invoke("userSettings:trustFolder", folder),
  },
  profiles: {
    list: (folder: string): Promise<{ repoRoot: string | null; profiles: any[] }> => ipcRenderer.invoke("profiles:list", folder),
    save: (folder: string, profile: unknown): Promise<string> => ipcRenderer.invoke("profiles:save", folder, profile),
    remove: (folder: string, id: string): Promise<void> => ipcRenderer.invoke("profiles:delete", folder, id),
  },
  skills: { list: (cwd: string): Promise<any[]> => ipcRenderer.invoke("skills:list", cwd) },
  dialog: {
    saveEvalExport: (format: "csv" | "jsonl", content: string): Promise<string | null> => ipcRenderer.invoke("dialog:saveEvalExport", format, content),
    saveAnalyticsExport: (content: string): Promise<string | null> => ipcRenderer.invoke("dialog:saveAnalyticsExport", content),
    saveSessionExport: (format: "html" | "markdown", content: string): Promise<string | null> => ipcRenderer.invoke("dialog:saveSessionExport", format, content),
    pickFolder: (): Promise<string | null> => ipcRenderer.invoke("dialog:pickFolder"),
    pickFile: (filters?: { name: string; extensions: string[] }[]): Promise<string | null> => ipcRenderer.invoke("dialog:pickFile", filters),
  },
  shell: {
    openExternal: (url: string): Promise<void> => ipcRenderer.invoke("shell:openExternal", url),
    openPath: (p: string): Promise<string> => ipcRenderer.invoke("shell:openPath", p),
  },
  app: { info: (): Promise<any> => ipcRenderer.invoke("app:info"), testSound: (kind: "awaiting" | "completion"): Promise<boolean> => ipcRenderer.invoke("alerts:test", kind) },
  updates: {
    state: (): Promise<import("../main/update-state.ts").UpdateState> => ipcRenderer.invoke("updates:state"),
    check: (): Promise<import("../main/update-state.ts").UpdateState & { check?: import("../main/update-feed.ts").UpdateCheck["status"]; checkMessage?: string }> => ipcRenderer.invoke("updates:check"),
    download: (): Promise<import("../main/update-state.ts").UpdateState> => ipcRenderer.invoke("updates:download"),
    install: (): Promise<import("../main/update-state.ts").UpdateState> => ipcRenderer.invoke("updates:install"),
    onState: (cb: Cb<import("../main/update-state.ts").UpdateState>) => on("updates:state", cb),
  },
  clipboard: { writeText: (text: string): Promise<void> => ipcRenderer.invoke("clipboard:writeText", text) },
  diagnostics: { rendererCrash: (value: { kind: string; detail: string }): Promise<boolean> => ipcRenderer.invoke("diagnostics:rendererCrash", value) },
  audio: { onPlay: (cb: Cb<{ kind: string; url?: string; volume: number }>) => on("audio:play", cb) },
  nav: { onGo: (cb: Cb<string>) => on("nav:go", cb) },
  deeplink: { claim: (state: string): Promise<void> => ipcRenderer.invoke("deeplink:claim", state), onMcpCallback: (cb: Cb<{ code: string; state: string }>) => on("deeplink:mcp-callback", cb) },
  org: { managed: (): Promise<{ managed: boolean; keys: string[]; maxAutonomyLevel?: string }> => ipcRenderer.invoke("org:managed") },
  dictation: {
    status: (): Promise<{ ready: boolean; remote: boolean; detected: string[]; message: string; canDownload?: boolean }> => ipcRenderer.invoke("dictation:status"),
    /** Explicit "Download now": fetches and verifies the built-in Whistle files, then returns the new status. */
    download: (): Promise<{ ready: boolean; remote: boolean; detected: string[]; message: string; canDownload?: boolean }> => ipcRenderer.invoke("dictation:download"),
    /** WAV bytes (16 kHz mono) in; the transcript, or an error message, out. */
    transcribe: (audio: Uint8Array): Promise<{ text?: string; error?: string; code?: string }> => ipcRenderer.invoke("dictation:transcribe", audio),
  },
  cookies: {
    profiles: (): Promise<{ key: string; browser: string; name: string; dir: string }[]> => ipcRenderer.invoke("cookies:profiles"),
    domains: (key: string): Promise<{ domain: string; count: number }[]> => ipcRenderer.invoke("cookies:domains", key),
    import: (key: string, domains: string[]): Promise<{ imported: number; skipped: number; keySource: string }> => ipcRenderer.invoke("cookies:import", key, domains),
  },
  zoom: { get: () => webFrame.getZoomLevel(), set: (l: number) => webFrame.setZoomLevel(l) },
  detectLocalhostUrls: (): Promise<import("../main/localhost-ports.ts").DetectedLocalhostUrl[]> => ipcRenderer.invoke("browser:detectLocalhostUrls"),
  browser: {
    cdpUrl: (sessionId?: string): Promise<string | null> => ipcRenderer.invoke("browser:cdpUrl", sessionId),
    register: (webContentsId: number, requestId?: string, sessionId?: string, active?: boolean): Promise<boolean> => ipcRenderer.invoke("browser:register", webContentsId, requestId, sessionId, active),
    clearData: (): Promise<void> => ipcRenderer.invoke("browser:clearData"),
    screenshot: (webContentsId: number): Promise<string> => ipcRenderer.invoke("browser:screenshot", webContentsId),
    detectLocalhostUrls: (): Promise<import("../main/localhost-ports.ts").DetectedLocalhostUrl[]> => ipcRenderer.invoke("browser:detectLocalhostUrls"),
    onNewTab: (cb: Cb<{ requestId: string; url: string; sessionId?: string }>) => on("browser:new-tab", cb),
    onCloseTab: (cb: Cb<{ webContentsId: number }>) => on("browser:close-tab", cb),
    onActivateTab: (cb: Cb<{ webContentsId: number }>) => on("browser:activate-tab", cb),
    onOpenUrl: (cb: Cb<{ url: string }>) => on("browser:open-url", cb),
  },
};

contextBridge.exposeInMainWorld("rigwell", api);
export type RigwellBridge = typeof api;
