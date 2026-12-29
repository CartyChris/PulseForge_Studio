# PulseForge Studio — Architecture

## Overview

```
┌────────────────────────────── Browser ──────────────────────────────┐
│  React 18 + TypeScript (strict) + Vite            Zustand store     │
│  ┌──────────┐ ┌───────────┐ ┌──────────┐ ┌────────────────────────┐ │
│  │ UI views │→│ commands  │→│  store   │→│  engine (Tone.js)      │ │
│  │ (10 tabs)│ │ (Zod-     │ │ undo/redo│ │  transport·graph·      │ │
│  └──────────┘ │ validated)│ │ autosave │ │  instruments·effects   │ │
│               └───────────┘ └────┬─────┘ │  AudioWorklet meter    │ │
│                                  │       └───────────┬────────────┘ │
│               ┌──────────────────┴───┐   ┌───────────┴────────────┐ │
│               │ storage: IndexedDB   │   │ offline render         │ │
│               │ meta + OPFS blobs    │   │ (same event builder)   │ │
│               │ (IDB fallback)       │   │ → WAV encode           │ │
│               └──────────────────────┘   └────────────────────────┘ │
│         Web Workers: waveform peaks · transient/BPM analysis        │
└───────────────────────────────┬─────────────────────────────────────┘
                                │ /api (fetch + SSE)  — no keys in FE
┌───────────────────────────────┴─────────────────────────────────────┐
│  Fastify backend (Node 20+, TypeScript, tsx)                        │
│  routes (Zod-validated) · provider adapters (10) · job manager      │
│  SSE events · secrets store (chmod 600) · ZIP inspect/extract       │
│  rate limiting · size limits · secret redaction                     │
│  Production: also serves dist/ so one process runs everything       │
└─────────────────────────────────────────────────────────────────────┘
```

## Source layout

```
shared/     schemas + pure logic used by BOTH frontend and backend
  project.ts       versioned project schema (Zod), migrations, factories
  time.ts          PPQ=96 musical time, bars/beats/steps/ticks/seconds,
                   snapping, swing, euclidean patterns, scales/chords
  commands.ts      DAW command schema (AI edit plans) — the ONLY way AI
                   mutates a project
  composition.ts   versioned AI composition schema + validation
  wav.ts           WAV encode/decode + peak analysis (pure, node-testable)
  tempo.ts         tempo map: ticks <-> seconds when the tempo is automated
  loudness.ts      LUFS and true peak; limiter.ts, dither.ts, flac.ts, mp3.ts: export
  share-codec.ts   a whole song in a link, and what is refused when one comes in
src/
  engine/          Tone.js audio engine
    engine.ts      singleton: context, transport sync, PAT/SONG play modes,
                   metering worklet, asset buffers
    graph.ts       project → live audio graph (mixer strips, sends, ducking,
                   instruments, drum players)
    scheduler.ts   plays an event list on a graph: a few bars ahead (live) or
                   all at once (export)
    stereo-pan.ts  the pan knob of every strip and rack channel
    events.ts      project → flat tick-stamped event lists (shared by live
                   playback AND offline export — what you hear is what renders)
    render.ts      offline render → Float32 channels (encoding: src/workers)
    instruments.ts 32 engines, 189 presets; voice.ts: the voices most of them play
    forge/         Forge, the wavetable synth (sound: public/worklets/forge-synth.js)
    kits.ts        29 drum kits, 30 roles each, synthesized via dsp.ts
    dsp.ts         pure Float32 synthesis (kicks, snares, hats, risers…)
    sampler.ts     SamplerInstrument: ADSR, filter, loop, portamento, reverse
    effects.ts     31 effect types + 21 chains; fx/: slots, tempo sync, the newer
                   effects
    master-meter.ts, monitor.ts, reference.ts, mix-check.ts: the Master panel
    recorder.ts    getUserMedia recording, takes, latency compensation
    analysis.ts    transient/BPM/key/silence detection (worker-backed)
  state/
    store.ts       Zustand: project + selection + UI, undo/redo, autosave
    commands.ts    command reducer (validated, atomic, undoable)
    composition.ts AI composition → project insertion
  storage/
    db.ts          IndexedDB wrapper
    blobs.ts       OPFS blob store with IndexedDB fallback (probe-verified)
    projects.ts    save/load/recovery/templates/portable .pfproj (fflate)
    versions.ts    version history (a database of its own); auto-backup.ts
  ui/              React views (TransportBar, ChannelRack, PianoRoll,
                   Playlist, Mixer, AudioEditor, Recording, AIAssistant,
                   SoundLab, ResourceHub, InstrumentEditor, Browser,
                   Inspector, CommandPalette, ProjectMenu)
  host/adapter.ts  HostPlatformAdapter interface + StandaloneHostAdapter
  workers/         waveform/analysis and export-encoding web workers
  shortcuts.ts     every keyboard shortcut in one table
server/
  index.ts         Fastify bootstrap (serves dist/ in production)
  routes.ts        all /api endpoints, Zod request/response validation
  providers.ts     10 AI provider adapters (capability-based)
  jobs.ts          generation job manager + SSE fanout + cancellation
  secrets.ts       key storage (~/.pulseforge/secrets.json, chmod 600),
                   env-var loading, log redaction
  ziputil.ts       ZIP inspection/extraction with traversal rejection
  prompts.ts       system prompts for compose/edit/lyrics/mix/analysis
integrations/aios-adapter/   documented AIOSHostAdapter stub (see
                   AI_OS_INTEGRATION_GUIDE.md)
e2e/               Playwright suite (full-song lifecycle, audibility
                   regression, mocked mic, AI plan apply/reject)
```

## Key decisions

- **One shared event builder.** `events.ts` expands clips/patterns into tick-stamped
  events for both live playback and offline export. The WAV you export is scheduled
  by exactly the code you monitored.
- **PAT/SONG play modes.** Pattern mode schedules the active rack pattern as a
  virtual looping clip; song mode plays the playlist. FL-style workflow, one code path.
- **Audio clock only.** All musical timing runs on Tone's lookahead scheduler over
  the Web Audio clock (PPQ 96). JS timers only debounce UI-triggered reschedules.
- **Engine settings idempotence.** `engine.init()` re-applies the current project
  after context creation and `play()` re-syncs every time — transport settings can
  never be lost to init-ordering races (this was the launch-day bug; see WORKLOG).
- **Commands, not code.** AI edits arrive as Zod-validated `DawCommand[]`; the
  reducer applies them atomically (all-or-nothing) and undoably. No eval, ever.
- **Playhead outside React.** A dedicated `usePlayhead` store updates from a rAF
  loop; heavy views subscribe at quantized resolutions (e.g. per-16th) so the
  Playlist never re-renders per tick.
- **Non-destructive audio.** Clip edits are parameter changes (offset/fades/reverse/
  pitch/stretch); slicing creates new assets; originals stay in blob storage.
- **Secrets never reach the frontend.** The browser talks only to `/api`; provider
  keys live in env vars or a chmod-600 JSON store; logs pass through a redactor.

- **Stereo all the way.** Browsers' and Tone's panners fold their input to mono unless told otherwise. `StereoPan`
  (strips, rack channels) keeps two channels, with a make-up gain so centred sound has the level it always had;
  `AutoPan` turns the two sides up and down in turn. A browser test plays a sides-only signal through every effect.
- **A window of events, not the whole song.** Live, `scheduler.ts` puts four bars on the transport and adds the next
  stretch halfway through, so pressing play is quick in a long song. An export hands the same groups of events to the
  same code in one go, with a breath now and then so the page keeps drawing.
- **One tempo map.** `shared/tempo.ts` turns tempo automation into short steps, so ticks and seconds convert exactly for
  playback, exports, durations and MIDI files. At most once a beat, and at the last change, the scheduler tells effect
  slots and instruments the tempo; synced delay times and speeds glide there on the audio clock.
- **Effect slots.** Each effect sits in a slot (`fx/slot.ts`) that does bypass and dry/wet as short crossfades, keeps the
  dry side as late as the wet one, turns note lengths into seconds, and passes on where the bar is. An effect that can't
  start lets the sound through.
- **Forge is one file.** `public/worklets/forge-synth.js` has no imports: the audio thread runs it, the panel draws waves
  with it and the unit tests render it in Node. The page only sends notes and numbers, each with its exact audio frame.
  Without AudioWorklet, a simpler synth plays instead (OTT and ducking have stand-ins too).
- **Versions.** `storage/versions.ts` keeps earlier states of every song in a database apart from the projects:
  compressed, identical states stored once, at most 80 MB, thinned with age. Audio is referenced, and those references
  keep it from being cleaned up.
- **Two exports of one song are the same to the ear, not to the bit.** Everything random is seeded and every event has its
  exact time. But where three or more sounds meet in one Web Audio node, Chrome adds them up in no fixed order, and
  floating-point sums depend on the order: differences between two renders measured -103 dB or less at the most, far
  below what 16 bits can hold. One or two connections, or a chain of them, repeat exactly.
- **Offline.** `scripts/sw.js` keeps every file of a build except the sampled instruments (kept when first played), so a
  new worklet, worker or page is included by itself. `e2e/offline.spec.ts` opens the studio, plays Forge and exports
  with no connection.

## Data flow: a note from click to sound

1. PianoRoll pointer handler → `setNotes` → store `update()` (undo snapshot).
2. Store calls `engine.applyProject(next)`; a structural signature decides whether
   the graph rebuilds; if playing, a 120 ms debounced reschedule refreshes events.
3. `scheduleAll()` → `buildEventList(project, {patternId?})` → `scheduleEvents`
   registers transport callbacks for the coming bars.
4. Callback fires ahead of the audio clock → instrument/drum player `triggerAttackRelease`
   → channel gain/pan → mixer strip (effect slots → duck → volume → pan → post) → sends/master
   → master tap → destination + AudioWorklet meter.

## Performance notes (targeting M4 Pro, but frugal everywhere)

Cached drum buffers; pooled per-voice nodes with disposal on `onended`;
worker-side waveform peaks with LRU cache; virtualized long lists; bounded undo
(80 snapshots); object-URL lifecycle tracking; cancellable analysis and AI jobs;
`content-visibility` on heavy panels; quantized playhead subscriptions.
