import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { app, useApp, useStore } from "../lib/app-model.ts";
import { SessionController } from "../lib/session.ts";
import { bridge } from "../lib/rpc.ts";
import { copyText } from "../lib/clipboard.ts";
import { readinessText } from "../lib/missions.ts";
import { MissionReadiness } from "./MissionReadiness.tsx";
import { Composer } from "./Composer.tsx";
import { toParams, type Attachment } from "../lib/attachments.ts";
import type { QueuedMessage } from "../lib/queued.ts";
import { EditMessageDialog, Dialog, RewindDialog, TextDialog } from "./Dialogs.tsx";
import { messageIdOfItem, rewindSummary } from "../lib/message-actions.ts";
import type { Item } from "../lib/transcript.ts";
import { Prompts } from "./Prompts.tsx";
import { SidePane, type PaneTab } from "./SidePane.tsx";
import { Transcript } from "./Transcript.tsx";
import { ICONS24, NavIcon } from "./NavIcon.tsx";

/** Controllers for sessions created in this window, so Home can hand one over without reconnecting. */
export const live = new Map<string, SessionController>();
/** Sessions started from Home with the Mission mode chip: enter mission mode once the session is on screen (spec §15.1). */
export const pendingMission = new Set<string>();
/** The first message of a mission session, sent only after mission mode is entered (so request 1 has mission tools). */
export const pendingMissionSend = new Map<string, { text: string; atts?: Attachment[] }>();
/** Text to put in the message box when a freshly opened session (a fork) is ready. */
const pendingRestore = new Map<string, string>();
type UserItem = Extract<Item, { kind: "user" }>;

const PANE_KEYS: { test(e: KeyboardEvent): boolean; tab: PaneTab; id: string }[] = [
  { id: "files", tab: "files", test: (e) => e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "p" },
  { id: "terminal", tab: "terminal", test: (e) => e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "j" },
  { id: "browser", tab: "browser", test: (e) => e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "b" },
  { id: "sidechat", tab: "side", test: (e) => e.ctrlKey && e.altKey && e.key.toLowerCase() === "s" },
];

function useController(sessionId: string): { ctl?: SessionController; error?: string } {
  const a = useApp();
  const [ctl, setCtl] = useState<SessionController | undefined>(live.get(sessionId));
  const [error, setError] = useState<string>();
  const trying = useRef(false);

  useEffect(() => { setCtl(live.get(sessionId)); setError(undefined); }, [sessionId]);

  const row = a.sessions.find((s) => s.id === sessionId);
  const cwd = row?.cwd;
  const phase = useSyncExternalStore(ctl?.subscribe ?? noopSubscribe, () => ctl?.getSnapshot().phase);
  const down = phase === "disconnected";
  useEffect(() => {
    if ((ctl && !down) || trying.current || a.daemon.state !== "running" || !cwd) return;
    trying.current = true;
    SessionController.resume(sessionId, cwd, { title: row?.title, pinned: row?.pinned, archived: row?.archivedAt != null, machine: row?.machine }).then((c) => { live.set(sessionId, c); setCtl(c); setError(undefined); }, (e) => setError((e as Error).message)).finally(() => { trying.current = false; });
  }, [ctl, down, a.daemon.state, cwd, sessionId]);
  useEffect(() => { if (!cwd && a.daemon.state === "running" && !ctl) void app.refresh(); }, [cwd, a.daemon.state, ctl]);
  return { ctl, error };
}
const noopSubscribe = () => () => {};

export function SessionScreen({ sessionId, onSplit }: { sessionId: string; onSplit?: () => void }) {
  const { ctl, error } = useController(sessionId);
  if (!ctl) return <div className="center-note">{error ? `Could not open this session: ${error}` : "Opening session"}</div>;
  return <Loaded key={ctl.getSnapshot().sessionId ?? sessionId} ctl={ctl} onSplit={onSplit} />;
}

function Loaded({ ctl, onSplit }: { ctl: SessionController; onSplit?: () => void }) {
  const state = useStore(ctl);
  const a = useApp();
  const [paneOpen, setPaneOpen] = useState(false);
  const [tab, setTab] = useState<PaneTab>("files");
  const [mounted, setMounted] = useState<Set<PaneTab>>(new Set(["browser"])); // the browser stays mounted so the agent can drive it
  const [maximized, setMaximized] = useState(false);
  const [prefill, setPrefill] = useState<string>();
  const [readinessDraft, setReadinessDraft] = useState<string>();
  /** A first mission message that was not sent: it goes back into the composer, with its attachments. */
  const [restore, setRestore] = useState<{ text: string; attachments?: Attachment[]; nonce: number; prepend?: boolean }>();
  const attempted = useRef(false);
  const [menu, setMenu] = useState(false);
  const [toast, setToast] = useState("");
  const [dialog, setDialog] = useState<null | "rename" | "delete" | { readiness: string }>(null);
  const [msgDialog, setMsgDialog] = useState<null | { kind: "edit" | "rewind"; item: UserItem }>(null);
  const off = a.settings?.disabledShortcuts ?? [];

  const sid = state.sessionId;
  /** Takes the stored first mission message out of the send queue and puts it back in the composer. */
  const restoreFirstMessage = useCallback(() => {
    if (!sid) return;
    const p = pendingMissionSend.get(sid);
    if (!p) return;
    pendingMissionSend.delete(sid);
    setRestore({ text: p.text, attachments: p.atts, nonce: Date.now() });
  }, [sid]);

  const note = useCallback((text: string) => { setToast(text); setTimeout(() => setToast(""), 4000); }, []);

  /** Edit: the waiting message leaves the list and its text goes back into the message box. */
  const editQueued = useCallback(async (m: QueuedMessage) => {
    try {
      const r = await ctl.removeQueued(m.messageId);
      setRestore({ text: r.text, nonce: Date.now(), prepend: true });
      if (r.hasAttachments) note("Attachments were dropped; attach them again");
    } catch (e) { note((e as Error).message); }
  }, [ctl, note]);
  /** Delete: the message leaves the list and the agent never sees it. */
  const deleteQueued = useCallback(async (m: QueuedMessage) => {
    try { await ctl.removeQueued(m.messageId); } catch (e) { note((e as Error).message); }
  }, [ctl, note]);
  /** Steer now: the agent gets it after its current tool step, same as Ctrl+Enter. */
  const steerQueued = useCallback(async (m: QueuedMessage) => {
    try { await ctl.steerQueued(m.messageId); } catch (e) { note((e as Error).message); }
  }, [ctl, note]);

  /** Rewind to a sent message: it and everything after it go; its text goes back into the message box. */
  const rewindTo = useCallback(async (item: UserItem, restoreFiles: boolean) => {
    setMsgDialog(null);
    try {
      const r = await ctl.rewind(messageIdOfItem(item.id), restoreFiles);
      setRestore({ text: item.text, nonce: Date.now() });
      note(rewindSummary(r));
    } catch (e) { note((e as Error).message); }
  }, [ctl, note]);
  /** Edit a sent message: rewind to it, then send the new text. On failure the text stays in the message box. */
  const sendEdited = useCallback(async (item: UserItem, text: string, restoreFiles: boolean) => {
    setMsgDialog(null);
    try {
      await ctl.rewind(messageIdOfItem(item.id), restoreFiles);
      await ctl.send(text);
    } catch (e) {
      setRestore({ text, nonce: Date.now() });
      note((e as Error).message);
    }
  }, [ctl, note]);
  /** Fork: a new session with the whole conversation, or (with a message) only the part before it. */
  const forkSession = useCallback(async (item?: UserItem) => {
    setMenu(false);
    if (item) setMsgDialog(null);
    let newId = "";
    try {
      newId = await ctl.fork();
      const next = await SessionController.resume(newId, ctl.getSnapshot().cwd, { title: `${ctl.getSnapshot().title} (fork)` });
      live.set(newId, next);
      if (item) {
        try { await next.rewind(messageIdOfItem(item.id), false); }
        catch (e) { note(`Forked, but could not trim the conversation: ${(e as Error).message}`); }
        pendingRestore.set(newId, item.text);
      }
      void app.refresh();
      window.location.hash = `/sessions/${newId}`;
    } catch (e) { note(`Could not fork the session: ${(e as Error).message}`); }
  }, [ctl, note]);

  /** Mode chip: Mission. The readiness check runs first; a folder that is not ready asks before going on (spec §15.7). */
  const enterMission = useCallback(async (anyway = false) => {
    try {
      const r = await ctl.enterMission(anyway);
      if (!r.entered) setDialog({ readiness: readinessText(r.readiness) }); else {
        setDialog(null);
        setToast(r.modelSwitched ? "Mission mode on; switched to the orchestrator model" : "Mission mode on");
        setTimeout(() => setToast(""), 2200);
        const id = ctl.getSnapshot().sessionId;
        const pending = id ? pendingMissionSend.get(id) : undefined;
        if (id && pending) { pendingMissionSend.delete(id); void ctl.send(pending.text, pending.atts?.length ? toParams(pending.atts) : {}); }
      }
    } catch (e) {
      // The message must not stay hidden behind a failed mission-mode switch.
      restoreFirstMessage();
      setToast((e as Error).message); setTimeout(() => setToast(""), 3000);
    }
  }, [ctl, restoreFirstMessage]);
  useEffect(() => { if (state.phase === "ready" && sid && pendingMission.delete(sid)) { attempted.current = true; void enterMission(); } }, [state.phase, sid, enterMission]);
  // Back on this screen with a first message still unsent (the readiness dialog was closed by leaving, or mission
  // mode failed): show it in the composer instead of keeping it hidden.
  useEffect(() => {
    if (!sid || state.phase !== "ready" || attempted.current || pendingMission.has(sid)) return;
    const p = pendingMissionSend.get(sid);
    if (!p) return;
    pendingMissionSend.delete(sid);
    setRestore({ text: p.text, attachments: p.atts, nonce: Date.now() });
  }, [sid, state.phase]);

  // A fork opens with the forked message's text in the message box, ready to change and resend.
  useEffect(() => {
    if (!sid || state.phase !== "ready") return;
    const text = pendingRestore.get(sid);
    if (text === undefined) return;
    pendingRestore.delete(sid);
    setRestore({ text, nonce: Date.now() });
  }, [sid, state.phase]);

  // Approved spec handoff (spec 5.5.7): the old turn ended with reason spec_handoff; this client opens the new session.
  useEffect(() => ctl.onHandoff((specHandoffId) => {
    void (async () => {
      try {
        const next = await SessionController.create({ cwd: ctl.getSnapshot().cwd, specHandoffId });
        const nid = next.getSnapshot().sessionId!;
        live.set(nid, next);
        void app.refresh();
        window.location.hash = `/sessions/${nid}`;
      } catch (e) { setToast(`Could not start the new session: ${(e as Error).message}`); setTimeout(() => setToast(""), 4000); }
    })();
  }), [ctl]);

  const showTab = useCallback((t: PaneTab) => { setMounted((m) => new Set(m).add(t)); setTab(t); setPaneOpen(true); }, []);

  useEffect(() => { if (state.phase === "ready") void ctl.attachBrowser(); }, [ctl, state.phase]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      for (const k of PANE_KEYS) if (k.test(e) && !off.includes(k.id)) { e.preventDefault(); if (paneOpen && tab === k.tab && k.tab !== "files") setPaneOpen(false); else showTab(k.tab); return; }
      if (e.ctrlKey && e.altKey && e.key.toLowerCase() === "b") { e.preventDefault(); setPaneOpen((o) => !o); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [paneOpen, tab, showTab, off]);

  const say = (t: string) => { setToast(t); setTimeout(() => setToast(""), 1600); };
  const copy = async (t: string, what: string) => {
    try { await copyText(t); say(`Copied ${what}`); } catch (e) { say(`Copy failed: ${(e as Error).message}`); } finally { setMenu(false); }
  };
  const id = state.sessionId ?? "";
  /** Header menu actions use the contract methods; the sidebar list is refreshed afterwards. */
  const act = async (fn: () => Promise<unknown>, done: string) => {
    setMenu(false);
    try { await fn(); say(done); void app.refresh(); } catch (e) { say((e as Error).message); }
  };

  /** Delete this session for good, then leave the screen: it no longer exists. */
  const removeSession = async () => {
    setDialog(null); setMenu(false);
    try {
      await ctl.request("delete_session", {});
      ctl.close();
      live.delete(id);
      void app.refresh();
      window.location.hash = "/";
    } catch (e) { say((e as Error).message); }
  };

  const exportSession = async (format: "html" | "markdown") => {
    setMenu(false);
    try { const result = await ctl.request("export_session", { format }); const file = await bridge().dialog.saveSessionExport(format, result.content); say(file ? "Exported redacted session" : "Export canceled"); }
    catch (e) { say((e as Error).message); }
  };
  const shareSession = async () => {
    setMenu(false);
    try { const result = await ctl.request("share_session"); if (result.shared) await copy(result.url, "share link"); else say("Share canceled"); }
    catch (e) { say((e as Error).message); }
  };
  const copyMarkdown = async () => {
    setMenu(false); try { const result = await ctl.request("export_session", { format: "markdown" }); await copy(result.content, "redacted Markdown"); } catch (e) { say((e as Error).message); }
  };

  if (state.phase === "error") return <div className="center-note">Could not connect: {state.error}</div>;

  return (
    <div className="session">
      <div className="session-main">
        <header className="session-head">
          <span className="muted head-folder"><NavIcon d={ICONS24.folder} grid={24} size={15} />{state.cwd.split(/[\\/]/).filter(Boolean).pop() ?? state.cwd}</span><span className="muted">/</span>
          <h1 title={state.cwd}>{state.title}</h1>
          <span className="muted cwd">{state.cwd}</span>
          <span className="chip static" aria-label="Session machine">{state.machine ?? "Local"}</span>
          {state.settings.tags?.some((t) => t.name === "delegation-slack" || t.name === "delegation-teams") && <span className="chip static" aria-label="Session source">{state.settings.tags.some((t) => t.name === "delegation-slack") ? "Slack" : "Teams"}</span>}
          <span className="spacer" />
          {state.phase === "disconnected" && <span className="badge warn">Reconnecting</span>}
          {onSplit && <button className="side-icon-btn" aria-label="Split pane" onClick={onSplit} title="Split pane"><NavIcon d={ICONS24.splitH} grid={24} size={16} /></button>}
          <button className="side-icon-btn" aria-label="Toggle tools panel" onClick={() => setPaneOpen(!paneOpen)} title="Tools panel (Alt+Ctrl+B)"><NavIcon d={ICONS24.panel} grid={24} size={16} /></button>
          <div className="chip-wrap">
            <button className="side-icon-btn" aria-label="Session menu" aria-haspopup="menu" onClick={() => setMenu(!menu)}><NavIcon d={ICONS24.more} grid={24} size={16} /></button>
            {menu && (
              <div className="menu right" role="menu">
                <button role="menuitem" className="menu-item" onClick={() => void act(() => ctl.setPinned(!state.pinned), state.pinned ? "Unpinned" : "Pinned")}>{state.pinned ? "Unpin" : "Pin"}</button>
                <button role="menuitem" className="menu-item" onClick={() => { setMenu(false); setDialog("rename"); }}>Rename</button>
                <button role="menuitem" className="menu-item" disabled={state.working !== "idle"} title={state.working !== "idle" ? "Stop the agent first" : undefined} onClick={() => void forkSession()}>Fork session</button>
                <button role="menuitem" className="menu-item" onClick={() => void act(() => ctl.setArchived(!state.archived), state.archived ? "Unarchived" : "Archived")}>{state.archived ? "Unarchive" : "Archive"}</button>
                <button role="menuitem" className="menu-item" onClick={() => { setMenu(false); setDialog("delete"); }}>Delete</button>
                <button role="menuitem" className="menu-item" onClick={() => { showTab("terminal"); setMenu(false); }}>Open terminal</button>
                <button role="menuitem" className="menu-item" onClick={() => { window.location.hash = `/review?folder=${encodeURIComponent(state.cwd)}`; setMenu(false); }}>Review changes</button>
                <button role="menuitem" className="menu-item" onClick={() => void copy(state.cwd, "working folder")}>Copy working folder</button>
                <button role="menuitem" className="menu-item" onClick={() => void copy(id, "session id")}>Copy session id</button>
                <button role="menuitem" className="menu-item" onClick={() => void copy(`rigwell://sessions/${id}`, "session link")}>Copy session link</button>
                <button role="menuitem" className="menu-item" onClick={() => void copyMarkdown()}>Copy as Markdown</button>
                <button role="menuitem" className="menu-item" onClick={() => void exportSession("html")}>Export redacted HTML</button>
                <button role="menuitem" className="menu-item" onClick={() => void exportSession("markdown")}>Export redacted Markdown</button>
                <button role="menuitem" className="menu-item" onClick={() => void shareSession()}>Copy share link</button>
              </div>
            )}
          </div>
        </header>
        <Transcript items={state.items} working={state.working} promptProgress={state.promptProgress} actions={{ busy: state.working !== "idle", onEdit: (item) => setMsgDialog({ kind: "edit", item }), onRewind: (item) => setMsgDialog({ kind: "rewind", item }), onFork: (item) => void forkSession(item) }} />
        <Prompts prompts={state.prompts} onAnswer={(rid, r) => ctl.answer(rid, r)} />
        <Composer
          prefill={readinessDraft} onPrefillUsed={() => setReadinessDraft(undefined)}
          restore={restore} onRestoreUsed={() => setRestore(undefined)}
          settings={state.settings} models={state.models.length ? state.models : a.models} busy={state.working !== "idle"} disabled={state.phase !== "ready"}
          disabledShortcuts={off} autoFocus placeholder="Message the agent" session={ctl} cwd={state.cwd} autoAvailable={!!a.userSettings.autoRouter} onMission={() => void enterMission()}
          onChange={(p) => void ctl.updateSettings({ ...p })} onModelPickerOpen={() => void ctl.refreshModels()} queued={state.queued} onSend={(t, atts, placement) => void ctl.send(t, atts ? toParams(atts) : {}, placement)} onStop={() => ctl.interrupt()}
          onEditQueued={(m) => void editQueued(m)} onDeleteQueued={(m) => void deleteQueued(m)} onSteerQueued={(m) => void steerQueued(m)}
          extra={<button type="button" className="chip" aria-label="Side chat" title="Open a side chat about the latest answer" onClick={() => { const last = [...state.items].reverse().find((i) => i.kind === "assistant"); setPrefill(last && last.kind === "assistant" ? `About this: "${last.text.slice(0, 200)}"\n\n` : ""); showTab("side"); }}><NavIcon d={ICONS24.chat} grid={24} size={16} /></button>}
        />
        {toast && <div className="toast" role="status">{toast}</div>}
        {dialog === "rename" && <TextDialog title="Rename session" label="Title" initial={state.title} action="Rename" onCancel={() => setDialog(null)} onSubmit={(v) => { setDialog(null); void act(() => ctl.rename(v), "Renamed"); }} />}
        {dialog === "delete" && <Dialog title="Delete session?" onClose={() => setDialog(null)}>
          <p className="muted pre">{`This deletes "${state.title}" and its history from this computer. This cannot be undone.`}</p>
          <div className="dialog-actions"><button onClick={() => setDialog(null)}>Cancel</button><button className="danger" onClick={() => void removeSession()}>Delete</button></div>
        </Dialog>}
        {msgDialog?.kind === "edit" && <EditMessageDialog text={msgDialog.item.text} onCancel={() => setMsgDialog(null)} onSend={(v, restoreFiles) => void sendEdited(msgDialog.item, v, restoreFiles)} />}
        {msgDialog?.kind === "rewind" && <RewindDialog onCancel={() => setMsgDialog(null)} onConfirm={(restoreFiles) => void rewindTo(msgDialog.item, restoreFiles)} />}
        {dialog && typeof dialog === "object" && <Dialog title="This folder is not ready for a mission" onClose={() => { restoreFirstMessage(); setDialog(null); }}><p className="muted pre">{dialog.readiness}</p><MissionReadiness request={(method) => ctl.request(method)} prepare={() => { restoreFirstMessage(); setReadinessDraft("Use the readiness-report skill to identify build/test commands and required tools, then ask for approval before running these checks."); setDialog(null); }} /><div className="dialog-actions"><button onClick={() => { restoreFirstMessage(); setDialog(null); }}>Cancel</button><button className="primary" onClick={() => void enterMission(true)}>Continue anyway</button></div></Dialog>}
      </div>
      <div className={paneOpen ? "pane-slot open" : "pane-slot"} hidden={!paneOpen}>
        <SidePane
          ctl={ctl} state={state} tab={tab} mounted={mounted} maximized={maximized} autoOpenPreviews={a.settings?.autoOpenFilePreviews ?? true}
          prefill={prefill} onPrefillUsed={() => setPrefill(undefined)} onPromoted={(sid) => { void app.refresh(); window.location.hash = `/sessions/${sid}`; }} onTab={showTab} onClose={() => setPaneOpen(false)} onMaximize={() => setMaximized(!maximized)}
        />
      </div>
    </div>
  );
}


