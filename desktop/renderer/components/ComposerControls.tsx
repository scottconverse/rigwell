// Composer footer controls: a labeled chip with the current value, and a menu that explains each choice.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ICONS24, NavIcon } from "./NavIcon.tsx";

export type IconName = keyof typeof ICONS24;

/** Closes a popup when the pointer goes elsewhere or Escape is pressed. */
export function useDismiss(ref: { current: HTMLElement | null }, open: boolean, close: () => void) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) closeRef.current(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") closeRef.current(); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open, ref]);
}

/** Opens a menu toward whichever side of the trigger has more room. The home composer sits mid-window, the session composer at the bottom. */
export function useMenuSide(open: boolean, wrap: RefObject<HTMLElement | null>) {
  const menu = useRef<HTMLDivElement>(null);
  const [side, setSide] = useState<"up" | "down">("down");
  useLayoutEffect(() => {
    if (!open) return;
    const trigger = wrap.current?.getBoundingClientRect();
    const height = menu.current?.offsetHeight ?? 0;
    if (!trigger) return;
    const below = window.innerHeight - trigger.bottom;
    const above = trigger.top;
    setSide(height + 8 > below && above > below ? "up" : "down");
  }, [open, wrap]);
  return { menu, side };
}

/** One setting chip. The menu opens above the composer because the footer sits at the bottom of the window. */
export function MenuChip({ icon, label, value, title, open, onOpen, align, wide, children }: {
  icon: IconName;
  label: string;
  value: string;
  title: string;
  open: boolean;
  onOpen(open: boolean): void;
  align?: "right";
  wide?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { menu, side } = useMenuSide(open, ref);
  useDismiss(ref, open, () => onOpen(false));
  return (
    <div className="chip-wrap" ref={ref}>
      <button type="button" className={`chip control${open ? " open" : ""}`} aria-haspopup="menu" aria-expanded={open} title={title} onClick={() => onOpen(!open)}>
        <NavIcon d={ICONS24[icon]} grid={24} size={14} />
        <span className="chip-label">{label}</span>{" "}
        <span className="chip-value">{value}</span>
        <span className="chevron"><NavIcon d={ICONS24.chevronDown} grid={24} size={12} /></span>
      </button>
      {open && <div ref={menu} className={`menu composer-menu ${side}${align === "right" ? " right" : ""}${wide ? " wide" : ""}`} role="menu" aria-label={label}>{children}</div>}
    </div>
  );
}

/** A radio item with a check mark, a name and a one-line explanation. */
export function MenuChoice({ checked, label, hint, onPick }: { checked: boolean; label: string; hint: string; onPick(): void }) {
  return (
    <button type="button" role="menuitemradio" aria-checked={checked} className="menu-item choice" onClick={onPick}>
      <span className="menu-check" aria-hidden="true"><NavIcon d={ICONS24.check} grid={24} size={14} /></span>
      <span className="menu-copy"><span className="menu-label">{label}</span>{" "}<span className="menu-hint">{hint}</span></span>
    </button>
  );
}

/** A quiet link at the bottom of a menu. */
export function MenuLink({ children, onClick }: { children: ReactNode; onClick(): void }) {
  return <button type="button" role="menuitem" className="menu-link" onClick={onClick}>{children}</button>;
}
