import { describe, expect, it } from "vitest";
import { createEmptyProject, EffectInstanceSchema, MASTER_ID, ProjectSchema } from "../../../shared/project";
import { applyCommand } from "../../state/commands";
import { activeSlot, copyToOther, switchTo } from "./ab";
import { copyEffects, clipboardEffects, readChains } from "./chains";
import { EFFECT_CHAIN_PRESETS, EFFECT_DEFS, effectControls, hasMix, presetEffects } from "../../engine/effects";
import { automationTargets } from "../../state/automation-targets";
import { NOTE_LENGTHS, SYNC_PARAM } from "../../engine/fx/notes";

const level = (p: ReturnType<typeof createEmptyProject>) => p.mixer.channels.find((c) => c.id === MASTER_ID)!.volumeDb;
const at = (p: ReturnType<typeof createEmptyProject>, volumeDb: number) => applyCommand(p, { type: "setTrackVolume", mixerChannelId: MASTER_ID, volumeDb });

describe("mixer A/B", () => {
  it("keeps both mixes whole and flips between them", () => {
    const a = at(createEmptyProject("t"), -3);
    let b = switchTo(a, "b");
    expect([activeSlot(b), level(b)]).toEqual(["b", -3]); // the first time, B starts as a copy
    b = applyCommand(at(b, -9), { type: "addEffect", mixerChannelId: MASTER_ID, effectType: "clipper", params: { drive: 6 } });
    const back = switchTo(b, "a");
    expect([level(back), back.mixer.channels[0]!.effects.length]).toEqual([-3, 0]);
    const again = switchTo(back, "b");
    expect([level(again), again.mixer.channels[0]!.effects[0]!.params.drive]).toEqual([-9, 6]);
    expect(level(switchTo(copyToOther(again), "a"))).toBe(-9);
    expect(() => ProjectSchema.parse(JSON.parse(JSON.stringify(again)))).not.toThrow();
  });
  it("leaves channels added since alone, and ignores a damaged snapshot", () => {
    let p = switchTo(switchTo(createEmptyProject("t"), "b"), "a");
    p = applyCommand(p, { type: "createBus", name: "New" });
    expect(switchTo(p, "b").mixer.channels).toHaveLength(2);
    const broken = { ...p, ui: { mixerAB: { on: "a", b: [{ id: MASTER_ID, volumeDb: "loud" }, null, 7] } } };
    expect(switchTo(broken, "b").mixer.channels).toEqual(p.mixer.channels);
  });
});

describe("effect chains", () => {
  it("a pasted effect is a separate one with the same settings", () => {
    const fx = EffectInstanceSchema.parse({ id: "one", type: "delay", params: { wet: 0.4 }, sync: { time: "1/4" }, mix: 0.5 });
    copyEffects([fx]);
    const [x] = clipboardEffects(), [y] = clipboardEffects();
    expect(x).toMatchObject({ type: "delay", params: { wet: 0.4 }, sync: { time: "1/4" }, mix: 0.5 });
    expect(new Set([fx.id, x!.id, y!.id]).size).toBe(3);
  });
  it("saved chains are read back safely", () => {
    const good = { name: "Mine", effects: [{ id: "a", type: "reverb", enabled: true, params: {} }] };
    expect(readChains([good, { name: "Bad", effects: [{ id: "b", type: "rootkit" }] }, null, "x"])).toEqual([good]);
    expect(readChains({ nope: true })).toEqual([]);
  });
  it("every factory chain uses real effects, controls and note lengths, inside their ranges", () => {
    for (const preset of EFFECT_CHAIN_PRESETS) for (const fx of presetEffects(preset)) {
      const known = new Map(EFFECT_DEFS[fx.type].params.map((p) => [p.key, p]));
      for (const [k, v] of Object.entries(fx.params)) {
        expect(known.has(k), `${preset.name}: ${fx.type}.${k}`).toBe(true);
        expect(v >= known.get(k)!.min && v <= known.get(k)!.max, `${preset.name}: ${fx.type}.${k} = ${v}`).toBe(true);
      }
      for (const [k, v] of Object.entries(fx.sync ?? {})) { expect(SYNC_PARAM[fx.type]).toBe(k); expect(NOTE_LENGTHS).toContain(v as (typeof NOTE_LENGTHS)[number]); }
      if (fx.mix !== undefined) expect(hasMix(fx.type)).toBe(true);
    }
    expect(new Set(EFFECT_CHAIN_PRESETS.map((p) => p.name)).size).toBe(EFFECT_CHAIN_PRESETS.length);
  });
  it("one dry/wet per effect: its own knob, or the mix every other effect gets; both can be automated", () => {
    for (const type of Object.keys(EFFECT_DEFS) as Array<keyof typeof EFFECT_DEFS>) {
      const wets = effectControls(type).filter((p) => p.key === "wet" || p.key === "mix");
      expect(wets.length, type).toBe(type === "limiter" ? 0 : 1);
    }
    const p = applyCommand(createEmptyProject("t"), { type: "addEffect", mixerChannelId: MASTER_ID, effectType: "eq8", params: { b1on: 0 } });
    const keys = automationTargets(p).map((t) => t.target.param);
    expect(keys).toContain("mix");
    expect(keys).toContain("b4gain");
    expect(keys).not.toContain("b1freq"); // a band that is off has nothing to move
    expect(keys).not.toContain("b4type");
  });
});
