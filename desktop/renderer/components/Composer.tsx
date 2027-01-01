import { useEffect, useRef, useState } from "react";
import { Document } from "@tiptap/extension-document";
import { HardBreak } from "@tiptap/extension-hard-break";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Text } from "@tiptap/extension-text";
import { Placeholder, UndoRedo } from "@tiptap/extensions";
import { EditorContent, useEditor } from "@tiptap/react";
import type { SessionController } from "../lib/session.ts";
import type { QueuedMessage, QueuePlacement } from "../lib/queued.ts";
import { ConnectorsDialog, SkillsDialog } from "./Dialogs.tsx";
import { ModelPicker } from "./ModelPicker.tsx";
import { ICONS24, NavIcon } from "./NavIcon.tsx";
import { MenuChip, MenuChoice, MenuLink } from "./ComposerControls.tsx";
import { DictateButton } from "./DictateButton.tsx";
import { MAX_ATTACHMENTS, defaultText, readAttachment, sizeLabel, type Attachment } from "../lib/attachments.ts";
import { EMPTY_HISTORY, historyDown, historyUp, messageHistory, type HistoryCursor } from "../lib/input-history.ts";

const MODES = [
  { id: "auto", label: "Normal", hint: "Work directly and ask only when needed" },
  { id: "spec", label: "Spec", hint: "Research and plan before changing files" },
  { id: "mission", label: "Mission", hint: "Long jobs with parallel workers" },
];
const MODE_LABEL: Record<string, string> = { auto: "Normal", spec: "Spec", mission: "Mission" };

export interface ComposerSettings { modelId?: string; reasoningEffort?: string; interactionMode?: string; autonomyLevel?: string }

const AUTONOMY = ["low", "medium", "high"]; // the shortcut and the chip skip Off (spec 14.3)
const AUTONOMY_LABEL: Record<string, string> = { off: "Off", low: "Low", medium: "Medium", high: "High" };
const AUTONOMY_TIPS: Record<string, string> = {
  off: "Ask before every edit and command",
  low: "Edits and read-only commands run without asking",
  medium: "Reversible commands run without asking",
  high: "All commands run without asking",
};
const REASONING = ["off", "low", "medium", "high", "xhigh"];
const REASONING_TIPS: Record<string, string> = {
  off: "No extra thinking; fastest",
  low: "A little thinking before answering",
  medium: "More thinking for harder work",
  high: "Deepest thinking; slowest",
  xhigh: "Extra-deep thinking for the hardest work",
};
const capitalize = (v: string) => (v ? v[0].toUpperCase() + v.slice(1) : v);

export function Composer(props: {
  settings: ComposerSettings;
  models: { id: string; displayName?: string; provider?: string }[];
  busy: boolean;
  disabled?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  disabledShortcuts?: string[];
  onChange(patch: ComposerSettings): void;
  onSend(text: string, attachments?: Attachment[], placement?: QueuePlacement): void;
  onStop(): void;
  /** Called when the model picker opens; lets the view refresh removed/changed models first. */
  onModelPickerOpen?(): void;
  /** Messages that wait for the agent, shown above the input. */
  queued?: QueuedMessage[];
  extra?: React.ReactNode;
  /** The live session, when there is one: enables the Connectors dialog. */
  session?: SessionController;
  /** Folder used by the Skills dialog. */
  cwd?: string;
  autoAvailable?: boolean;
  pinnedModels?: string[];
  /** Mode chip: Mission was chosen. */
  onMission?(): void;
  prefill?: string;
  onPrefillUsed?(): void;
  /** A message taken back out of the send queue: its text and attachments go into the composer. */
  restore?: { text: string; attachments?: Attachment[]; nonce: number; prepend?: boolean };
  onRestoreUsed?(): void;
  /** Waiting list buttons. The session view owns the RPC calls and their messages. */
  onEditQueued?(m: QueuedMessage): void;
  onDeleteQueued?(m: QueuedMessage): void;
  onSteerQueued?(m: QueuedMessage): void;
}) {
  const [text, setText] = useState("");
  const [help, setHelp] = useState(false);
  const [menu, setMenu] = useState<"mode" | "autonomy" | "reasoning" | null>(null);
  const [dialog, setDialog] = useState<"connectors" | "skills" | null>(null);
  const [atts, setAtts] = useState<Attachment[]>([]);
  const [attachError, setAttachError] = useState("");
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const lastEsc = useRef(0);
  const keyRef = useRef<(e: KeyboardEvent) => boolean>(() => false);
  const pasteRef = useRef<(files: FileList) => boolean>(() => false);
  /** Up/Down history browsing position; any typed edit starts again from the draft. */
  const hist = useRef<HistoryCursor>(EMPTY_HISTORY);
  const applyingHistory = useRef(false);
  const off = (id: string) => props.disabledShortcuts?.includes(id);
  const s = props.settings;

  // The composer is a tiptap editor kept to plain text (paragraphs, soft line breaks, undo): rich pasted content collapses to text.
  const editor = useEditor({
    extensions: [Document, Paragraph, Text, HardBreak, UndoRedo, Placeholder.configure({ placeholder: props.placeholder ?? "What would you like to work on?" })],
    editorProps: {
      attributes: { "aria-label": "Message", role: "textbox", "aria-multiline": "true", class: "composer-editor" },
      handleKeyDown: (_v, e) => keyRef.current(e),
      handlePaste: (_v, e) => { const f = e.clipboardData?.files; return !!f && f.length > 0 && pasteRef.current(f); },
    },
    onUpdate: ({ editor: ed }) => {
      setText(ed.getText({ blockSeparator: "\n" }));
      // Typing an edit ends history browsing; the next Up captures a fresh draft.
      if (!applyingHistory.current) hist.current = EMPTY_HISTORY;
    },
    autofocus: false,
  });
  useEffect(() => {
    if (!editor || !props.prefill) return;
    editor.chain().focus("end").insertContent({ type: "text", text: `${editor.isEmpty ? "" : "\n"}${props.prefill}` }).run();
    props.onPrefillUsed?.();
  }, [editor, props.prefill]);
  useEffect(() => {
    const r = props.restore;
    if (!editor || !r) return;
    if (r.text) {
      // An edited waiting message goes before what is already typed; a restored one goes after.
      if (r.prepend) editor.chain().focus("start").insertContent({ type: "text", text: `${r.text}${editor.isEmpty ? "" : "\n\n"}` }).run();
      else editor.chain().focus("end").insertContent({ type: "text", text: `${editor.isEmpty ? "" : "\n"}${r.text}` }).run();
    }
    if (r.attachments?.length) {
      const room = Math.max(0, MAX_ATTACHMENTS - atts.length);
      if (r.attachments.length > room) setAttachError(`At most ${MAX_ATTACHMENTS} attachments; ${r.attachments.length - room} did not fit.`);
      setAtts((cur) => [...cur, ...r.attachments!.slice(0, Math.max(0, MAX_ATTACHMENTS - cur.length))]);
    }
    props.onRestoreUsed?.();
    // Restore once per request; the nonce changes when a new message is put back.
  }, [editor, props.restore]);
  useEffect(() => {
    if (!props.autoFocus || !editor) return;
    const initialFocus = document.activeElement;
    if (initialFocus && initialFocus !== document.body && initialFocus.tagName !== "BUTTON") return;
    // Check at delivery time: mount autofocus must not steal a field the user selected.
    const frame = requestAnimationFrame(() => {
      if (!editor.isDestroyed && (!document.activeElement || document.activeElement === document.body || document.activeElement === initialFocus)) editor.view.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [props.autoFocus, editor]);
  const clearText = () => { editor?.commands.clearContent(true); setText(""); hist.current = EMPTY_HISTORY; };

  /** Puts history text in the box without counting it as an edit (so the draft is kept). */
  const setEditorText = (value: string) => {
    if (!editor) return;
    const doc = { type: "doc", content: value.split("\n").map((line) => (line ? { type: "paragraph", content: [{ type: "text", text: line }] } : { type: "paragraph" })) };
    applyingHistory.current = true;
    editor.commands.setContent(doc as any);
    applyingHistory.current = false;
    setText(value);
    editor.commands.focus("end");
  };

  const cycle = (list: string[], cur: string | undefined) => list[(Math.max(0, list.indexOf(cur ?? "")) + 1) % list.length];
  const send = (placement?: QueuePlacement) => {
    const t = (editor ? editor.getText({ blockSeparator: "\n" }) : text).trim();
    if ((!t && !atts.length) || props.disabled) return;
    props.onSend(t || defaultText(atts), atts.length ? atts : undefined, placement);
    clearText(); setAtts([]); setAttachError("");
  };

  /** Picked, pasted or dropped files (spec 14.3). Unsupported or oversized ones are reported, the rest are kept. */
  const attach = async (files: ArrayLike<File>) => {
    const errors: string[] = [];
    const added: Attachment[] = [];
    for (const f of Array.from(files)) {
      if (atts.length + added.length >= MAX_ATTACHMENTS) { errors.push(`At most ${MAX_ATTACHMENTS} attachments`); break; }
      const r = await readAttachment(f);
      if (r.ok) added.push(r.attachment); else errors.push(`${r.name} ${r.error}`);
    }
    if (added.length) setAtts((cur) => [...cur, ...added]);
    setAttachError(errors.join(". "));
  };

  pasteRef.current = (files) => { void attach(files); return true; };
  const onDrop = (e: React.DragEvent) => {
    setDragging(false);
    if (e.dataTransfer?.files?.length) { e.preventDefault(); void attach(e.dataTransfer.files); }
  };

  /** Up/Down recall earlier messages when the box is empty or the cursor is at the very start. Popups keep their arrows. */
  const arrowHistory = (e: KeyboardEvent): boolean => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return false;
    if (e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || dialog || help || menu) return false;
    const entries = messageHistory(props.session?.getSnapshot().items ?? []);
    if (e.key === "ArrowUp") {
      const current = editor ? editor.getText({ blockSeparator: "\n" }) : text;
      const sel = editor?.state.selection;
      const atStart = !sel || (sel.empty && (editor!.state.doc.textContent === "" || (sel.$from.index(0) === 0 && sel.$from.parentOffset === 0)));
      if (current !== "" && !atStart) return false;
      const step = historyUp(entries, hist.current, current);
      if (!step) return false;
      hist.current = step.cursor;
      setEditorText(step.text);
      return true;
    }
    const step = historyDown(entries, hist.current);
    if (!step) return false;
    hist.current = step.cursor;
    setEditorText(step.text);
    return true;
  };

  const onKey = (e: KeyboardEvent): boolean => {
    if (arrowHistory(e)) { e.preventDefault(); return true; }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(props.busy ? (e.ctrlKey ? "end_of_loop" : "end_of_turn") : undefined); return true; }
    if (e.key === "Escape") {
      e.preventDefault();
      const now = Date.now();
      if (props.busy) props.onStop();
      else if (now - lastEsc.current < 600) clearText();
      lastEsc.current = now;
      return true;
    }
    const composerShortcut = e.ctrlKey && e.altKey && !e.shiftKey && !e.metaKey;
    if (composerShortcut && e.key.toLowerCase() === "m" && !off("spec")) { e.preventDefault(); props.onChange({ interactionMode: s.interactionMode === "spec" ? "auto" : "spec" }); return true; }
    if (composerShortcut && e.key.toLowerCase() === "r" && !off("reasoning")) { e.preventDefault(); props.onChange({ reasoningEffort: cycle(REASONING, s.reasoningEffort) }); return true; }
    if (e.key === "l" && e.ctrlKey && !off("autonomy")) { e.preventDefault(); props.onChange({ autonomyLevel: cycle(AUTONOMY, s.autonomyLevel === "off" ? "high" : s.autonomyLevel) }); return true; }
    if (e.key === "?" && !(editor?.getText() ?? text)) { e.preventDefault(); setHelp(true); return true; }
    return false;
  };
  keyRef.current = onKey;


  return (
    <div className={dragging ? "composer dragging" : "composer"} data-ready={!props.disabled}
      onDragOver={(e) => { if (e.dataTransfer?.types?.includes("Files")) { e.preventDefault(); setDragging(true); } }} onDragLeave={() => setDragging(false)} onDrop={onDrop}>
      {!!props.queued?.length && (
        <section className="waiting" aria-label="Waiting list">
          <div className="waiting-head">Waiting ({props.queued.length})</div>
          <ol className="waiting-list">
            {props.queued.map((m) => (
              <li key={m.messageId} className="waiting-item" title={m.text}>
                <span className="waiting-text">{m.text}</span>
                {m.steer && <span className="waiting-tag">Next step</span>}
                {!m.local && (
                  <span className="waiting-actions">
                    <button type="button" className="waiting-btn" onClick={() => props.onEditQueued?.(m)}>Edit</button>
                    <button type="button" className="waiting-btn" onClick={() => props.onDeleteQueued?.(m)}>Delete</button>
                    {!m.steer && <button type="button" className="waiting-btn" onClick={() => props.onSteerQueued?.(m)}>Steer now</button>}
                  </span>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}
      {(atts.length > 0 || attachError) && (
        <div className="attachments" aria-label="Attachments">
          {atts.map((a) => (
            <span key={a.id} className="attachment">
              {a.kind === "image" && <img alt="" src={`data:${a.mediaType};base64,${a.data}`} />}
              <span className="attachment-name" title={a.name}>{a.name}</span><span className="muted small"> {sizeLabel(a.size)}</span>
              <button aria-label={`Remove ${a.name}`} onClick={() => setAtts(atts.filter((x) => x.id !== a.id))}>x</button>
            </span>
          ))}
          {attachError && <span className="attach-error" role="alert">{attachError}</span>}
        </div>
      )}
      <EditorContent editor={editor} className="composer-input" />
      <input ref={picker} type="file" multiple hidden data-testid="attach-input" aria-label="Choose files to attach" accept="image/png,image/jpeg,image/gif,image/webp,application/pdf,text/*,.md,.ts,.tsx,.js,.json,.py,.go,.rs,.txt,.csv,.yml,.yaml,.toml"
        onChange={(e) => { if (e.target.files?.length) void attach(e.target.files); e.target.value = ""; }} />
      <div className="chips composer-bar">
        <div className="tool-group model-group">
          <ModelPicker models={props.models} value={s.modelId} autoAvailable={props.autoAvailable} pinned={props.pinnedModels} onPick={(id) => props.onChange({ modelId: id })} onOpen={props.onModelPickerOpen} />
          <MenuChip icon="reasoning" label="Reasoning" value={capitalize(s.reasoningEffort ?? "high")} title={`Reasoning: ${REASONING_TIPS[s.reasoningEffort ?? "high"]}. Ctrl+Alt+R changes it.`}
            open={menu === "reasoning"} onOpen={(open) => setMenu(open ? "reasoning" : null)}>
            {REASONING.map((r) => (
              <MenuChoice key={r} checked={(s.reasoningEffort ?? "high") === r} label={capitalize(r)} hint={REASONING_TIPS[r]}
                onPick={() => { props.onChange({ reasoningEffort: r }); setMenu(null); }} />
            ))}
          </MenuChip>
        </div>
        <div className="tool-group">
          <MenuChip icon="mode" label="Mode" value={MODE_LABEL[s.interactionMode ?? "auto"] ?? "Normal"}
            title={`Mode: ${MODE_LABEL[s.interactionMode ?? "auto"] ?? "Normal"}. Normal works directly, Spec plans first, Mission runs long parallel jobs. Ctrl+Alt+M toggles Spec.`}
            open={menu === "mode"} onOpen={(open) => setMenu(open ? "mode" : null)} wide>
            {MODES.map((m) => (
              <MenuChoice key={m.id} checked={(s.interactionMode ?? "auto") === m.id} label={m.label} hint={m.hint}
                onPick={() => { setMenu(null); if (m.id === "mission") props.onMission?.(); else props.onChange({ interactionMode: m.id }); }} />
            ))}
          </MenuChip>
          <MenuChip icon="autonomy" label="Autonomy" value={AUTONOMY_LABEL[s.autonomyLevel ?? "off"] ?? "Off"}
            title={`Autonomy: ${AUTONOMY_TIPS[s.autonomyLevel ?? "off"]}. Ctrl+L changes it.`} open={menu === "autonomy"} onOpen={(open) => setMenu(open ? "autonomy" : null)} align="right" wide>
            {["off", ...AUTONOMY].map((a) => (
              <MenuChoice key={a} checked={(s.autonomyLevel ?? "off") === a} label={AUTONOMY_LABEL[a]} hint={AUTONOMY_TIPS[a]}
                onPick={() => { props.onChange({ autonomyLevel: a }); setMenu(null); }} />
            ))}
            <MenuLink onClick={() => { setMenu(null); window.location.hash = "/settings/session-defaults"; }}>Change the default in Session Defaults</MenuLink>
          </MenuChip>
        </div>
        <div className="tool-group">
          {props.session && <button type="button" className="chip" aria-label="Connectors" onClick={() => setDialog("connectors")} title="Connectors: MCP servers and tools this session can use"><NavIcon d={ICONS24.connectors} grid={24} size={16} /></button>}
          <button type="button" className="chip" aria-label="Skills" onClick={() => setDialog("skills")} title="Skills: reusable instructions the agent can load"><NavIcon d={ICONS24.skills} grid={24} size={16} /></button>
          <DictateButton shortcut={!off("dictation")} disabled={props.disabled} onText={(t) => { editor?.chain().focus().insertContent(t).run(); setText(editor?.getText({ blockSeparator: "\n" }) ?? t); }} />
          <button type="button" className="chip" aria-label="Attach files" title="Attach images, PDFs or text files (you can also paste or drop them)" onClick={() => picker.current?.click()}><NavIcon d={ICONS24.attach} grid={24} size={16} /></button>
        </div>
        {props.extra}
        <span className="spacer" />
        {props.busy
          ? <button className="send stop" onClick={props.onStop} aria-label="Stop" title="Stop (Esc)"><NavIcon d={ICONS24.stop} grid={24} size={16} /></button>
          : <button className="send" disabled={(!text.trim() && !atts.length) || props.disabled} onClick={() => send()} aria-label="Send" title="Send (Enter)"><NavIcon d={ICONS24.send} grid={24} size={16} /></button>}
      </div>
      {dialog === "connectors" && props.session && <ConnectorsDialog ctl={props.session} onClose={() => setDialog(null)} />}
      {dialog === "skills" && <SkillsDialog ctl={props.session} cwd={props.cwd ?? ""} onClose={() => setDialog(null)} />}
      {help && (
        <div className="overlay" onClick={() => setHelp(false)}>
          <div className="dialog" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Shortcuts and modes">
            <h3>Shortcuts and modes</h3>
            <ul>
              <li><kbd>Enter</kbd> send, <kbd>Shift+Enter</kbd> new line</li>
              <li>During a turn: <kbd>Enter</kbd> adds to the waiting list, <kbd>Ctrl+Enter</kbd> delivers after the current tool step</li>
              <li><kbd>Esc</kbd> stop, <kbd>Esc Esc</kbd> clear</li>
              <li><kbd>Ctrl+Alt+M</kbd> toggle Spec mode, <kbd>Ctrl+Alt+R</kbd> cycle reasoning, <kbd>Ctrl+L</kbd> cycle autonomy</li>
              <li><kbd>Ctrl+K</kbd> palette, <kbd>Ctrl+P</kbd> files, <kbd>Ctrl+J</kbd> terminal, <kbd>Shift+Ctrl+B</kbd> browser, <kbd>Alt+Ctrl+S</kbd> side chat</li>
            </ul>
            <p className="muted">Autonomy: {Object.entries(AUTONOMY_TIPS).map(([k, v]) => `${k}: ${v}`).join(". ")}.</p>
            <button onClick={() => setHelp(false)}>Close</button>
          </div>
        </div>
      )}
    </div>
  );
}
