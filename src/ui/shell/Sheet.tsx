/** A titled window over the studio: closes with Esc, the ✕, or a press outside it. */
import { useEffect, useRef, type ReactNode } from "react";
import { Icon, type IconName } from "./Icons";
import { Portal } from "./Portal";

export function Sheet({ title, icon, width = 620, onClose, children }: { title: string; icon: IconName; width?: number; onClose: () => void; children: ReactNode }) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close.current(); } };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, []);
  return (
    <Portal>
      <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        <div className="modal vh-sheet" role="dialog" aria-modal="true" aria-label={title} style={{ width: `min(${width}px, calc(100vw - 24px))` }}>
          <div className="row"><h2 style={{ margin: 0 }}><Icon name={icon} /> {title}</h2><div className="spacer" /><button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" /></button></div>
          {children}
        </div>
      </div>
    </Portal>
  );
}
