/**
 * Live audio engine singleton. Owns the Tone context, the current built graph,
 * transport control, metering, and asset buffers. All musical timing runs on the
 * audio clock via Tone's lookahead scheduler (Transport PPQ matched to project PPQ).
 */
import * as Tone from "tone";
import type { Project } from "../../shared/project";
import { PPQ, ticksPerBar } from "../../shared/time";
import { bpmAt, tempoOf, type TempoMap } from "../../shared/tempo";
import { buildGraph, applyLiveParams, metronome, bufferResolverRef, type BuiltGraph } from "./graph";
import { scheduleEvents, type Schedule } from "./scheduler";
import { buildEventList, type EventList, type SetClip } from "./events";
import { planLoop, startReleasesLoop, startTickFor, eventSignature, structuralSignature, type LoopPlan } from "./playback-plan";
import { mendSamples, SamplerInstrument } from "./sampler";
import type { InstrumentInstance } from "./instruments";
import { prepareWarps } from "./warp";
import { loadDuckFollower } from "./duck";
import { loadOtt } from "./fx/ott";
import { measureLatency } from "./fx/latency";
import { syncEffects, syncToTransport, type EffectSlot } from "./fx/slot";
import { loadForge } from "./forge";
import { setAudioSession } from "./audio-session";
import { applyLatency } from "./latency";
import { masterMeter } from "./master-meter";
import { monitor } from "./monitor";
import { TouchFxPath } from "./touch-fx";
import { tapOf, type Tap } from "./tap";
import { ensureSampledInstrumentsLoaded, sampledInstrumentsReady } from "./sampled";
import { countInClicks, countInSeconds, LivePlayer } from "./live-play";

export interface EngineStatus {
  running: boolean;
  playing: boolean;
  positionTicks: number;
  sampleRate: number;
  outputLatencyMs: number;
  masterPeakDb: number;
  masterRmsDb: number;
  clipped: boolean;
  contextState: string;
}

class AudioEngine {
  private graph: BuiltGraph | null = null;
  private project: Project | null = null;
  private buffers = new Map<string, AudioBuffer>();
  private scheduled: Schedule | null = null;
  /** the finished clip copies the schedule plays from */
  private warps: { release(): void } | null = null;
  private starting: Promise<void> | null = null;
  private endId: number | null = null;
  /** goes up with every play, pause and stop: a play that had to wait for the engine only starts if it is still the last thing asked for */
  private order = 0;
  /** when the sound last broke up (NaN) and was rebuilt */
  private healed: number[] = [];
  /** it keeps breaking up, so playback was stopped */
  onBroken: (() => void) | null = null;
  private structuralSig = "";
  /** event signature the current schedule was built from (skip no-op reschedules) */
  private eventSig = "";
  private plan: LoopPlan = { kind: "none", loop: false, startTick: 0, endTick: 0, stopAtTick: null };
  private loopListening = false;
  /** diagnostics: how many times the audio graph was rebuilt (tests assert mixing never rebuilds) */
  rebuildCount = 0;
  /** host hooks: the store turns the loop region off / reacts to the song finishing */
  onLoopReleased: (() => void) | null = null;
  onSongEnd: (() => void) | null = null;
  /** a performance with started patterns is over: `launchLog` has all of it */
  onSetEnd: ((heardTick: number) => void) | null = null;
  private meterNode: AudioWorkletNode | null = null;
  private meterData = { peak: 0, rms: 0, clipped: false };
  private masterTap: Tone.Gain | null = null;
  /** the mix on its way to masterTap: touch effects listen here and add what they change after it */
  private mixOut: Tone.Gain | null = null;
  /** effects played on the whole beat with a finger */
  readonly touch = new TouchFxPath(() => this.mixOut, () => this.masterTap, () => {
    const t = this._initialized ? Tone.getTransport() : null;
    // stopped: the steps run on from the clock, so chopping a held note or a reverb tail still works
    return { bpm: t?.bpm.value ?? 120, beat: t && this.playing ? t.getTicksAtTime(this.audioTime) / PPQ : (this.audioTime * (t?.bpm.value ?? 120)) / 60 };
  });
  private rescheduleTimer: ReturnType<typeof setTimeout> | null = null;
  private _initialized = false;
  private live = new LivePlayer(() => this.graph, () => this.project);
  /** keys pressed before the audio engine was up */
  private waiting = new Set<string>();
  private cancelCountIn: (() => void) | null = null;
  /** when (audio clock) and where the transport last started: with a count-in, that is still to come */
  startedAt = { time: 0, tick: 0 };
  playing = false;
  /** how many times the loop has come round since play: "2 of 4" hits and chances go by it */
  loopPass = 0;
  /** FL-style playback switch: "pattern" loops the rack's active pattern; "song" plays the playlist. */
  playMode: "pattern" | "song" = "pattern";
  activePatternId: string | null = null;

  setPlayContext(mode: "pattern" | "song", patternId: string | null): void {
    const changed = mode !== this.playMode || patternId !== this.activePatternId;
    this.playMode = mode;
    this.activePatternId = patternId;
    if (changed && this._initialized) {
      this.applyLoopSettings();
      if (this.playing) this.debouncedReschedule();
    }
  }

  /** Safe to call from everywhere at once: the first call does the work, the others wait for it. */
  init(): Promise<void> {
    if (this._initialized) return Promise.resolve();
    if (this.starting) void Tone.start(); // this call may be the tap the browser was waiting for
    return (this.starting ??= this.boot().catch((err) => { this.starting = null; throw err; }));
  }

  private async boot(): Promise<void> {
    setAudioSession("playback");
    applyLatency();
    await Tone.start();
    const transport = Tone.getTransport();
    transport.PPQ = PPQ;
    this.masterTap = new Tone.Gain(1);
    this.mixOut = new Tone.Gain(1);
    this.mixOut.connect(this.masterTap);
    monitor.connect(this.masterTap); // → speakers, by way of the A/B switch and listening checks
    // AudioWorklet master meter (peak/RMS/clip) — real-time analysis off the UI thread.
    // Must go through Tone's context API: where applyLatency could not make a plain context, rawContext
    // is a wrapper that the native AudioWorkletNode constructor rejects.
    try {
      const toneCtx = Tone.getContext();
      // Register on the raw context, NOT toneCtx.addAudioWorkletModule(): Tone caches a single
      // worklet promise per context and ignores later URLs, so whichever module loads second
      // (ours, or Tone's own BitCrusher used by the e-piano presets) never registers and its
      // node creation fails with NotSupportedError.
      await (toneCtx.rawContext as unknown as { audioWorklet: { addModule(url: string): Promise<void> } }).audioWorklet.addModule(`${import.meta.env.BASE_URL}worklets/meter-processor.js`);
      this.meterNode = toneCtx.createAudioWorkletNode("pf-meter", { numberOfInputs: 2 });
      this.meterNode.port.onmessage = (e) => { this.meterData = e.data; if (e.data.broken) this.heal(); };
      this.masterTap.connect(this.meterNode as unknown as Tone.ToneAudioNode);
      if (monitor.output) Tone.connect(monitor.output, this.meterNode as unknown as Tone.ToneAudioNode, 0, 1);
      // a worklet whose output feeds nothing is never pulled by the graph —
      // route it to the destination through a muted gain so process() runs
      const meterSink = new Tone.Gain(0);
      Tone.connect(this.meterNode as unknown as Tone.ToneAudioNode, meterSink);
      meterSink.connect(Tone.getDestination() as any);
    } catch (err) {
      console.warn("[pulseforge] master meter worklet unavailable:", err);
      this.meterNode = null; // meter worklet is enhancement-only
    }
    await masterMeter.attach(this.masterTap);
    await loadDuckFollower();
    await Promise.all([loadOtt(), measureLatency(Tone.getContext().sampleRate)]);
    await loadForge();
    this._initialized = true;
    // a call, the lock screen or another app can stop the sound while "playing" stays on: bring it
    // back when the studio is visible again, or at the next tap if the phone insists on one
    const wake = () => { if (this.playing && document.visibilityState === "visible") void this.ensureRunning(); };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("pointerup", wake, { capture: true, passive: true });
    // any project applied before init lost its transport settings (early return) —
    // re-apply now so bpm/time-signature/loop always reach the real transport
    if (this.project) this.applyProject(this.project);
  }

  get initialized(): boolean {
    return this._initialized;
  }

  /**
   * iOS/Safari: the context may still be suspended after init() if it ran outside a
   * user gesture. Every sound-producing entry point re-attempts the resume so the
   * first real tap unlocks audio.
   */
  private async ensureRunning(): Promise<void> {
    if (Tone.getContext().state !== "running") {
      try { await Tone.start(); } catch { /* resumes on a later gesture */ }
    }
  }

  destination(): Tone.ToneAudioNode {
    return this.masterTap ?? (Tone.getDestination() as unknown as Tone.ToneAudioNode);
  }

  // ---------- asset buffers ----------
  async loadAssetBuffer(assetId: string, data: ArrayBuffer): Promise<AudioBuffer> {
    const ctx = Tone.getContext().rawContext;
    const buf = await ctx.decodeAudioData(data.slice(0));
    this.setAssetBuffer(assetId, buf);
    return buf;
  }
  setAssetBuffer(assetId: string, buf: AudioBuffer): void {
    mendSamples(buf);
    this.buffers.set(assetId, buf);
    // samplers built before their sample finished loading (opening a song) get it now
    for (const ch of this.project?.channels ?? []) {
      if (ch.instrument.type !== "sampler" || ch.instrument.assetId !== assetId) continue;
      const inst = this.graph?.instruments.get(ch.id);
      if (inst instanceof SamplerInstrument) inst.setBuffer(buf);
    }
  }
  getAssetBuffer(assetId: string): AudioBuffer | null {
    return this.buffers.get(assetId) ?? null;
  }
  releaseAssetBuffer(assetId: string): void {
    this.buffers.delete(assetId);
  }
  bufferIds(): string[] {
    return [...this.buffers.keys()];
  }

  // ---------- project sync ----------
  applyProject(project: Project): void {
    const prev = this.project;
    this.project = project;
    if (!this._initialized) return;
    const transport = Tone.getTransport();
    // while an automated tempo runs, the schedule sets it: an edit must not throw it back
    if (!(this.playing && this.tempoMoves) && transport.bpm.value !== project.bpm) transport.bpm.value = project.bpm;
    transport.timeSignature = [project.timeSignature.num, project.timeSignature.den];
    this.applyLoopSettings();
    bufferResolverRef.current = (id) => this.getAssetBuffer(id);
    // sampled instruments fetch in the background; their instances swap in the real sampler when ready
    if (!sampledInstrumentsReady(project)) void ensureSampledInstrumentsLoaded(project);
    // Only a change in channels/instruments/effects/routing needs new audio nodes. Volume, pan,
    // mute, solo, sends and parameter tweaks apply live — rebuilding on every fader move used to
    // tear down every voice mid-playback (audible dropouts while mixing).
    const sig = structuralSignature(project);
    if (sig !== this.structuralSig || !this.graph) {
      this.structuralSig = sig;
      this.rebuildGraph();
    } else if (prev && prev !== project) {
      applyLiveParams(this.graph, prev, project);
      if (this.playing && !this.tempoMoves && (prev.bpm !== project.bpm || prev.timeSignature !== project.timeSignature)) syncToTransport(this.graph.mixer, project);
    }
    // and only a change in what would be heard needs a reschedule
    if (this.playing && this.currentEventSig() !== this.eventSig) this.debouncedReschedule();
  }

  /** the tempo of what is playing: a pattern on its own has the song's plain BPM */
  private tempo(): TempoMap {
    const p = this.project;
    return !p || this.playMode === "pattern" ? { bpm: p?.bpm ?? 120, changes: [] } : tempoOf(p);
  }

  private get tempoMoves(): boolean {
    const t = this.tempo();
    return t.changes.length > 0 || t.bpm !== this.project?.bpm;
  }

  private currentEventSig(): string {
    return this.project ? eventSignature(this.project, this.playMode, this.performing ? null : this.activePatternId) : "";
  }

  /** Pattern mode loops the active pattern; song mode honors the loop region or stops at the song's end. */
  private applyLoopSettings(): void {
    if (!this.project) return;
    const transport = Tone.getTransport();
    this.plan = this.performing ? { kind: "none", loop: false, startTick: 0, endTick: 0, stopAtTick: null } : planLoop(this.project, this.playMode, this.activePatternId);
    if (this.plan.loop) {
      transport.loop = true;
      transport.loopStart = `${this.plan.startTick}i`;
      transport.loopEnd = `${this.plan.endTick}i`;
    } else {
      transport.loop = false;
    }
  }

  /** the plan the transport is following (UI: loop strip, pattern banner) */
  get loopPlan(): LoopPlan {
    return this.plan;
  }

  private rebuildGraph(): void {
    if (!this.project || !this.mixOut) return;
    const wasScheduled = this.scheduled !== null;
    this.clearSchedule();
    this.live.forget();
    for (const tap of this.taps.values()) tap.dispose();
    this.taps.clear();
    this.graph?.dispose();
    // Tone's dry/wet mixers and LFOs hang on to one constant source shared by the whole context, and stay on it when
    // disposed: every rebuild would leave some fifty nodes behind. The next graph gets its own.
    const constants = (Tone.getContext() as unknown as { _constants?: Map<number, AudioBufferSourceNode> })._constants;
    constants?.forEach((c) => { c.disconnect(); c.stop(); });
    constants?.clear();
    this.graph = buildGraph(this.project, this.mixOut, true);
    this.rebuildCount++;
    if (wasScheduled && this.playing) {
      this.scheduleAll();
      this.pickUp();
    }
  }

  /** Something in the graph put out "not a number" (a damaged sample, an effect that blew up). Filters and echoes would repeat it
   *  for the rest of the session: build everything anew. If that keeps happening, stop. */
  private heal(): void {
    const now = performance.now(), last = this.healed[this.healed.length - 1] ?? -Infinity;
    if (now - last < 250) return; // from before the rebuild
    this.healed = [...this.healed.filter((t) => now - t < 5000), now];
    console.warn("[pulseforge] the sound broke up (not a number): rebuilding the audio graph");
    if (this.healed.length > 4) { this.healed = []; if (this.playing) this.stop(); this.onBroken?.(); }
    this.rebuildGraph();
    monitor.rebuild();
  }

  private debouncedReschedule(): void {
    if (this.rescheduleTimer) clearTimeout(this.rescheduleTimer);
    this.rescheduleTimer = setTimeout(() => {
      this.rescheduleTimer = null;
      if (!this.playing || this.currentEventSig() === this.eventSig) return;
      this.clearSchedule();
      this.scheduleAll();
      this.pickUp(); // clips already playing were cut by clearSchedule
    }, 120);
  }

  /** Join a transport that is already running: everything in progress carries on from where it will be in a moment. */
  private pickUp(): void {
    // a seek takes hold on the next whole tick: ask for a moment safely after that
    const transport = Tone.getTransport(), at = Math.max(Tone.now() + 0.005 + 120 / 96 / transport.bpm.value, this.startedAt.time);
    this.scheduled?.start(at > this.startedAt.time ? transport.getTicksAtTime(at) : this.startedAt.tick, at);
  }

  private clearSchedule(): void {
    const transport = Tone.getTransport();
    if (this.scheduled) {
      // a control whose automation is deleted, muted or out of the new schedule must not stay where it was left:
      // give them all back to the mixer first; the next schedule chases the ones it still drives
      this.scheduled.restoreAutomation();
      this.scheduled.dispose();
      this.scheduled = null;
    }
    this.warps?.release();
    this.warps = null;
    if (this.endId !== null) transport.clear(this.endId);
    this.endId = null;
  }

  private scheduleAll(): void {
    if (!this.project || !this.graph) return;
    const patternId = this.playMode === "pattern"
      ? (this.project.patterns.find((p) => p.id === this.activePatternId) ?? this.project.patterns[0])?.id // as planLoop picks it
      : undefined;
    const events: EventList = patternId && this.performing ? { notes: [], drums: [], audio: [], automation: [], endTick: 0 } : buildEventList(this.project, patternId ? { patternId } : undefined);
    this.warps = prepareWarps(events, (id) => this.getAssetBuffer(id)); // clips use the finished copy from their next start
    this.scheduled = scheduleEvents(events, this.graph, (id) => this.getAssetBuffer(id), {
      project: () => this.project!, tempo: this.tempo(), pass: () => this.loopPass, loopEndTick: this.plan.loop ? this.plan.endTick : null,
      clicks: this.project.metronome && this.masterTap ? metronome(this.project, monitor.clicks ?? this.masterTap) : undefined,
    });
    for (const clip of this.set) this.scheduled.launch(clip);
    this.eventSig = this.currentEventSig();
    // song mode with no loop region: finish at the end of the arrangement instead of running on in silence
    if (this.plan.stopAtTick !== null) {
      const transport = Tone.getTransport();
      this.endId = transport.schedule((time) => {
        Tone.getDraw().schedule(() => { if (this.playing && !this.set.length) this.finishSong(); }, time);
      }, `${this.plan.stopAtTick}i`);
    }
  }

  // ---------- transport ----------
  /** `countInBars`: that many bars of clicks first */
  async play(fromTick?: number, countInBars = 0): Promise<void> {
    const order = ++this.order;
    await this.init();
    await this.ensureRunning();
    if (!this.project || order !== this.order) return; // stopped, or asked again, while the engine was starting
    this.applyProject(this.project); // always re-sync transport settings; sig checks keep it cheap
    if (!this.graph) this.rebuildGraph();
    this.listenForLoops();
    const transport = Tone.getTransport();
    let tick = fromTick ?? transport.ticks;
    // a loop region you're not inside would snap you straight back into it: release it instead
    if (startReleasesLoop(this.plan, tick)) this.releaseLoop();
    tick = startTickFor(this.plan, tick); // at/after the song's end → from the top; inside the pattern
    const already = this.playing;
    if (already) this.releaseAllVoices();
    else this.loopPass = 0;
    transport.ticks = tick;
    this.clearSchedule();
    this.scheduleAll();
    this.playing = true;
    this.cancelCountIn?.();
    this.cancelCountIn = null;
    if (already) return this.pickUp();
    if (countInBars > 0 && this.masterTap) {
      const clicksAt = Tone.now() + 0.1, counted = { ...this.project, bpm: bpmAt(this.tempo(), tick) };
      this.startedAt = { time: clicksAt + countInSeconds(counted, countInBars), tick };
      this.cancelCountIn = countInClicks(counted, this.masterTap, countInBars, clicksAt);
    } else this.startedAt = { time: Tone.now(), tick };
    transport.start(this.startedAt.time, `${tick}i`);
    this.scheduled?.start(tick, this.startedAt.time);
  }

  get countingIn(): boolean {
    return this.playing && this.cancelCountIn !== null && Tone.now() < this.startedAt.time;
  }

  /** turn the song loop region off (host updates the project; transport follows immediately) */
  private releaseLoop(): void {
    this.onLoopReleased?.();
    if (this.plan.kind === "region") {
      // the host normally re-applies the project synchronously; make sure either way
      this.plan = { ...this.plan, kind: "none", loop: false, stopAtTick: this.project ? planLoop({ ...this.project, loop: { ...this.project.loop, enabled: false } }, "song", null).stopAtTick : null };
      Tone.getTransport().loop = false;
    }
  }

  private finishSong(): void {
    this.stop();
    this.onSongEnd?.();
  }

  /** loop wraps: cut audio clips that would ring past the loop end, resume ones spanning its start */
  private listenForLoops(): void {
    if (this.loopListening) return;
    this.loopListening = true;
    Tone.getTransport().on("loop", (time: number) => {
      this.loopPass++;
      if (this.playing) this.scheduled?.wrap(time, this.plan.startTick);
    });
  }

  pause(): void {
    this.order++;
    if (!this._initialized) return;
    if (this.countingIn) return this.stop(); // nothing has played yet: call it off
    Tone.getTransport().pause();
    this.playing = false;
    this.scheduled?.cut();
    if (this.graph && this.project) syncEffects(this.graph.mixer, this.project, null, Tone.now());
    this.releaseAllVoices();
  }

  stop(): void {
    this.order++;
    if (!this._initialized) { this.set = []; this.performing = false; return; }
    const transport = Tone.getTransport();
    this.cancelCountIn?.();
    this.cancelCountIn = null;
    const performed = this.performing, heard = performed ? Math.max(0, Math.round(transport.getTicksAtTime(this.audioTime))) : 0;
    this.set = [];
    this.performing = false;
    transport.stop();
    transport.ticks = 0;
    this.playing = false;
    this.scheduled?.restoreAutomation();
    if (this.project && transport.bpm.value !== this.project.bpm) transport.bpm.value = this.project.bpm;
    this.applyLoopSettings();
    if (this.graph && this.project) syncEffects(this.graph.mixer, this.project, null, Tone.now());
    this.clearSchedule();
    this.releaseAllVoices();
    if (performed) {
      for (const c of this.log) if (c.startTick >= heard) c.endTick = c.startTick; // it never came in
      this.onSetEnd?.(heard);
    }
  }

  seek(tick: number): void {
    if (this.countingIn || (this.performing && this.playMode === "pattern")) return; // a set only goes forward
    const transport = Tone.getTransport();
    const wasPlaying = this.playing;
    if (startReleasesLoop(this.plan, tick)) this.releaseLoop();
    if (wasPlaying) {
      this.scheduled?.cut();
      this.releaseAllVoices();
    }
    transport.ticks = Math.max(0, tick);
    if (wasPlaying) {
      this.clearSchedule();
      this.scheduleAll();
      this.pickUp();
    }
  }

  private releaseAllVoices(): void {
    if (!this.graph) return;
    for (const inst of this.graph.instruments.values()) inst.releaseAll();
    for (const p of this.graph.drumPlayers.values()) p.releaseAll();
  }

  get positionTicks(): number {
    if (!this._initialized) return 0;
    const ticks = Tone.getTransport().ticks, { loop, startTick, endTick } = this.plan;
    // the transport only goes round when the page gets to it: on a busy one it reads on past the end for a moment
    return loop && this.playing && ticks >= endTick && endTick > startTick ? startTick + ((ticks - startTick) % (endTick - startTick)) : ticks;
  }

  // ---------- patterns started by hand (clip launcher) ----------
  /** started patterns that are playing, about to, or about to stop; they play over the song, or instead of the rack's pattern in pattern mode */
  private set: SetClip[] = [];
  /** everything started since the transport was, with where it began and ended */
  private log: SetClip[] = [];
  /** on from the first started pattern until stop: with all of them stopped the clock runs on, ready for the next */
  performing = false;
  private opening: Promise<void> | null = null;
  get launched(): readonly SetClip[] { return this.set; }
  get launchLog(): readonly SetClip[] { return this.log; }

  /** the next multiple of `every` ticks that can still be played in time */
  nextTick(every: number): number {
    return Math.ceil((Tone.getTransport().getTicksAtTime(Tone.now() + 0.03) + 1) / every) * every;
  }
  /** the tick that is being heard */
  get heardTick(): number { return this._initialized ? Math.max(0, Tone.getTransport().getTicksAtTime(this.audioTime)) : 0; }

  private get bar(): number { return this.project ? ticksPerBar(this.project.timeSignature) : 384; }

  /** Start a pattern on a track at the next bar (or other step of `every` ticks), in place of the one started there before.
   *  From a standstill it starts at once. Returns the tick it begins at. */
  launchPattern(trackId: string, patternId: string, every = this.bar, channelIds?: string[]): Promise<number> {
    return this.launch([{ trackId, patternId, channelIds }], [], { every });
  }

  /** Start patterns together, and stop the tracks in `halts` at the same moment: at tick `at`, or the next step of `every` ticks. */
  async launch(parts: Pick<SetClip, "trackId" | "patternId" | "channelIds" | "slot">[], halts: string[] = [], when: { every?: number; at?: number } = {}): Promise<number> {
    if (this.opening) await this.opening; // started a moment ago, and not running yet: this one follows on the beat
    const clips = (startTick: number): SetClip[] => parts.map((p) => ({ ...p, startTick, endTick: null }));
    if (!this.playing) {
      if (!parts.length) return 0;
      this.set = clips(0);
      this.log = [...this.set];
      this.performing = true;
      this.opening = this.play(0).finally(() => { this.opening = null; });
      await this.opening;
      return 0;
    }
    const at = Math.max(when.at ?? 0, this.nextTick(when.at === undefined ? when.every ?? this.bar : 1));
    if (!this.performing) this.log = [];
    const looping = !this.performing && this.plan.loop;
    this.performing = true;
    for (const key of [...parts.map((p) => p.trackId), ...halts]) this.haltTrack(key, 1, at);
    const added = clips(at);
    this.set.push(...added);
    this.log = [...this.log.slice(-5000), ...added];
    if (looping) { // the transport has to run on instead of going round
      this.applyLoopSettings();
      this.clearSchedule();
      this.scheduleAll();
      this.pickUp();
    } else for (const c of added) this.scheduled?.launch(c);
    return at;
  }

  /** Stop what was started on a track, at the next bar. Returns that tick, or null when nothing was playing there. */
  haltTrack(trackId: string, every = this.bar, at = this.nextTick(every)): number | null {
    const now = this.heardTick;
    this.set = this.set.filter((c) => c.endTick === null || c.endTick > now); // long over: forget them
    let found = false;
    for (const c of this.set.filter((x) => x.trackId === trackId)) {
      if (c.startTick >= at) { // waiting to come in, and no longer wanted
        if (this.scheduled) this.scheduled.cancel(c); else c.endTick = c.startTick;
        this.set = this.set.filter((x) => x !== c);
        found = true;
      } else if (c.endTick === null || c.endTick > at) {
        if (this.scheduled) this.scheduled.halt(c, at); else c.endTick = at;
        found = true;
      }
    }
    return found ? at : null;
  }

  // ---------- live interaction ----------
  /** Audition a note immediately (piano roll click, keyboard play). */
  async auditionNote(channelId: string, pitch: number, durSec = 0.4, velocity = 0.9): Promise<void> {
    await this.init();
    await this.ensureRunning();
    if (!this.graph) this.rebuildGraph();
    const t = Tone.now() + 0.02;
    const inst = this.graph?.instruments.get(channelId);
    if (inst) inst.triggerAttackRelease(pitch, durSec, t, velocity);
    else this.graph?.drumPlayers.get(channelId)?.trigger(t, velocity);
  }

  /** Play a key by hand: it sounds at once and holds until noteOff. Returns the audio time it started at. */
  noteOn(channelId: string, midi: number, velocity = 0.8): number | null {
    if (this._initialized && this.graph) {
      void this.ensureRunning();
      return this.live.noteOn(channelId, midi, velocity);
    }
    const key = `${channelId}|${midi}`;
    this.waiting.add(key);
    void this.init().then(() => {
      if (!this.graph) this.rebuildGraph();
      if (this.waiting.delete(key)) this.live.noteOn(channelId, midi, velocity);
    });
    return null;
  }
  noteOff(channelId: string, midi: number): void {
    this.waiting.delete(`${channelId}|${midi}`);
    this.live.noteOff(channelId, midi);
  }
  /** Hit a drum or sample pad: it sounds at once. A sample plays whole unless given a length. */
  hitPad(channelId: string, velocity = 0.95, pitch = 60, durSec?: number): number | null {
    if (!this._initialized || !this.graph) { void this.auditionNote(channelId, pitch, durSec ?? 0.4, velocity); return null; }
    void this.ensureRunning();
    return this.live.hit(channelId, velocity, pitch, durSec);
  }
  allNotesOff(): void {
    this.waiting.clear();
    this.live.allNotesOff();
  }
  bend(channelId: string, semitones: number): void { this.live.bend(channelId, semitones); }
  mod(channelId: string, amount: number): void { this.live.mod(channelId, amount); }

  /** the audio clock, seconds */
  get audioTime(): number { return this._initialized ? Tone.getContext().rawContext.currentTime : 0; }
  /** seconds between the audio clock and the ear */
  get outputLatency(): number {
    const ctx = this._initialized ? (Tone.getContext().rawContext as AudioContext) : null;
    return ctx ? (ctx.outputLatency || 0) + (ctx.baseLatency || 0) : 0;
  }
  /** seconds positionTicks runs ahead of the audio clock */
  get lookAhead(): number { return Tone.getContext().lookAhead; }

  /** Preview an arbitrary buffer (sample browser). Returns a stop function. */
  previewBuffer(buf: AudioBuffer): () => void {
    void this.ensureRunning();
    const src = new Tone.ToneBufferSource({ url: buf as any });
    const g = new Tone.Gain(0.9);
    src.connect(g);
    g.connect(this.destination());
    src.start();
    src.onended = () => { try { src.dispose(); g.dispose(); } catch {} };
    return () => { try { src.stop(); } catch {} };
  }

  setMixerParam(mixerChannelId: string, param: "volumeDb" | "pan" | "mute", value: number | boolean): void {
    const nodes = this.graph?.mixer.get(mixerChannelId);
    if (!nodes) return;
    if (param === "volumeDb") nodes.volume.volume.value = value as number;
    else if (param === "pan") nodes.panner.pan.value = value as number;
    else if (param === "mute") nodes.post.gain.value = value ? 0 : 1;
  }

  setEffectParam(mixerChannelId: string, effectId: string, param: string, value: number): void {
    this.effectSlot(mixerChannelId, effectId)?.set(param, value);
  }

  /** The live copy of one effect (editors read its spectrum). */
  effectSlot(mixerChannelId: string, effectId: string): EffectSlot | null {
    const at = this.project?.mixer.channels.find((c) => c.id === mixerChannelId)?.effects.findIndex((f) => f.id === effectId) ?? -1;
    return this.graph?.mixer.get(mixerChannelId)?.effects[at] ?? null;
  }

  setInstrumentParam(channelId: string, param: string, value: number): void {
    this.graph?.instruments.get(channelId)?.set({ [param]: value });
  }

  /** the instrument playing a rack channel right now (panels that draw what it is doing) */
  instrumentOf(channelId: string): InstrumentInstance | null {
    return this.graph?.instruments.get(channelId) ?? null;
  }

  getMeterDb(mixerChannelId: string): number {
    return this.graph?.mixer.get(mixerChannelId)?.meter?.getValue() ?? -Infinity;
  }

  private taps = new Map<object, Tap>();
  private tapData = new Float32Array(1024);
  /** the loudest of these rack channels right now, in dB (channels have no meter of their own until someone looks) */
  channelsDb(channelIds: readonly string[]): number {
    let peak = 0;
    for (const id of channelIds) {
      const strip = this.graph?.strips.get(id);
      if (!strip) continue;
      let tap = this.taps.get(strip);
      if (!tap) {
        this.taps.set(strip, (tap = tapOf(strip.pan, 1024)));
      }
      tap.node.getFloatTimeDomainData(this.tapData);
      for (const v of this.tapData) if (Math.abs(v) > peak) peak = Math.abs(v);
    }
    return peak > 0 ? 20 * Math.log10(peak) : -Infinity;
  }

  status(): EngineStatus {
    const ctx = this._initialized ? (Tone.getContext().rawContext as AudioContext) : null;
    return {
      running: this._initialized,
      playing: this.playing,
      positionTicks: this.positionTicks,
      sampleRate: ctx?.sampleRate ?? 0,
      outputLatencyMs: ctx ? Math.round(((ctx.outputLatency ?? 0) + ctx.baseLatency) * 1000) : 0,
      masterPeakDb: this.meterData.peak > 0 ? 20 * Math.log10(this.meterData.peak) : -Infinity,
      masterRmsDb: this.meterData.rms > 0 ? 20 * Math.log10(this.meterData.rms) : -Infinity,
      clipped: this.meterData.clipped,
      contextState: ctx?.state ?? "closed",
    };
  }

  resetClip(): void {
    this.meterData.clipped = false;
    this.meterNode?.port.postMessage("reset"); // clear the worklet-side latch too
  }

  private analyser: AnalyserNode | null = null;
  /** Shared FFT analyser on the master bus (visualizers). Null until engine init. */
  getAnalyser(): AnalyserNode | null {
    if (!this.masterTap) return null;
    if (!this.analyser) {
      const raw = (this.masterTap.context.rawContext as unknown as AudioContext);
      this.analyser = raw.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.smoothingTimeConstant = 0.75;
      (this.masterTap.output as unknown as AudioNode).connect(this.analyser);
    }
    return this.analyser;
  }

  private vizTap: { mono: AnalyserNode; left: AnalyserNode; right: AnalyserNode; sampleRate: number } | null = null;
  /** Visualizer taps on the master bus: a 2048-point mono analyser plus left/right time-domain
   * analysers for the stereo scope. Null until engine init. */
  getVizTap(): { mono: AnalyserNode; left: AnalyserNode; right: AnalyserNode; sampleRate: number } | null {
    if (!this.masterTap) return null;
    if (!this.vizTap) {
      const raw = this.masterTap.context.rawContext as unknown as AudioContext;
      const out = this.masterTap.output as unknown as AudioNode;
      const mono = raw.createAnalyser();
      mono.fftSize = 2048;
      mono.smoothingTimeConstant = 0.5;
      mono.minDecibels = -110;
      mono.maxDecibels = -10;
      const split = raw.createChannelSplitter(2);
      const left = raw.createAnalyser(), right = raw.createAnalyser();
      left.fftSize = right.fftSize = 2048;
      out.connect(mono);
      out.connect(split);
      split.connect(left, 0);
      split.connect(right, 1);
      this.vizTap = { mono, left, right, sampleRate: raw.sampleRate };
    }
    return this.vizTap;
  }

  private recordDest: MediaStreamAudioDestinationNode | null = null;
  /** A MediaStream of the master output (for recording visualizer videos with sound). */
  getOutputStream(): MediaStream | null {
    if (!this.masterTap) return null;
    if (!this.recordDest) {
      const raw = this.masterTap.context.rawContext as unknown as AudioContext;
      this.recordDest = raw.createMediaStreamDestination();
      (this.masterTap.output as unknown as AudioNode).connect(this.recordDest);
    }
    return this.recordDest.stream;
  }
}

export const engine = new AudioEngine();
