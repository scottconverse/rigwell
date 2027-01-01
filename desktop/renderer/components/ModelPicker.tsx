// Model picker (spec §14.3): search, "auto" first, a pinned short list, then groups by provider.
import { useEffect, useMemo, useRef, useState } from "react";
import { pickerSections, type ModelRow } from "../lib/models.ts";
import { ICONS24, NavIcon } from "./NavIcon.tsx";
import { useDismiss, useMenuSide } from "./ComposerControls.tsx";

export function ModelPicker({ models, value, autoAvailable, pinned, onPick, onOpen }: { models: ModelRow[]; value?: string; autoAvailable?: boolean; pinned?: string[]; onPick(id: string): void; onOpen?(): void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const { menu, side } = useMenuSide(open, wrap);
  useDismiss(wrap, open, () => setOpen(false));
  useEffect(() => { if (open) input.current?.focus(); else setQ(""); }, [open]);
  const sections = useMemo(() => pickerSections(models, { query: q, autoAvailable, pinned }), [models, q, autoAvailable, pinned]);
  const current = value === "auto" ? "Auto" : models.find((m) => m.id === value)?.displayName ?? value ?? "Choose";
  return (
    <div className="chip-wrap" ref={wrap}>
      <button type="button" className={`chip control model-chip${open ? " open" : ""}`} onClick={() => { const next = !open; if (next) onOpen?.(); setOpen(next); }} aria-haspopup="listbox" aria-expanded={open} aria-label={`Model: ${current}`} title={`Model: ${current}`}>
        <NavIcon d={ICONS24.model} grid={24} size={14} />
        <span className="chip-value">{current}</span>
        <span className="chevron"><NavIcon d={ICONS24.chevronDown} grid={24} size={12} /></span>
      </button>
      {open && (
        <div ref={menu} className={`menu model-menu ${side}`} role="listbox" aria-label="Models">
          <input ref={input} className="menu-search" placeholder="Search models" aria-label="Search models" value={q} onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); if (e.key === "Enter") { const first = sections[0]?.models[0]; if (first && !first.unavailable) { onPick(first.id); setOpen(false); } } }} />
          {sections.map((s) => (
            <div key={s.title || "auto"}>
              {s.title && <div className="menu-group">{s.title}</div>}
              {s.models.map((m) => (
                <button key={m.id} role="option" aria-selected={m.id === value} disabled={m.unavailable} className={`menu-item ${m.unavailable ? "greyed" : ""}`}
                  title={m.unavailable ? m.disabledReason ?? "Unavailable: no longer in the configured model list" : undefined}
                  onClick={() => { onPick(m.id); setOpen(false); }}>{m.displayName ?? m.id}{m.unavailable ? <span className="muted small"> (unavailable)</span> : null}</button>
              ))}
            </div>
          ))}
          {!sections.length && <div className="menu-group">{models.length ? "No models match" : "No models configured"}</div>}
        </div>
      )}
    </div>
  );
}
