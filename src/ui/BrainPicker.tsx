/**
 * Pick the AI: provider and model together, from anywhere. <BrainButton/> shows what's in use and
 * opens one shared sheet; <BrainPicker/> is that sheet (mounted once in App).
 */
import { useEffect } from "react";
import { primeBrains, shortModel, useBrain, useModels } from "../ai/models";
import { Icon } from "./shell/Icons";
import { later } from "./shell/later";

const BrainSheet = later<{ onClose?: () => void }>(() => import("./BrainSheet").then((m) => m.BrainSheet));

/** "✦ Ollama · qwen3:8b ▾" — what does the AI work, and the way to change it. */
export function BrainButton({ className = "btn small", label }: { className?: string; label?: string }) {
  const b = useBrain();
  const setOpen = useModels((s) => s.setOpen);
  useEffect(primeBrains, []);
  const text = `${b.auto && b.provider ? "Auto · " : ""}${b.name}`;
  return (
    <button className={`${className} brain-btn`} onClick={() => setOpen(true)} aria-haspopup="dialog" title={`AI: ${text}${b.model ? ` · ${b.model}` : ""}. Click to choose the AI and model`}>
      <Icon name="sparkles" size={13} />
      {label && <span className="dim">{label}</span>}
      <span className="ellipsis">{text}{b.model && <b> · {shortModel(b.model)}</b>}</span>
      <Icon name="chevronDown" size={12} />
    </button>
  );
}

export function BrainPicker() {
  const open = useModels((s) => s.open), setOpen = useModels((s) => s.setOpen);
  return open ? <BrainSheet onClose={() => setOpen(false)} /> : null;
}
