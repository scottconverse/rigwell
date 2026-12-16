// The visible Update button in the title bar. All update work stays in the main process.
import { useEffect, useState } from "react";
import { updateButtonLabel, type UpdateState } from "../../main/update-state.ts";
import { bridge } from "../lib/rpc.ts";

export function UpdateButton() {
  const [state, setState] = useState<UpdateState>({ phase: "idle" });
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState(false);
  const [checkError, setCheckError] = useState<string>();
  useEffect(() => {
    let live = true;
    const off = bridge().updates.onState((next) => { live = false; setState(next); setCheckError(undefined); });
    void bridge().updates.state().then((s) => { if (live) setState(s); }, () => {});
    return off;
  }, []);
  const label = checking ? "Checking..." : updateButtonLabel(state);
  const title = checking ? "Checking for updates"
    : checkError ? `${checkError} Click to try again.`
    : state.phase === "error" ? `${state.message ?? label}. Click to try again.`
    : state.version ? `Rigwell ${state.version}`
    : checked ? "Rigwell is up to date. Click to check again."
    : "Check for updates";
  const act = async () => {
    try {
      if (state.phase === "ready") await bridge().updates.install();
      else if (state.phase === "available" || state.phase === "error") await bridge().updates.download();
      else {
        setChecking(true);
        setCheckError(undefined);
        try {
          const result = await bridge().updates.check();
          setState(result);
          setChecked(result.check === "up-to-date" || result.check === "available");
          if (result.check === "error" || result.check === "no-feed") setCheckError(result.checkMessage ?? (result.check === "no-feed" ? "No update feed is configured." : "Could not check for updates."));
        } catch (e) {
          setChecked(false);
          setCheckError((e as Error).message || "Could not check for updates.");
        } finally { setChecking(false); }
      }
    } catch { /* the state listener reports failures */ }
  };
  return <button className={`update-button ${state.phase}`} title={title} disabled={checking || state.phase === "downloading"} onClick={() => void act()}>{label}</button>;
}
