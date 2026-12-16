// Microphone button of the composer (voice dictation, Ctrl+Shift+D). Offline first: the built-in engine downloads once
// on the first click; any other unconfigured backend explains how to enable one instead of recording.
import { useEffect, useRef, useState } from "react";
import { dictationFirstStep, startRecording, type Recording } from "../lib/dictation.ts";
import { bridge } from "../lib/rpc.ts";

type Phase = "idle" | "recording" | "preparing" | "working";

export function DictateButton({ onText, disabled, shortcut }: { onText(text: string): void; disabled?: boolean; shortcut?: boolean }) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [note, setNote] = useState<{ text: string; help?: boolean } | null>(null);
  const rec = useRef<Recording | null>(null);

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

  return (
    <div className="chip-wrap">
      <button className={phase === "recording" ? "chip rec" : "chip"} aria-label={phase === "recording" ? "Stop dictation" : phase === "preparing" ? "Setting up dictation" : "Dictate"} aria-pressed={phase === "recording"} disabled={disabled || phase === "working" || phase === "preparing"}
        title="Voice dictation (Ctrl+Shift+D)" onClick={() => void toggle()}>
        {phase === "recording" ? "Stop" : phase === "preparing" ? "Setting up..." : phase === "working" ? "Listening..." : "Dictate"}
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
