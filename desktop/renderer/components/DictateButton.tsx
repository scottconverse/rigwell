// Microphone button of the composer (voice dictation, Ctrl+Shift+D). Offline first: the built-in engine downloads once
// on the first click; any other unconfigured backend explains how to enable one instead of recording.
import { useEffect, useRef, useState } from "react";
import { dictationFirstStep, startRecording, type Recording } from "../lib/dictation.ts";
import { bridge } from "../lib/rpc.ts";
import { ICONS24, NavIcon } from "./NavIcon.tsx";

type Phase = "idle" | "recording" | "preparing" | "working";
const BARS = [0.45, 0.75, 1, 0.7, 0.4];

export function DictateButton({ onText, disabled, shortcut }: { onText(text: string): void; disabled?: boolean; shortcut?: boolean }) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [note, setNote] = useState<{ text: string; help?: boolean } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [level, setLevel] = useState(0);
  const rec = useRef<Recording | null>(null);
  const started = useRef(0);

  const toggle = async () => {
    if (phase === "working" || phase === "preparing") return;
    if (phase === "recording") {
      setPhase("working");
      try {
        const wav = await rec.current!.stop();
        rec.current = null;
        const r = await bridge().dictation.transcribe(wav);
        if (r.text) { onText(r.text); setNote(null); } else setNote({ text: r.error ?? "No speech was recognized.", help: r.code === "not-configured" });
      } catch (e) { setNote({ text: (e as Error).message }); }
      setPhase("idle");
      return;
    }
    setNote(null);
    let st = await bridge().dictation.status().catch((e: Error) => { setNote({ text: e.message }); setPhase("idle"); return undefined; });
    if (!st) return;
    if (dictationFirstStep(st) === "download") {
      setPhase("preparing");
      setNote({ text: "Setting up the built-in speech engine. This downloads about 18 MB once." });
      try { st = await bridge().dictation.download(); }
      catch (e) { setNote({ text: (e as Error).message }); setPhase("idle"); return; }
      setNote(null);
    }
    if (!st.ready) { setNote({ text: st.message, help: true }); setPhase("idle"); return; }
    try { rec.current = await startRecording(); setPhase("recording"); if (st.remote) setNote({ text: st.message }); } catch (e) { setNote({ text: (e as Error).message }); setPhase("idle"); }
  };

  const toggleRef = useRef(toggle);
  toggleRef.current = toggle;
  useEffect(() => {
    if (!shortcut) return;
    const h = (e: KeyboardEvent) => { if (e.ctrlKey && e.shiftKey && !e.altKey && e.key.toLowerCase() === "d") { e.preventDefault(); void toggleRef.current(); } };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [shortcut]);
  useEffect(() => () => rec.current?.cancel(), []);
  useEffect(() => {
    if (phase !== "recording") { setElapsed(0); setLevel(0); return; }
    started.current = Date.now();
    const clock = window.setInterval(() => setElapsed(Math.floor((Date.now() - started.current) / 1000)), 500);
    const meter = window.setInterval(() => setLevel(rec.current?.level?.() ?? 0), 100);
    return () => { window.clearInterval(clock); window.clearInterval(meter); };
  }, [phase]);
  const clock = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}`;

  return (
    <div className="chip-wrap">
      <button type="button" className={`chip control${phase === "recording" ? " rec" : ""}`} aria-label={phase === "recording" ? "Stop dictation" : phase === "preparing" ? "Setting up dictation" : phase === "working" ? "Transcribing dictation" : "Dictate"} aria-pressed={phase === "recording"} disabled={disabled || phase === "working" || phase === "preparing"}
        title={phase === "recording" ? `Recording ${clock}. Click Stop to transcribe (Ctrl+Shift+D)` : phase === "preparing" ? "Setting up dictation" : phase === "working" ? "Transcribing dictation" : "Voice dictation (Ctrl+Shift+D)"} onClick={() => void toggle()}>
        {phase === "recording" ? (
          <>
            <span className="rec-dot" aria-hidden="true" />
            <span className="rec-bars" aria-hidden="true">{BARS.map((m, i) => <span key={i} style={{ height: `${Math.max(18, Math.round(level * 100 * m))}%` }} />)}</span>
            <span className="rec-time">{clock}</span>
          </>
        ) : phase === "preparing" ? (
          <><NavIcon d={ICONS24.mic} grid={24} size={16} /><span>Setting up...</span></>
        ) : phase === "working" ? (
          <><span className="rec-dot waiting" aria-hidden="true" /><span>Transcribing...</span></>
        ) : (
          <NavIcon d={ICONS24.mic} grid={24} size={16} />
        )}
      </button>
      {note && (
        <div className="menu note" role="status" aria-label="Dictation">
          <div className="small">{note.text}</div>
          <div className="dialog-actions">
            {note.help && <button onClick={() => { window.location.hash = "/settings/voice"; setNote(null); }}>Open voice settings</button>}
            <button onClick={() => setNote(null)}>Close</button>
          </div>
        </div>
      )}
    </div>
  );
}
