// One session view: a daemon connection, the transcript, pending prompts and side-chat entries.
import { DaemonConn, RpcFailure, bridge } from "./rpc.ts";
import { AUTO, normalizeModel, type ModelRow } from "./models.ts";
import { actionCall } from "./sessions.ts";
import { fromMessages, reduce, stampNew, type Item } from "./transcript.ts";
import { nextHandoff, type HandoffState } from "./handoff.ts";
import { mergeQueued, type QueuedMessage, type QueuePlacement, type ServerQueuedMessage } from "./queued.ts";
import { cutAtPrompt, type RewindResult } from "./message-actions.ts";

export class Store<S> {
  protected state: S;
  private subs = new Set<() => void>();
  constructor(initial: S) { this.state = initial; }
  subscribe = (cb: () => void) => { this.subs.add(cb); return () => { this.subs.delete(cb); }; };
  getSnapshot = () => this.state;
  protected set(patch: Partial<S>) { this.state = { ...this.state, ...patch }; for (const s of [...this.subs]) s(); }
}

export interface Prompt {
  requestId: string; method: "request_permission" | "ask_user" | "pick_options"; params: any; resolve(result: unknown): void;
  /** Re-shown after load_session: answered with answer_request, and left open in the harness when the view closes. */
  reshown?: boolean;
}

/** rigwell.request_trust questions. They arrive while a session is being created or resumed, before any session view exists, so the app shows them. */
export interface TrustAsk { id: string; cwd: string; unlocks: string[]; resolve(result: { trust: boolean }): void }
class TrustAsks extends Store<{ asks: TrustAsk[] }> {
  constructor() { super({ asks: [] }); }
  add(a: TrustAsk) { this.set({ asks: [...this.state.asks, a] }); }
  answer(id: string, trust: boolean) {
    const a = this.state.asks.find((x) => x.id === id);
    if (!a) return;
    this.set({ asks: this.state.asks.filter((x) => x !== a) });
    a.resolve({ trust });
  }
}
export const trustAsks = new TrustAsks();
export interface SideEntry { id: string; question: string; answer: string; status: "pending" | "streaming" | "complete" | "error"; createdAt: number; forkId?: string; promotedTo?: string }

export interface SessionState {
  machine?: string;
  phase: "connecting" | "ready" | "disconnected" | "error";
  error?: string;
  sessionId?: string;
  cwd: string;
  title: string;
  items: Item[];
  /** Messages sent during a turn that the agent has not taken yet. */
  queued: QueuedMessage[];
  working: string;
  /** llama-server prompt reading, 0-100; shown in the working status line. */
  promptProgress?: number;
  settings: { modelId?: string; reasoningEffort?: string; interactionMode?: string; autonomyLevel?: string; tags?: { name: string }[] };
  models: ModelRow[];
  tokens: { input: number; output: number };
  prompts: Prompt[];
  sideChat: SideEntry[];
  /** Side chat may edit files ("unless the user turns writes on", spec 17.4). */
  sideWrites: boolean;
  pinned: boolean;
  archived: boolean;
}

const empty = (cwd: string): SessionState => ({
  phase: "connecting", cwd, title: "New Session", items: [], queued: [], working: "idle", settings: {}, models: [], tokens: { input: 0, output: 0 }, prompts: [], sideChat: [], sideWrites: false, pinned: false, archived: false,
});

/** Keeps a selected model visible as disabled when it disappeared from the refreshed list, so the picker can explain it. */
function withUnavailableCurrent(rows: ModelRow[], current?: string): ModelRow[] {
  if (!rows.length || !current || current === AUTO || rows.some((m) => m.id === current)) return rows;
  return [...rows, { id: current, displayName: current, unavailable: true, disabledReason: "No longer configured" }];
}

export type CreateOptions = {
  machine?: string;
  cwd: string; title?: string; modelId?: string; autonomyLevel?: string; interactionMode?: string; reasoningEffort?: string;
  /** Run the session in its own git worktree (spec §18.1). */
  worktree?: boolean | { enabled: true; lifecycle?: "ephemeral" | "persistent"; setupProfile?: string };
  /** Start from an approved spec handoff (the id of the spec_handoff notification). */
  specHandoffId?: string;
};

export type SetupOptions = CreateOptions & { templateId?: string; templateParameters?: Record<string, string> };

export class SessionController extends Store<SessionState> {
  conn?: DaemonConn;
  private terminalListeners = new Set<(n: any) => void>();
  private agentListeners = new Set<(n: any) => void>();
  private handoff: HandoffState = {};
  private handoffListeners = new Set<(specHandoffId: string) => void>();
  /** Sent from this view; the service has not answered yet. */
  private unacknowledged = new Map<string, string>();
  /** The text this view showed for a message, with its attachment names. */
  private shownText = new Map<string, string>();
  private serverQueued: ServerQueuedMessage[] = [];
  private modelsRefresh?: Promise<void>;

  constructor(cwd: string) { super(empty(cwd)); }

  /** Starts a new session. */
  static async create(o: CreateOptions): Promise<SessionController> {
    const c = new SessionController(o.cwd);
    await c.connect((conn) => conn.request("initialize_session", { ...o }));
    return c;
  }

  /** "Create by chatting" (docs/automations.md): a session whose agent interviews the user and proposes an automation. */
  static async createSetup(o: SetupOptions): Promise<SessionController> {
    const c = new SessionController(o.cwd);
    c.set({ title: "Automation setup" });
    await c.connect((conn) => conn.request("start_automation_setup", { ...o }));
    return c;
  }

  /** Reattaches to a stored session (after a reload or a daemon restart). */
  static async resume(sessionId: string, cwd: string, info?: { title?: string; pinned?: boolean; archived?: boolean; machine?: string }): Promise<SessionController> {
    const c = new SessionController(cwd);
    c.set({ sessionId, ...(info?.title ? { title: info.title } : {}), pinned: info?.pinned === true, archived: info?.archived === true });
    await c.connect((conn) => conn.request("load_session", { sessionId, cwd, ...(info?.machine ? { machine: info.machine } : {}) }));
    return c;
  }

  private async connect(init: (c: DaemonConn) => Promise<any>) {
    try {
      const conn = await DaemonConn.open();
      this.conn = conn;
      conn.onNotification = (m, p) => this.onNotification(m, p);
      conn.onRequest = (m, p) => this.onRequest(m, p);
      conn.onClose = () => {
        this.resolveAllPrompts(false);
        this.unacknowledged.clear(); this.shownText.clear(); this.serverQueued = [];
        this.set({ phase: this.state.phase === "error" ? "error" : "disconnected", working: "idle", queued: [] });
      };
      const r = await init(conn);
      const models = withUnavailableCurrent((r.availableModels ?? []).map(normalizeModel), r.settings?.modelId);
      const items = fromMessages(r.session?.messages ?? [], r.messageTimes);
      this.serverQueued = r.queuedMessages ?? [];
      this.set({
        phase: "ready", sessionId: r.sessionId, machine: r.machine, cwd: r.cwd ?? this.state.cwd, items,
        queued: mergeQueued(items, this.serverQueued, this.unacknowledged, this.shownText),
        settings: r.settings ?? {}, models, working: r.workingState ?? "idle",
        title: this.state.title,
      });
      this.reshowPending(conn, r);
      void bridge().view.set(r.sessionId);
      void this.refreshSideChat();
    } catch (e) {
      this.set({ phase: "error", error: (e as Error).message });
      throw e;
    }
  }

  private onNotification(method: string, p: Record<string, any>) {
    if (method !== "session_notification") return;
    const n = p.notification ?? {};
    if (typeof n.type === "string" && (n.type.startsWith("mission_") || n.type === "workstream_agent_status" || n.type === "workstream_updated")) for (const l of this.agentListeners) l(n);
    switch (n.type) {
      case "workstream_prompt_resolved": {
        const prompt = this.state.prompts.find((x) => x.requestId === n.requestId && x.params.workstreamId === n.workstreamId);
        if (prompt) this.answer(prompt.requestId, n.answer);
        return;
      }
      case "workstream_member_notification": {
        const inner = n.notification ?? {};
        if (inner.type === "permission_resolved" || inner.type === "agent_turn_completed") {
          const prompts = this.state.prompts.filter((x) => x.params.agentId === n.agentId && (inner.type === "agent_turn_completed" || x.requestId === inner.requestId));
          for (const prompt of prompts) this.answer(prompt.requestId, prompt.method === "request_permission" ? { selectedOption: "cancel" } : { cancelled: true, answers: [] });
        }
        return;
      }
      case "queued_messages_changed": {
        this.serverQueued = n.queuedMessages ?? [];
        const items = n.delivered ? this.addDelivered(n.delivered) : this.state.items;
        this.set({ items, queued: mergeQueued(items, this.serverQueued, this.unacknowledged, this.shownText) });
        return;
      }
      case "create_message":
        if (n.message?.role === "user") {
          const items = this.addDelivered(n.message);
          this.set({ items, queued: mergeQueued(items, this.serverQueued, this.unacknowledged, this.shownText) });
          return;
        }
        break;
      case "daemon.terminal_data": case "daemon.terminal_exit": for (const l of this.terminalListeners) l(n); return;
      case "daemon.side_chat_entry": this.upsertSide(n.entry); return;
      case "prompt_progress": this.set({ promptProgress: typeof n.percent === "number" ? n.percent : 0 }); return;
      case "assistant_text_delta": case "thinking_text_delta":
        // The reply started: prompt reading is over.
        if (this.state.promptProgress !== undefined) this.set({ promptProgress: undefined });
        break;
      case "llm_retry": if (this.state.promptProgress !== undefined) this.set({ promptProgress: undefined }); break;
      case "agent_working_state_changed": this.set({ working: n.newState, ...(n.newState === "idle" ? { promptProgress: undefined } : {}) }); return;
      case "settings_updated": {
        const settings = n.settings ?? {};
        this.set({ settings });
        const id = settings.modelId;
        if (id && id !== AUTO && !this.state.models.some((m) => m.id === id)) void this.refreshModels();
        return;
      }
      case "session_title_updated": if (typeof n.title === "string" && n.title) this.set({ title: n.title }); return;
      case "session_token_usage_changed": this.set({ tokens: { input: n.tokenUsage?.inputTokens ?? 0, output: n.tokenUsage?.outputTokens ?? 0 } }); return;
      case "permission_resolved": this.set({ prompts: this.state.prompts.filter((x) => x.requestId !== n.requestId) }); return;
      case "spec_handoff":
        this.followHandoff(n); return;
      case "agent_turn_completed":
        this.followHandoff(n);
        this.resolveAllPrompts();
        this.set({ items: stampNew(this.state.items, reduce(this.state.items, n), Date.now()), working: "idle", promptProgress: undefined });
        return;
    }
    const items = stampNew(this.state.items, reduce(this.state.items, n), Date.now());
    if (items !== this.state.items) this.set({ items });
  }

  /** Adds a delivered user message once. This view keeps the text it showed, with attachment names. */
  private addDelivered(message: any): Item[] {
    const next = stampNew(this.state.items, reduce(this.state.items, { type: "create_message", message }), Date.now());
    const shown = this.shownText.get(message.id);
    this.shownText.delete(message.id);
    if (shown === undefined) return next;
    return next.map((item) => item.kind === "user" && item.id === `${message.id}:0` ? { ...item, text: shown } : item);
  }

  /** An approved spec handoff: once the notification and the ending turn were both seen, the new session is opened by the listener. */
  private followHandoff(n: Record<string, any>) {
    const r = nextHandoff(this.handoff, n);
    this.handoff = r.state;
    if (r.start) for (const l of [...this.handoffListeners]) l(r.start);
  }
  onHandoff(cb: (specHandoffId: string) => void) { this.handoffListeners.add(cb); return () => { this.handoffListeners.delete(cb); }; }

  /** Prompts a reattached session still waits on (load_session pendingPermissions / pendingAskUserRequests). */
  private reshowPending(conn: DaemonConn, r: any) {
    const add = (method: Prompt["method"], list: any[]) => {
      for (const params of list ?? []) {
        const requestId = typeof params?.requestId === "string" ? params.requestId : "";
        if (!requestId || this.state.prompts.some((x) => x.requestId === requestId)) continue;
        const resolve = (answer: unknown) => { void conn.request("answer_request", { requestId, answer }).catch(() => {}); };
        this.set({ prompts: [...this.state.prompts, { requestId, method, params, resolve, reshown: true }] });
      }
    };
    add("request_permission", r.pendingPermissions);
    add("ask_user", r.pendingAskUserRequests);
  }

  private onRequest(method: string, params: any): Promise<unknown> {
    if (method === "request_trust") {
      return new Promise((resolve) => trustAsks.add({ id: crypto.randomUUID(), cwd: String(params.cwd ?? this.state.cwd), unlocks: Array.isArray(params.unlocks) ? params.unlocks.map(String) : [], resolve }));
    }
    if (method !== "request_permission" && method !== "ask_user" && method !== "pick_options") return Promise.reject(new Error(`Method not found: ${method}`));
    return new Promise((resolve) => {
      const requestId = String(params.requestId ?? crypto.randomUUID());
      this.set({ prompts: [...this.state.prompts, { requestId, method, params, resolve }] });
    });
  }

  /** `cancelReshown` false (the view closes): prompts shown again after a reload stay open in the harness for the next load_session. */
  private resolveAllPrompts(cancelReshown = true) {
    for (const p of this.state.prompts) if (!p.params.workstreamId && (cancelReshown || !p.reshown)) p.resolve(p.method === "request_permission" ? { selectedOption: "cancel" } : p.method === "ask_user" ? { cancelled: true, answers: [] } : { cancelled: true, selectedIds: [] });
    if (this.state.prompts.length) this.set({ prompts: this.state.prompts.filter((p) => p.params.workstreamId) });
  }

  answer(requestId: string, result: unknown) {
    const p = this.state.prompts.find((x) => x.requestId === requestId);
    if (!p) return;
    p.resolve(result);
    this.set({ prompts: this.state.prompts.filter((x) => x !== p) });
  }

  // ---- actions

  /** During a turn the message waits: `end_of_turn` adds it to the end, `end_of_loop` delivers it after the current tool step. */
  async send(text: string, attach: { images?: { mediaType: string; data: string }[]; files?: { name: string; mediaType: string; data: string }[] } = {}, placement: QueuePlacement = "end_of_turn") {
    if (!this.conn || !text.trim()) return;
    const names = [...(attach.images ?? []).map((_, i) => `image ${i + 1}`), ...(attach.files ?? []).map((f) => f.name)];
    const shown = names.length ? `${text}\n[Attached: ${names.join(", ")}]` : text;
    if (this.attaching) await Promise.race([this.attaching, new Promise((r) => setTimeout(r, 3000))]);
    const messageId = crypto.randomUUID();
    const waits = this.state.working !== "idle";
    if (waits) {
      this.unacknowledged.set(messageId, shown);
      this.shownText.set(messageId, shown);
      this.set({ queued: mergeQueued(this.state.items, this.serverQueued, this.unacknowledged, this.shownText) });
    } else {
      this.set({ items: [...this.state.items, { kind: "user", id: `${messageId}:0`, text: shown }], working: "thinking" });
    }
    if (this.state.title === "New Session") this.set({ title: text.split("\n")[0].slice(0, 60) });
    try {
      await this.conn.request("add_user_message", { text, messageId, ...(waits ? { queuePlacement: placement } : {}), ...(attach.images?.length ? { images: attach.images } : {}), ...(attach.files?.length ? { files: attach.files } : {}) });
      this.unacknowledged.delete(messageId);
      if (waits) this.set({ queued: mergeQueued(this.state.items, this.serverQueued, this.unacknowledged, this.shownText) });
    } catch (e) {
      this.unacknowledged.delete(messageId);
      this.shownText.delete(messageId);
      const items: Item[] = [...this.state.items, { kind: "info", id: `e-${Date.now()}`, text: (e as Error).message, level: "error" }];
      this.set({ items, queued: mergeQueued(items, this.serverQueued, this.unacknowledged, this.shownText), ...(waits ? {} : { working: "idle" }) });
    }
  }
  interrupt() { void this.conn?.request("interrupt_session").catch(() => {}); }
  async updateSettings(patch: Record<string, unknown>) { await this.conn?.request("update_session_settings", patch); }

  /** Re-reads available models, including disabled custom models with their reason, and marks a removed selection unavailable. */
  refreshModels(): Promise<void> {
    if (this.modelsRefresh) return this.modelsRefresh;
    this.modelsRefresh = (async () => {
      if (!this.conn || this.state.phase !== "ready") return;
      try {
        const r = await this.request<{ models?: any[] }>("list_models", { includeDisabled: true });
        const rows: ModelRow[] = withUnavailableCurrent((r.models ?? []).map(normalizeModel), this.state.settings.modelId);
        this.set({ models: rows });
      } catch { /* keep the last known model list */ }
    })().finally(() => { this.modelsRefresh = undefined; });
    return this.modelsRefresh;
  }

  /** Edit: takes a waiting message off the list; its text goes back to the message box. */
  async removeQueued(messageId: string): Promise<{ text: string; hasAttachments: boolean }> {
    const r = await this.request<{ text: string; hasAttachments?: boolean }>("remove_queued_message", { messageId });
    this.unacknowledged.delete(messageId);
    this.shownText.delete(messageId);
    this.serverQueued = this.serverQueued.filter((m) => m.messageId !== messageId);
    this.set({ queued: mergeQueued(this.state.items, this.serverQueued, this.unacknowledged, this.shownText) });
    return { text: r.text, hasAttachments: r.hasAttachments === true };
  }

  /** Rewind to one of the user's messages: it and everything after it leave the conversation (service `rewind_session`). */
  async rewind(messageId: string, restoreFiles: boolean): Promise<RewindResult> {
    // Inclusive: the service removes the chosen message too, so a reload shows the same conversation the view does.
    const r = await this.request<RewindResult>("rewind_session", { messageId, restoreFiles, inclusive: true });
    const items = cutAtPrompt(this.state.items, messageId);
    this.set({ items, queued: mergeQueued(items, this.serverQueued, this.unacknowledged, this.shownText) });
    return r;
  }

  /** A new session with a copy of this whole conversation (service `fork_session`). */
  async fork(title?: string): Promise<string> {
    const r = await this.request<{ newSessionId: string }>("fork_session", title ? { title } : {});
    return r.newSessionId;
  }

  /** Steer now: the agent gets this waiting message after its current tool step (same as Ctrl+Enter). */
  async steerQueued(messageId: string): Promise<void> {
    await this.request("steer_queued_message", { messageId });
    this.serverQueued = this.serverQueued.map((m) => m.messageId === messageId ? { ...m, steer: true } : m);
    this.set({ queued: mergeQueued(this.state.items, this.serverQueued, this.unacknowledged, this.shownText) });
  }

  // ---- header menu (spec §14.3): rename, pin, archive
  async rename(title: string) { const c = actionCall("rename", {}, title); await this.request(c.method, c.params); this.set({ title: String(c.params.title) }); }
  async setPinned(pinned: boolean) { await this.request("pin_session", { pinned }); this.set({ pinned }); }
  async setArchived(archived: boolean) { await this.request("archive_session", { archived }); this.set({ archived }); }

  // ---- missions (spec §15.1): the mode chip's Mission entry
  async enterMission(continueAnyway = false): Promise<{ entered: boolean; readiness?: any; modelSwitched?: string }> {
    const r = await this.request("enter_mission_mode", continueAnyway ? { continue: true } : {});
    if (r.entered && !this.state.machine) {
      // Worker and validator models from the Missions settings page become this session's missionSettings.
      try {
        const m = (await bridge().userSettings.get()).missions ?? {};
        const ms: Record<string, unknown> = {};
        for (const k of ["machine", "workerWorkingDirectory", "workerModel", "workerReasoningEffort", "validationWorkerModel", "validationWorkerReasoningEffort", "skipScrutiny", "skipUserTesting", "maxParallelWorkers"]) if (m[k] !== undefined) ms[k] = m[k];
        if (Object.keys(ms).length) await this.request("update_session_settings", { missionSettings: ms });
      } catch { /* the defaults stay */ }
    }
    return r;
  }
  request<T = any>(method: string, params: Record<string, unknown> = {}) { if (!this.conn) return Promise.reject(new RpcFailure(-32005, "not connected")); return this.conn.request<T>(method, params); }

  onTerminal(cb: (n: any) => void) { this.terminalListeners.add(cb); return () => { this.terminalListeners.delete(cb); }; }
  /** Workstream and mission changes for the Agents tab. */
  onAgentEvent(cb: (n: any) => void) { this.agentListeners.add(cb); return () => { this.agentListeners.delete(cb); }; }

  // ---- side chat
  private upsertSide(e: SideEntry) {
    const list = this.state.sideChat.slice();
    const i = list.findIndex((x) => x.id === e.id);
    if (i >= 0) list[i] = e; else list.push(e);
    this.set({ sideChat: list });
  }
  async refreshSideChat() { try { const r = await this.request("daemon.side_chat_list"); this.set({ sideChat: r.entries, sideWrites: r.writes === true }); } catch {} }
  async setSideWrites(enabled: boolean) { const r = await this.request("daemon.side_chat_set_writes", { enabled }); this.set({ sideWrites: r.writes === true }); }
  /** Promote: the side chat becomes a normal session in this project (spec 17.4). Returns the new session id. */
  async promoteSide(entryId: string): Promise<string> { const r = await this.request("daemon.side_chat_promote", { entryId }); void this.refreshSideChat(); return String(r.sessionId); }
  async askSide(question: string) { const r = await this.request("daemon.side_chat_ask", { question }); this.upsertSide(r.entry); }

  private attaching?: Promise<void>;
  /** Registers the browser pane with the daemon. `send` waits for this (briefly), so a Browser tool call never beats the attach. */
  attachBrowser(): Promise<void> {
    if (this.state.machine) return Promise.resolve();
    return (this.attaching ??= (async () => {
      const url = await bridge().browser.cdpUrl(this.state.sessionId);
      if (url) await this.request("daemon.browser_attach", { cdpUrl: url }).catch(() => {});
    })());
  }

  close() { this.resolveAllPrompts(false); void bridge().view.set(null); this.conn?.close(); }
}
