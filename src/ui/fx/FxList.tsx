/** The effect chain on a mixer strip: chips to open, bypass, drag into order, copy and paste, plus the "+ effect" menu. */
import { useEffect, useRef, useState } from "react";
import { useStudio } from "../../state/store";
import type { EffectInstance, EffectType, MixerChannel } from "../../../shared/project";
import { EFFECT_CHAIN_PRESETS, EFFECT_DEFS, presetEffects } from "../../engine/effects";
import { clipboardEffects, clipboardSize, copyEffects, deleteChain, freshCopy, loadChains, saveChain, type FxChain } from "./chains";
import { moveEffect, patchEffect, patchEffects } from "./edit";
import { Menu, type MenuItem } from "./Menu";
import { ShowAt } from "../shell/Level";
import { askText } from "../shell/Ask";

export function FxList({ channel: c, onOpen }: { channel: MixerChannel; onOpen(effectId: string): void }) {
  const dispatch = useStudio((s) => s.dispatch), toast = useStudio((s) => s.toast);
  const [chains, setChains] = useState<FxChain[]>([]);
  const [menu, setMenu] = useState<{ anchor: HTMLElement; label: string; items: MenuItem[] } | null>(null);
  const [drag, setDrag] = useState<{ id: string; to: number } | null>(null);
  const grab = useRef<{ id: string; y: number; moved: boolean } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let gone = false;
    const read = () => { loadChains().then((v) => { if (!gone) setChains(v); }, () => {}); };
    read();
    window.addEventListener("pf-user-fx-chains", read);
    return () => { gone = true; window.removeEventListener("pf-user-fx-chains", read); };
  }, []);

  const toggle = (fx: EffectInstance) => patchEffect(c.id, fx.id, (f) => ({ ...f, enabled: !f.enabled }));
  const add = (effects: EffectInstance[], after = c.effects.length) => patchEffects(c.id, (now) => [...now.slice(0, after), ...effects, ...now.slice(after)]);
  const fail = (e: unknown) => toast(`Your chains could not be saved: ${e}`, "error");
  const save = async () => {
    const name = await askText("Name this chain", `${c.name} chain`);
    if (name) saveChain(name, c.effects).then(() => toast(`Saved "${name}": it is under "+ effect" on every channel`, "success"), fail);
  };

  const chipMenu = (fx: EffectInstance, i: number): MenuItem[] => [
    { label: fx.enabled ? "Bypass" : "Switch back on", run: () => toggle(fx) },
    { label: "Move up", run: () => moveEffect(c.id, fx.id, i - 1), disabled: i === 0 },
    { label: "Move down", run: () => moveEffect(c.id, fx.id, i + 1), disabled: i === c.effects.length - 1 },
    { label: "Copy effect", run: () => { copyEffects([fx]); toast(`Copied ${EFFECT_DEFS[fx.type].name}`); } },
    { label: "Paste after this", run: () => add(clipboardEffects(), i + 1), disabled: !clipboardSize() },
    { label: "Remove", run: () => dispatch({ type: "removeEffect", mixerChannelId: c.id, effectId: fx.id }) },
  ];
  const chainMenu = (): MenuItem[] => [
    { label: "Copy the whole chain", run: () => { copyEffects(c.effects); toast(`Copied ${c.effects.length} effects from ${c.name}`); }, disabled: !c.effects.length },
    { label: `Paste${clipboardSize() > 1 ? ` ${clipboardSize()} effects` : ""}`, run: () => add(clipboardEffects()), disabled: !clipboardSize() },
    { label: "Save as my chain…", run: save, disabled: !c.effects.length },
    { label: "Remove all effects", run: () => patchEffects(c.id, () => []), disabled: !c.effects.length },
    ...chains.map((ch) => ({ label: `Forget "${ch.name}"`, run: () => { if (confirm(`Delete your chain "${ch.name}"? Songs that use it keep their effects.`)) deleteChain(ch.name).catch(fail); } })),
  ];

  const targetIndex = (y: number) => {
    const chips = [...list.current!.querySelectorAll<HTMLElement>(".fx-chip")];
    const at = chips.findIndex((el) => { const r = el.getBoundingClientRect(); return y < r.top + r.height / 2; });
    return at < 0 ? chips.length : at;
  };
  const drop = () => {
    const g = grab.current, d = drag;
    grab.current = null;
    setDrag(null);
    if (!g?.moved || !d) return;
    const from = c.effects.findIndex((f) => f.id === d.id);
    moveEffect(c.id, d.id, d.to > from ? d.to - 1 : d.to);
  };

  return (
    <div className="fx-list" ref={list}>
      {c.effects.map((fx, i) => {
        const name = EFFECT_DEFS[fx.type].name;
        return (
          <div key={fx.id} className={`fx-chip ${fx.enabled ? "" : "bypassed"} ${drag?.id === fx.id ? "dragging" : ""} ${drag && drag.to === i ? "drop-before" : ""} ${drag && drag.to === c.effects.length && i === c.effects.length - 1 ? "drop-after" : ""}`}
            title={`${name}${fx.presetName ? ` (${fx.presetName})` : ""}: click to edit, drag to reorder, right-click or press and hold to bypass`}
            onPointerDown={(e) => { if (e.pointerType !== "touch" && e.button === 0 && !(e.target as HTMLElement).closest("button.mini-btn, button.fx-power")) grab.current = { id: fx.id, y: e.clientY, moved: false }; }}
            onPointerMove={(e) => {
              const g = grab.current;
              if (!g || (!g.moved && Math.abs(e.clientY - g.y) < 5)) return;
              if (!g.moved) { g.moved = true; e.currentTarget.setPointerCapture(e.pointerId); }
              setDrag({ id: g.id, to: targetIndex(e.clientY) });
            }}
            onPointerUp={(e) => { if (grab.current?.moved) { const el = e.currentTarget; el.dataset.dragged = "1"; setTimeout(() => { delete el.dataset.dragged; }, 50); } drop(); }}
            onPointerCancel={() => { grab.current = null; setDrag(null); }}
            onClick={(e) => { e.stopPropagation(); if (!e.currentTarget.dataset.dragged) onOpen(fx.id); }}
            onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); toggle(fx); }}>
            <button className="fx-power" aria-pressed={fx.enabled} aria-label={`${name} on ${c.name}: ${fx.enabled ? "on" : "bypassed"}`} title={fx.enabled ? "Bypass" : "Switch back on"} onClick={(e) => { e.stopPropagation(); toggle(fx); }} />
            <button className="fx-name" aria-label={`Edit ${name} on ${c.name}`}>{name.split(" (")[0]}</button>
            <button className="mini-btn" aria-label={`${name} options`} title="Move, copy, remove" aria-haspopup="menu" onClick={(e) => { e.stopPropagation(); setMenu({ anchor: e.currentTarget, label: name, items: chipMenu(fx, i) }); }}>⋯</button>
          </div>
        );
      })}
      <div className="fx-add">
        <select className="sel" value="" title="Add effect or chain preset" aria-label={`Add an effect to ${c.name}`} onClick={(e) => e.stopPropagation()}
          onChange={(e) => {
            const v = e.target.value;
            const mine = v.startsWith("mine:") ? chains[Number(v.slice(5))] : undefined;
            const preset = v.startsWith("preset:") ? EFFECT_CHAIN_PRESETS.find((p) => p.name === v.slice(7)) : undefined;
            if (mine) add(freshCopy(mine.effects).map((f) => ({ ...f, presetName: mine.name })));
            else if (preset) add(presetEffects(preset));
            else if (v) dispatch({ type: "addEffect", mixerChannelId: c.id, effectType: v as EffectType, params: {} });
            if (mine ?? preset) toast(`Added "${(mine ?? preset)!.name}" chain`, "success");
          }}>
          <option value="">+ effect…</option>
          {chains.length > 0 && <optgroup label="My chains">{chains.map((ch, i) => <option key={ch.name} value={`mine:${i}`}>{ch.name}</option>)}</optgroup>}
          <optgroup label="Effects">{Object.values(EFFECT_DEFS).map((d) => <option key={d.type} value={d.type}>{d.name}</option>)}</optgroup>
          <optgroup label="Chain presets">{EFFECT_CHAIN_PRESETS.map((p) => <option key={p.name} value={`preset:${p.name}`}>{p.name}</option>)}</optgroup>
        </select>
        <ShowAt min="intermediate"><button className="mini-btn" aria-label={`Effect chain options for ${c.name}`} title="Copy, paste or save this chain" aria-haspopup="menu"
          onClick={(e) => { e.stopPropagation(); setMenu({ anchor: e.currentTarget, label: "Effect chain", items: chainMenu() }); }}>⋯</button></ShowAt>
      </div>
      {menu && <Menu {...menu} onClose={() => setMenu(null)} />}
    </div>
  );
}
