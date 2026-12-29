import { useEffect, useRef } from "react";
import { placeMenu, Portal } from "../shell/Portal";
import { useEscape } from "../shell/escape";

export interface MenuItem { label: string; run(): void; disabled?: boolean }

/** A small menu under a button, drawn at the top of the page so no strip can clip it. */
export function Menu({ anchor, label, items, onClose }: { anchor: HTMLElement; label: string; items: MenuItem[]; onClose(): void }) {
  const box = useRef<HTMLDivElement>(null);
  const width = 220, spot = placeMenu(anchor.getBoundingClientRect(), width, items.length * 36 + 14);
  useEffect(() => { box.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus(); }, [anchor]);
  useEscape(() => { onClose(); anchor.focus(); });
  return (
    <Portal>
      <div className="fx-menu-catch" onPointerDown={onClose} onContextMenu={(e) => { e.preventDefault(); onClose(); }} />
      <div ref={box} className="palette menu-pop fx-menu" role="menu" aria-label={label} style={{ left: spot.left, top: spot.top, width }}
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault(); e.stopPropagation();
          const all = [...box.current!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
          all[(all.indexOf(document.activeElement as HTMLButtonElement) + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
        }}>
        <div className="results" style={{ maxHeight: spot.maxHeight }}>
          {items.map((it) => <button key={it.label} className="result" role="menuitem" disabled={it.disabled} onClick={() => { onClose(); it.run(); }}>{it.label}</button>)}
        </div>
      </div>
    </Portal>
  );
}
