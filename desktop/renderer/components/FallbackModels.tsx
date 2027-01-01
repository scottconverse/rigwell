import { useState } from "react";
import { app, useApp } from "../lib/app-model.ts";
import { providerLabel, type ModelRow } from "../lib/models.ts";
import { parseFallbackModels } from "../../../src/agent/fallback-config.ts";

export function FallbackModels() {
  const a = useApp();
  const savedIds = Array.isArray(a.userSettings.fallbackModels) ? a.userSettings.fallbackModels.filter((id: unknown): id is string => typeof id === "string") : [];
  const [ids, setIds] = useState<string[]>(() => [...new Set(savedIds)]);
  const [manual, setManual] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const byId = new Map(a.models.map((m) => [m.id, m]));
  const seen = new Set<string>();
  const available: ModelRow[] = a.models.filter((m) => {
    if (m.id === "auto" || ids.includes(m.id) || seen.has(m.id)) return false;
    seen.add(m.id);
    return true;
  });
  const dirty = ids.length !== savedIds.length || ids.some((id, i) => id !== savedIds[i]);

  const change = (next: (prev: string[]) => string[]) => {
    setIds(next);
    setNote("");
    setError("");
  };
  const add = (value: string) => {
    const id = value.trim();
    if (!id) return;
    change((prev) => prev.includes(id) ? prev : [...prev, id]);
    if (id === manual.trim()) setManual("");
  };
  const move = (index: number, delta: number) => {
    change((prev) => {
      const next = index + delta;
      if (next < 0 || next >= prev.length) return prev;
      const out = prev.slice();
      [out[index], out[next]] = [out[next]!, out[index]!];
      return out;
    });
  };
  const save = async () => {
    setBusy(true); setError(""); setNote("");
    try {
      const next = parseFallbackModels(ids);
      await app.updateUserSettings({ fallbackModels: next });
      setIds(next);
      setNote("Fallback list saved. Active sessions read the updated pool on the next request; managed settings can override it.");
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <section aria-label="Fallback models" className="fallback-editor">
      <h3>Fallback models</h3>
      <p className="muted">After a model exhausts its normal retries or reaches its profile cap, answers and summaries try these models in order. Empty disables the extra pool. Auto routing keeps its scored candidates first. Overall caps, cancellation and policy restrictions still apply. These profiles may receive the conversation and use their configured tools.</p>
      <h4>Fallback order</h4>
      {ids.length ? (
        <ol className="fallback-list" aria-label="Fallback order">
          {ids.map((id, index) => {
            const model = byId.get(id);
            const label = model?.displayName ?? id;
            const unavailable = !model || model.unavailable;
            const detail = [id !== label ? id : "", model?.provider ? providerLabel(model.provider) : "", unavailable ? (model?.disabledReason ?? "Not in the current model list") : ""].filter(Boolean).join(" / ");
            return (
              <li key={id} className="fallback-item">
                <span className="fallback-rank" aria-hidden="true">{index + 1}</span>
                <div className="fallback-info">
                  <div className="fallback-name">{label}{unavailable && <span className="muted small"> (unavailable)</span>}</div>
                  {detail && <div className="muted small fallback-id">{detail}</div>}
                </div>
                <div className="fallback-actions">
                  <button aria-label={`Move ${id} up`} disabled={busy || index === 0} onClick={() => move(index, -1)}>Up</button>
                  <button aria-label={`Move ${id} down`} disabled={busy || index === ids.length - 1} onClick={() => move(index, 1)}>Down</button>
                  <button aria-label={`Remove ${id}`} disabled={busy} onClick={() => change((prev) => prev.filter((x) => x !== id))}>Remove</button>
                </div>
              </li>
            );
          })}
        </ol>
      ) : <p className="fallback-empty muted">No fallback models selected. Sessions use only the selected model and auto routing candidates.</p>}
      <h4>Available models</h4>
      {a.models.length === 0 ? <p className="muted">No models are loaded. Configure models in Custom Models first.</p>
        : available.length ? (
          <ul className="fallback-available" aria-label="Available models">
            {available.map((model) => (
              <li key={model.id} className="fallback-available-row">
                <div className="fallback-info">
                  <div className="fallback-name">{model.displayName ?? model.id}{model.unavailable && <span className="muted small"> (unavailable)</span>}</div>
                  <div className="muted small fallback-id">{[model.displayName && model.displayName !== model.id ? model.id : "", model.provider ? providerLabel(model.provider) : "", model.unavailable ? (model.disabledReason ?? "Unavailable") : ""].filter(Boolean).join(" / ")}</div>
                </div>
                <button aria-label={`Add ${model.displayName ?? model.id} to fallbacks`} disabled={busy || model.unavailable} onClick={() => add(model.id)}>Add</button>
              </li>
            ))}
          </ul>
        ) : <p className="muted">All configured models are already in the fallback list.</p>}
      <details className="fallback-manual">
        <summary>Add a profile ID manually</summary>
        <div className="fallback-manual-row">
          <input aria-label="Fallback profile ID" placeholder="custom:Profile-0" value={manual} onChange={(e) => setManual(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(manual); } }} />
          <button disabled={busy || !manual.trim()} onClick={() => add(manual)}>Add profile ID</button>
        </div>
        <p className="muted small">Use the exact profile ID. Models that are not currently configured are skipped when a session runs.</p>
      </details>
      <div className="fallback-toolbar">
        <button className="primary" disabled={busy || !dirty} onClick={() => void save()}>Save fallback models</button>
        {dirty && <span className="muted small">Unsaved changes</span>}
        {note && <span className="muted small" role="status">{note}</span>}
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}
      <p className="muted small">Unavailable or policy-blocked entries are skipped; no account or provider is added automatically.</p>
    </section>
  );
}
