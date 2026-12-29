/** What the AI is offered must exist here, work when it is used, and fit in the request. */
import { describe, expect, it } from "vitest";
import { validateEditPlan } from "../../shared/commands";
import { DRUM_ROLES } from "../../shared/composition";
import { createEmptyProject, EffectTypeSchema, MASTER_ID, ProjectSchema } from "../../shared/project";
import { EDIT_PLAN_SYSTEM } from "../../server/prompts";
import { getEngine, INSTRUMENT_PRESETS } from "../engine/instruments";
import { DRUM_KITS } from "../engine/kits";
import { applyCommand } from "../state/commands";
import { buildCatalog } from "./producer-agent";

describe("what the AI can ask for", () => {
  it("names every effect, and each one it names is accepted and lands in the mixer", () => {
    const line = EDIT_PLAN_SYSTEM.split("\n").find((l) => l.includes('"addEffect"'))!;
    const offered = [...line.split('"effectType":')[1]!.split(',"params"')[0]!.matchAll(/"(\w+)"/g)].map((m) => m[1]!);
    expect([...offered].sort()).toEqual([...EffectTypeSchema.options].sort());
    const plan = validateEditPlan({ version: 1, title: "all", commands: offered.map((effectType) => ({ type: "addEffect", mixerChannelId: MASTER_ID, effectType, params: {} })) });
    const done = plan.commands.reduce(applyCommand, createEmptyProject("t", 120));
    expect(() => ProjectSchema.parse(done)).not.toThrow();
    expect(done.mixer.channels.find((c) => c.id === MASTER_ID)!.effects.length).toBeGreaterThanOrEqual(offered.length);
  });
  it("every sound in the catalogue can be put on a channel, Forge's included, and the list fits the server's limit", () => {
    const text = buildCatalog(DRUM_KITS, INSTRUMENT_PRESETS, DRUM_ROLES);
    console.log(`[catalog] ${text.length} of 24000 characters`);
    expect(text.length).toBeLessThan(24_000); // server/producer-routes.ts
    expect(text).toContain("forge-");
    let p = applyCommand(createEmptyProject("t", 120), { type: "createChannel", name: "x", instrument: { type: "synth", synthId: "subtractive", presetId: "x", params: {} } });
    for (const preset of INSTRUMENT_PRESETS) {
      p = applyCommand(p, { type: "setChannelPreset", channelId: p.channels[0]!.id, presetId: preset.id });
      const inst = p.channels[0]!.instrument;
      if (inst.type !== "synth") throw new Error(preset.id);
      expect(getEngine(inst.synthId).id, preset.id).toBe(preset.engineId);
    }
  });
});
