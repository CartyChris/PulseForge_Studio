import { describe, it, expect, vi } from "vitest";
import { createEmptyProject, MASTER_ID, type Project } from "../../shared/project";
import type { DawCommand } from "../../shared/commands";
import { ProductionSpecSchema } from "../../shared/producer";
import { applyCommands } from "../state/commands";
import { mixMetrics } from "../engine/analysis";
import { runProducer, autoMixCommands, loudnessTarget, buildCatalog, type ProducerDeps, type ProducerRunState } from "./producer-agent";

/** A sine "render" at a chosen level — lets us drive the mix stage deterministically. */
function sine(amp: number, freq = 220, sec = 2, sr = 8000) {
  const d = new Float32Array(sec * sr);
  for (let i = 0; i < d.length; i++) d[i] = amp * Math.sin((2 * Math.PI * freq * i) / sr);
  return { channelData: [d, d.slice()], sampleRate: sr };
}

function harness(over: Partial<ProducerDeps> = {}, renderAmps: number[] = [0.05, 0.2]) {
  let project: Project = createEmptyProject();
  const history: Project[] = [];
  const amps = [...renderAmps];
  const deps: ProducerDeps = {
    getProject: () => project,
    commit: (next) => { history.push(project); project = next; },
    dispatchMany: (cmds: DawCommand[]) => { history.push(project); project = applyCommands(project, cmds); return true; },
    undo: () => { project = history.pop() ?? project; },
    render: vi.fn(async () => sine(amps.shift() ?? 0.2)),
    catalog: () => "kits: trap-808",
    projectSummary: () => "summary",
    ...over,
  };
  return { deps, get project() { return project; } };
}

describe("mixMetrics", () => {
  it("measures level, peak and band balance plausibly", () => {
    const loud = mixMetrics(sine(0.5).channelData, 8000);
    const quiet = mixMetrics(sine(0.05).channelData, 8000);
    expect(loud.lufs - quiet.lufs).toBeGreaterThan(19); // 20 dB apart
    expect(loud.lufs - quiet.lufs).toBeLessThan(21);
    expect(loud.peakDb).toBeCloseTo(-6, 0);
    expect(loud.crestDb).toBeCloseTo(3, 0); // sine crest factor ≈ 3 dB
    expect(mixMetrics(sine(0.5, 60).channelData, 8000).low).toBeGreaterThan(0.8);
    expect(mixMetrics(sine(0.5, 3000).channelData, 8000).low).toBeLessThan(0.05);
    expect(mixMetrics([new Float32Array(100)], 8000).lufs).toBe(-70); // silence
  });
});

describe("runProducer (end-to-end harness)", () => {
  it("offline: plans with the local director, arranges, mixes, and skips review", async () => {
    const h = harness();
    const updates: ProducerRunState[] = [];
    const s = await runProducer({ prompt: "dark trap 140 bpm in F# minor" }, h.deps, (u) => updates.push(u));
    expect(s.error).toBeUndefined();
    expect(s.usedAI).toBe(false);
    expect(s.spec!.genre).toBe("trap");
    expect(s.spec!.bpm).toBe(140);
    expect(h.project.tracks.length).toBeGreaterThan(3);
    expect(s.stages.map((x) => x.status)).toEqual(["done", "done", "done", "done", "skipped"]);
    expect(updates.length).toBeGreaterThan(5); // live progress
    expect(s.summary).toContain("Trap");
  });

  it("uses the AI plan, and UI overrides beat the AI", async () => {
    const planWithAI = vi.fn(async (_prompt: string, _catalog: string) => ProductionSpecSchema.parse({ genre: "house", bpm: 124, key: "A" }));
    const h = harness({ planWithAI });
    const s = await runProducer({ prompt: "house", overrides: { bpm: 126 } }, h.deps);
    expect(s.usedAI).toBe(true);
    expect(s.spec!.genre).toBe("house");
    expect(s.spec!.bpm).toBe(126);
    expect(planWithAI.mock.calls[0]![1]).toContain("trap-808"); // catalog passed to the model
  });

  it("falls back to the offline producer when the AI fails — and says so", async () => {
    const h = harness({ planWithAI: async () => { throw new Error("401 bad key"); } });
    const s = await runProducer({ prompt: "lofi study beat" }, h.deps);
    expect(s.error).toBeUndefined();
    expect(s.usedAI).toBe(false);
    expect(s.spec!.genre).toBe("lofi");
    expect(s.notes.join(" ")).toMatch(/AI planning failed.*401/);
  });

  it("mix stage: a quiet render gets drive into the limiter, kept only because the re-render improved", async () => {
    const h = harness({}, [0.03, 0.25, 0.2]); // before: very quiet; pass 1: louder; pass 2: quieter again → reverted
    const s = await runProducer({ prompt: "trap" }, h.deps);
    const master = h.project.mixer.channels.find((c) => c.id === MASTER_ID)!;
    const drive = master.effects.find((e) => e.type === "gain")!;
    expect(master.effects.map((e) => e.type).slice(-2)).toEqual(["gain", "limiter"]); // drive sits before the limiter
    expect(master.volumeDb).toBe(0); // the post-limiter fader never goes above 0 dB
    const first = (vi.mocked(h.deps.render).mock.calls[0]![0] as Project).mixer.channels.find((c) => c.id === MASTER_ID)!.effects.find((e) => e.type === "gain")!;
    expect(drive.params.gain! - first.params.gain!).toBe(12); // what the producer set + pass 1's +12; pass 2's move reverted
    expect(s.metrics!.lufs).toBeGreaterThan(s.metricsBefore!.lufs);
    expect(h.deps.render).toHaveBeenCalledTimes(3);
    expect(s.notes.join(" ")).toMatch(/pass 2 didn't help/);
  });

  it("mix stage: stops iterating once loudness is within 1.5 LU of the target", async () => {
    const target = loudnessTarget({ genre: "trap" });
    const unit = mixMetrics(sine(1).channelData, 8000).lufs; // calibrate: loudness of a full-scale test sine
    const ampFor = (lufs: number) => 10 ** ((lufs - unit) / 20);
    const h = harness({}, [ampFor(target - 8), ampFor(target - 0.5)]);
    const s = await runProducer({ prompt: "trap" }, h.deps);
    expect(Math.abs(s.metrics!.lufs - target)).toBeLessThanOrEqual(1.5);
    expect(h.deps.render).toHaveBeenCalledTimes(2);
  });

  it("mix stage: a fix that measures WORSE is reverted (the check can fail)", async () => {
    const h = harness({}, [0.03, 0.003]); // re-render got even quieter → revert
    const s = await runProducer({ prompt: "trap" }, h.deps);
    const comp = h.project.mixer.channels.find((c) => c.id === MASTER_ID)!.effects.find((e) => e.type === "compressor")!;
    expect(comp.params.makeup).toBe(0);
    expect(s.notes.join(" ")).toMatch(/reverted/);
    expect(s.metrics).toEqual(s.metricsBefore);
  });

  it("review: applies only SAFE mixer fixes automatically; structural commands are filtered out", async () => {
    const critiqueWithAI = vi.fn(async (_g: string, _s: unknown, _m: string, _p: string) => ({
      verdict: "revise" as const, summary: "x", issues: ["bass heavy"],
      commands: [
        { type: "setTrackVolume" as const, mixerChannelId: MASTER_ID, volumeDb: -2 },
        { type: "deleteClip" as const, clipId: "anything" },
      ],
    }));
    const h = harness({ critiqueWithAI });
    const s = await runProducer({ prompt: "trap", review: true, autoApplyFixes: true }, h.deps);
    expect(h.project.mixer.channels.find((c) => c.id === MASTER_ID)!.volumeDb).toBe(-2);
    expect(s.notes.join(" ")).toMatch(/Applied 1 producer fix/);
    expect(critiqueWithAI.mock.calls[0]![2]).toMatch(/LUFS/);
  });

  it("review without auto-apply leaves fixes pending for the user", async () => {
    const h = harness({ critiqueWithAI: async () => ({ verdict: "revise", summary: "", issues: [], commands: [{ type: "setTrackPan", mixerChannelId: MASTER_ID, pan: 0.1 }] }) });
    const s = await runProducer({ prompt: "trap", review: true }, h.deps);
    expect(s.pendingFixes).toHaveLength(1);
    expect(h.project.mixer.channels.find((c) => c.id === MASTER_ID)!.pan).toBe(0);
  });

  it("cancel stops the run and marks the stage", async () => {
    const ctrl = new AbortController();
    const h = harness({ planWithAI: async () => { ctrl.abort(); return ProductionSpecSchema.parse({ genre: "pop" }); }, signal: ctrl.signal });
    const s = await runProducer({ prompt: "pop" }, h.deps);
    expect(s.error).toBe("Cancelled");
    expect(h.project.tracks).toHaveLength(0); // nothing arranged
  });

  it("append mode measures the NEW song, not bar 1 of the old one", async () => {
    const h = harness();
    await runProducer({ prompt: "trap" }, h.deps);
    const firstEnd = Math.max(...h.project.clips.map((c) => c.startTick + c.lengthTicks));
    const render = vi.fn(async () => sine(0.2));
    h.deps.render = render;
    await runProducer({ prompt: "house", mode: "append" }, h.deps);
    expect((render.mock.calls[0] as unknown[])[1]).toBeGreaterThanOrEqual(firstEnd);
  });
});

describe("autoMixCommands", () => {
  it("does nothing on silence and targets genre loudness", () => {
    expect(autoMixCommands(createEmptyProject(), mixMetrics([new Float32Array(10)], 8000), -9).commands).toHaveLength(0);
    expect(loudnessTarget({ genre: "house" })).toBe(-8.5);
    expect(loudnessTarget({ genre: "lofi" })).toBe(-12);
  });
  it("uses the master fader first while the peaks have room, makeup only for the rest", () => {
    const p = applyCommands(createEmptyProject(), [{ type: "addEffect", mixerChannelId: MASTER_ID, effectType: "compressor", params: {} }]);
    const m = { ...mixMetrics([new Float32Array(10)], 8000), lufs: -20, peakDb: -12, low: 0.4, high: 0.1 };
    const { commands } = autoMixCommands(p, m, -9);
    expect(commands).toContainEqual({ type: "setTrackVolume", mixerChannelId: MASTER_ID, volumeDb: 11 });
    expect(commands.some((c) => c.type === "setEffectParameter" && c.param === "makeup")).toBe(false);
    const tight = autoMixCommands(p, { ...m, peakDb: -3 }, -9).commands; // only 2 dB of room → the rest goes to makeup
    expect(tight).toContainEqual({ type: "setTrackVolume", mixerChannelId: MASTER_ID, volumeDb: 2 });
    expect(tight.some((c) => c.type === "setEffectParameter" && c.param === "makeup")).toBe(true);
    const hot = autoMixCommands(p, { ...m, lufs: -5, peakDb: -0.8 }, -9).commands; // too loud → fader down
    expect(hot).toContainEqual({ type: "setTrackVolume", mixerChannelId: MASTER_ID, volumeDb: -4 });
    const loudMaster = applyCommands(p, [{ type: "setTrackVolume", mixerChannelId: MASTER_ID, volumeDb: 12 }]);
    const clip = autoMixCommands(loudMaster, { ...m, lufs: -16, peakDb: 4.8 }, -9).commands; // fader is what clips
    expect(clip).toContainEqual({ type: "setTrackVolume", mixerChannelId: MASTER_ID, volumeDb: 6.2 });
    // with a limiter + drive stage: loudness goes into the drive, the fader stays at 0 dB
    const lim = applyCommands(p, [
      { type: "addEffect", mixerChannelId: MASTER_ID, effectType: "gain", params: { gain: 6 } },
      { type: "addEffect", mixerChannelId: MASTER_ID, effectType: "limiter", params: { threshold: -1 } },
    ]);
    const driven = autoMixCommands(lim, m, -9).commands;
    expect(driven.some((c) => c.type === "setTrackVolume" && c.mixerChannelId === MASTER_ID)).toBe(false);
    expect(driven).toContainEqual(expect.objectContaining({ type: "setEffectParameter", param: "gain", value: 17 }));
    expect(autoMixCommands(lim, { ...m, lufs: -6 }, -9).commands).toContainEqual(expect.objectContaining({ param: "gain", value: 3 })); // too loud → less drive
    expect(autoMixCommands(p, { ...m, low: 0.9 }, -9, { tonal: false }).commands.some((c) => c.type === "setTrackVolume" && c.mixerChannelId !== MASTER_ID)).toBe(false);
  });

  it("builds a readable catalog", () => {
    const c = buildCatalog([{ id: "k", name: "Kit" }], [{ id: "p", name: "Piano", category: "Piano" }], ["kick"]);
    expect(c).toContain("k (Kit)");
    expect(c).toContain("Piano: p (Piano)");
  });
});

describe("runProducer — song complexity", () => {
  it("high: the AI re-edits the plan three times, pass by pass, and the user's choices still win", async () => {
    const asks: string[] = [];
    const refineWithAI = vi.fn(async (_g: string, spec: ReturnType<typeof ProductionSpecSchema.parse>, ask: string) => {
      asks.push(ask);
      return ProductionSpecSchema.parse({ ...spec, title: `pass ${asks.length}`, bpm: 99 }); // the AI tries to change the tempo
    });
    const planWithAI = vi.fn(async (prompt: string) => { expect(prompt).toMatch(/memorable, singable hook/); return ProductionSpecSchema.parse({ genre: "pop", title: "plan" }); });
    const h = harness({ planWithAI, refineWithAI });
    const updates: ProducerRunState[] = [];
    const s = await runProducer({ prompt: "folk ballad", complexity: "high", overrides: { bpm: 84 } }, h.deps, (u) => updates.push(u));
    expect(s.error).toBeUndefined();
    expect(refineWithAI).toHaveBeenCalledTimes(3);
    expect(asks[0]).toMatch(/hook/); expect(asks[1]).toMatch(/bridge/);
    expect(s.spec!.title).toBe("pass 3");
    expect(s.spec!.bpm).toBe(84); // overrides beat every AI pass
    expect(s.spec!.sections!.some((x) => x.role === "bridge" || x.role === "breakdown")).toBe(true);
    expect(updates.some((u) => /pass 2 of 3/.test(u.stages[0]!.detail ?? ""))).toBe(true); // progress is shown
  });

  it("medium and low never call the re-edit loop (no extra usage)", async () => {
    for (const complexity of ["medium", "low"] as const) {
      const refineWithAI = vi.fn();
      const h = harness({ refineWithAI });
      const s = await runProducer({ prompt: "house", complexity }, h.deps);
      expect(s.error).toBeUndefined();
      expect(refineWithAI).not.toHaveBeenCalled();
    }
  });

  it("high with no AI still builds the full form offline, and says why there were no AI passes", async () => {
    const s = await runProducer({ prompt: "techno", complexity: "high" }, harness().deps);
    expect(s.error).toBeUndefined();
    expect(s.notes.join(" ")).toMatch(/built offline/);
    expect(s.spec!.sections![0]!.role).toBe("intro");
  });

  it("a failing pass is skipped, the rest still run; cancel during the loop stops the run", async () => {
    let n = 0;
    const flaky = vi.fn(async (_g: string, spec: ReturnType<typeof ProductionSpecSchema.parse>) => { if (++n === 2) throw new Error("rate limited"); return spec; });
    const s = await runProducer({ prompt: "trap", complexity: "high" }, harness({ refineWithAI: flaky }).deps);
    expect(flaky).toHaveBeenCalledTimes(3);
    expect(s.notes.join(" ")).toMatch(/pass 2 skipped \(rate limited\)/);

    const ctl = new AbortController();
    const slow = vi.fn(async (_g: string, spec: ReturnType<typeof ProductionSpecSchema.parse>) => { ctl.abort(); return spec; });
    const c = await runProducer({ prompt: "trap", complexity: "high" }, harness({ refineWithAI: slow, signal: ctl.signal }).deps);
    expect(c.error).toBe("Cancelled");
    expect(slow).toHaveBeenCalledTimes(1);
  });
});
