# PulseForge Studio — Worklog

Living log of decisions, stages, and verification. Newest entries appended per stage.

## Repository inspection (2026-07-19)

`All Finished Apps/` was empty (only `.claude/settings.local.json`). No reusable
components, audio utilities, backend services, or provider code existed. Everything
below is built from scratch.

Subagent note: the spec recommends delegating to specialized subagents. This build is
executed inline in one session for coherence — a DAW's engine, schema, and UI are too
tightly coupled for cold-context agents to build pieces independently without expensive
re-derivation. The stage map below plays the role of the specialist split.

## Stage map

| # | Stage | Expected checkable output |
|---|-------|---------------------------|
| S0 | Scaffold: package.json, tsconfigs (strict), eslint, vite, vitest, playwright, scripts, launcher | `npm install` + `npm run typecheck` pass |
| S1 | Shared core: musical time, project schema v1 (Zod), note schema, AI command schema, composition schema, migrations | unit tests green |
| S2 | Audio engine: Tone.js transport (audio-clock), synthesized drum kits, sampler, subtractive/FM/pad/pluck synths, piano/EP/bass presets, 19 effects, pattern & clip scheduling, metronome, offline render + WAV encode | WAV encoder + scheduling unit tests green; live render verified in e2e |
| S3 | Storage: IndexedDB metadata, OPFS blobs w/ IDB fallback, save/load/save-as/recent/duplicate/templates/autosave, portable archive | vitest (fake-indexeddb) green |
| S4 | Backend: Fastify + Zod, health/providers/ai/jobs/assets/SSE, 10 provider adapters, secrets, redaction, rate-limit, zip safety | node unit tests incl. traversal + redaction green |
| S5 | Frontend: shell, transport bar, Channel Rack, Piano Roll, Playlist, Mixer, Audio Editor, browser, inspector, undo/redo, shortcuts, palette | typecheck + manual smoke + e2e |
| S6 | Recording: input select, metering, count-in, punch, loop record, takes, comping, latency cal, 11 vocal presets | mocked-mic e2e |
| S7 | AI: Production Assistant (edit-plan flow + Reversible Autopilot), Sound Lab jobs, Resource Hub + pack importer, host adapter | integration tests w/ mocked provider |
| S8 | Export: WAV master/stems/region (rate/depth/normalize/tail), MIDI import/export, portable project | e2e verifies WAV header, duration, non-silence |
| S9 | Tests + launcher + verify chain | `npm run verify` green |
| S10 | Docs (13 files), TODO sweep, skeptical review, manual acceptance scenario | VERIFICATION_REPORT.md complete |

## Key decisions

- **Single npm package.** No workspaces; `src/` frontend, `server/` backend (run via
  project-local `tsx`), `shared/` isomorphic schemas. Two tsconfigs (DOM vs node).
- **One production process.** The Fastify backend serves `dist/` statically, so
  `Start PulseForge.command` starts exactly one server. Dev mode runs Vite + backend
  with an `/api` proxy.
- **Tone.js is the audio substrate.** Tone.Transport is the audio-clock master
  (lookahead scheduler on AudioContext time — not JS timers). Tone instruments/effects
  are wrapped behind our own typed instrument/effect registry so the project format
  never references Tone types directly.
- **All bundled sounds are synthesized programmatically** at runtime (documented in
  BUNDLED_AUDIO_LICENSES.md) — zero licensing ambiguity, zero download.
- **Offline export** uses Tone.Offline with the same scheduling code as live playback.
- **Ports:** 7800 frontend/static, 7801 API (dev), e2e uses 7802/7803.
- **Secrets:** env vars take precedence; otherwise `~/.pulseforge/secrets.json`
  (chmod 600). Never sent to or bundled in the frontend.
- **AI edits** are Zod-validated commands dispatched through the same undoable command
  bus the UI uses. No eval, no arbitrary code.

## Stage log

- **S0 done (2026-07-19):** scaffold + scripts + launcher written; `npm install`,
  `typecheck`, `lint` pass (verified below in stage entries).

## 2026-07-19 — Launch-failure investigation (user report: "does not launch or work")
Verified server boot, health, static serving all fine; failure was runtime-audio, found via live browser probes:
1. **Silent playback (P0)** — `buildEventList` only expanded Playlist clips; a fresh project has an empty
   Playlist, so Channel Rack playback was pure silence. Fix: FL-style PAT/SONG play modes; pattern mode
   schedules the active rack pattern as a virtual looping clip (engine.setPlayContext + transport loop).
2. **Transport settings dropped (P0, the deep one)** — App mount calls engine.init() async; applyProject()
   calls made before init early-returned, so BPM/loop never reached the transport (played at default 120,
   no loop, events one-shot). Fix: init() re-applies this.project once initialized; play() always re-syncs.
   Diagnosed by dumping Tone transport internals live (PPQ 96 ✓ ours, bpm 120 ✗ default).
3. **Master meter dead** — (a) native AudioWorkletNode constructor rejects Tone's standardized-audio-context;
   use toneCtx.addAudioWorkletModule/createAudioWorkletNode. (b) a worklet with an unconnected output is
   never pulled by the graph; routed through Gain(0) → destination. Clip latch now resettable via port msg.
4. **Stale-closure step toggling** — rapid same-tick step clicks overwrote each other; compute next steps
   inside the store updater.
Verification (real click path): peak 0.451, meter 86%, bpm 90, loop on, onsets on the 8th-note grid.

## 2026-07-19 (later) — FL parity, iOS, docs, final verification
- Piano Roll: fixed gesture undo (pushUndo records true pre-drag state), widened
  resize grab zone (6px → ≤12px adaptive), alt-drag clone, hover cursors, pan lane
  alongside velocity, arrow-key nudge/⇧octave, P/B tool keys, ⌘D note duplicate,
  default zoom 0.5→1.5 px/tick, auto-scroll to musical center. Verified live with
  real pointer input (draw → move → resize → undo → redo).
- iOS/iPhone: viewport-fit=cover + PWA metas + 100dvh; safe-area insets;
  touch-action rules (manipulation on controls, none on gesture canvases);
  ≤760px phone layout + coarse-pointer sizing; audio unlock re-attempted on every
  sound-producing entry point (init-outside-gesture no longer bricks audio);
  PF_HOST=0.0.0.0 LAN mode with loud secure-context warning. Verified at 375×812.
- Launcher: detects an already-running PulseForge (opens it) vs a foreign port
  owner (clear PF_PORT advice).
- e2e: added pattern-mode audibility regression test (real button, analyser
  threshold, BPM + loop assertions). Suite now 7 tests.
- Docs: all 13 deliverables written. Skeptical sweep: no TODO/FIXME markers, no
  mocks outside tests, no key patterns in dist, secrets 0600.
- FINAL: npm run verify green — lint ✓ typecheck ✓ 88/88 unit ✓ build ✓ 7/7 e2e ✓.

## Post-V1 feature round 2 (2026-07-20)
- Granular pitch/time-stretch: audio clips with stretch≠1 now use Tone.GrainPlayer (rate=1/stretch, detune=pitch·100¢) — pitch and stretch fully independent; stretch=1 keeps the cheaper repitch buffer-source path.
- Experimental hum-to-MIDI: `extractMelody()` in engine/analysis.ts (autocorrelation 80–800 Hz, octave-error guard, RMS gate); "♪ To MIDI ⚗" button in Audio Editor creates a synth channel + pattern. Unit test (3-note sine) + live browser test (transcribed 69/72/76 exactly).
- Project Notes: `notes` field in project schema (defaulted, no migration needed), editable in Inspector, travels with portable export.
- Mix suggestions now require a one-line "why:" rationale per suggestion (server/prompts.ts).
- SKIPPED (need external models/infra, documented for handoff): stem separation, live collaboration.
- Verify: typecheck ✓ lint ✓ 90/90 tests ✓ build ✓ live smoke ✓

## PulseTune (autotune) + Settings round (2026-07-20)
- PulseTune experimental pitch correction: pitchCorrect() DSP in engine/analysis.ts
  (autocorrelation f0 → snap-to-scale → period-synchronous variable-rate retune, crossfaded).
  Honestly labeled — not professional Auto-Tune. Non-destructive (always a new asset).
  UI: card in Recording tab + modal in Audio Editor. Presets: Natural/Tight/Hard-Tune.
  Controls: key, scale, retune speed (0=hard), strength, humanize. 3 unit tests.
- AI can drive autotune: new "pulseTune" validated command (schema + reducer no-op + prompt doc);
  assistant applyPlanWithAudio() runs the async DSP before dispatching the rest of a plan
  (works in preview-approve AND autopilot). applyPulseTune exposed on window.__pulseforge.
- Recording enhancements: auto-trim silence (50ms pad) + auto-normalize toggles → clean asset,
  dry original ALWAYS preserved; clip start shifts to compensate for trimmed head.
- Settings modal (⚙ in topbar): accent color (6 presets + custom picker → --ember CSS var),
  interface scale, reduced motion. Persists to localStorage, restored on load via initUiPrefs().
- Verify: typecheck ✓ lint ✓ 93/93 tests ✓ build ✓ live smoke ✓ (PulseTune 429→438Hz end-to-end,
  Settings accent applied + persisted).

## Stem Extractor round (2026-07-20)
- Stem Extractor (FL-style, AI-powered): split any project asset into vocals/drums/bass/other.
  Backend: POST /api/ai/separate-stems → tracked job; new Replicate provider adapter
  (real public API: /v1/predictions with a user-configured stem-separation model version,
  e.g. a Demucs build — no invented endpoints, model hash pasted from replicate.com).
  Per-stem results saved as backend assets on the job (job.stems map), SSE progress.
- Frontend: StemExtractor panel in Sound Lab + "Stems ✂" modal in Audio Editor.
  Explicit upload-consent checkbox (audio leaves the machine — spec's cloud-disclosure rule),
  live job card w/ cancel, then "Import Stems into Project": each stem becomes a project
  asset and (optionally) lands on its own color-coded Playlist track.
- Server tests: rejects non-stem providers; mocked-replicate job completes with 4 stems,
  each downloadable via /api/assets/:id.

## Feature round 3 — effects, note tools, pattern generators (2026-07-21)
- **7 new mixer effects** (26 total): Multiband Compressor, Auto-Pan, Ping-Pong Delay,
  Auto-Wah, Pitch Shifter, Vibrato, Ring Mod / Frequency Shifter. All real Tone nodes with
  editable params; added to EffectTypeSchema so they save/load and are AI-addressable.
- **11 new Piano Roll note tools** (shared/notetools.ts, pure + unit-tested): Strum, Flam,
  Roll (note repeat), Velocity ramp up/down, Snap-to-Key, Harmonize, Invert, Reverse
  (retrograde), Staccato, Fix Overlaps. Operate on selection, or all notes when none selected.
- **7 new Channel Rack generators** (shared/patterntools.ts, pure + unit-tested): end-of-bar
  Fill, Ghost notes, Polyrhythm, Accent, Thin, Reverse, Shift ±1 step. Seeded PRNG so
  generated patterns are reproducible.
- Debug/host surface now exposes EFFECT_DEFS, INSTRUMENT_PRESETS, DRUM_KITS, notetools,
  patterntools on window.__pulseforge (useful for the future AI OS adapter).
- **Two real bugs caught by live browser verification** (node can't instantiate Tone nodes):
  1. PRE-EXISTING: Delay's `time` param max (1.5s) exceeded Tone.FeedbackDelay's default
     1s maxDelay — dragging the slider past 1s threw a RangeError. Fixed via maxDelay: 2.
  2. New Auto-Wah set baseFrequency/sensitivity as if they were signals; they're plain
     properties on Tone.AutoWah. Fixed.
- Verify: typecheck ✓ lint ✓ 125/125 tests (13 files) ✓ build ✓
  live: 26/26 effects instantiate + survive every param at min/max/default ✓
  live: Strum spreads a chord to 0/12/24 ticks, Roll multiplies notes, Vel↗ ramps,
  Snap/Harmonize/Reverse all fire, 7/7 rack generators present, Fill mutates steps ✓

# PulseForge Studio 2.0 — "entirely new app" upgrade (started 2026-10-14)
Decisions (user-confirmed): Vercel = bring-your-own-key (keys stay in visitor's browser,
stateless proxy); Mac app = Electron .dmg with embedded backend; real sampled instruments
allowed (Salamander piano CC-BY 3.0 w/ attribution, VSCO 2 CE CC0). Rule: never remove a
feature — add, fix, enhance only. Baseline checkpoint: git commit 422bf9d (local repo, no remote).
Agent salvage notes: ~/.claude/agent-salvage/notes/pulseforge-2.0/

Stage map (each stage has a check that can fail):
- S1  shared contracts (drum roles, kit ids)                 -> roles/kits tests green
- S2  [agent A] sound library: new kits + one-shots          -> every kit x every role renders non-silent/bounded/finite
- S3  [agent B] instruments: new engines + sampled instruments -> sampled piano non-silent in OFFLINE render
- S4  [agent C] Electron .dmg w/ embedded backend           -> packaged app answers /api/health; dmg mounts
- S5  procedural producer (no-AI full beats)                  -> every genre: valid, in-key, multi-section composition
- S6  production -> project (tracks, mixer, sends, sidechain, automation) -> ProjectSchema passes; all refs resolve
- S7  AI end-to-end harness (plan>compose>arrange>mix>render>critique>revise) -> mocked-provider run completes
- S8  UI 2.0: design system, nav rail, Home, Beginner/Expert -> both modes render every page, 0 console errors
- S9  voice-ready providers (Fish Audio TTS, ElevenLabs Music) -> endpoint tests vs fetched docs
- S10 Vercel build (BYOK, serverless)                         -> local serverless harness: health + BYOK compose
- S11 integrate + full verify + skeptical review + final dmg -> lint/typecheck/test/build/e2e green

## 2026-10-15 — S7/S8/S10 verification pass (browser-verified)
Status: S5–S8 and S10 done; S9 (voice providers) wired in providers.ts; S11 (dmg) next.
- S8 UI verified in a real browser at 1100/1280/1440/1680/1920 px, all three levels, web + desktop
  padding: onboarding, Home, AI Producer, Beat, Mix, Connections, Library render; 0 console errors.
  Fixes found by looking: top bar overflowed (Save/Settings off-screen) → measured squeeze steps
  (TransportBar `fit`, `.topbar.sqN`), snap/time-sig/count-in move into a ⋯ popover instead of
  disappearing; nav items squashed in Expert → no flex-shrink; `.main-row` grew to the step grid's
  width (Kit/Groove pickers off-screen) → grid column `minmax(0,1fr)`; Beat page opened on a chords
  pattern after producing → opens on the busiest drum pattern.
- Vite dev never booted: `sampled.ts` imported JSON from `public/` → copy at
  `src/engine/sample-manifest.json`, kept equal by fetch-samples.mjs + a test.
- AI Producer, live against the real CLIs: Auto now walks the connected brains (CLIs first),
  remembers failures for the session, notes which brain planned. Verified: Claude Code (login
  expired) → Codex (user's own ~/.codex config points at an Ollama catalog this Codex can't parse;
  reported, never edited) → **Kimi planned the beat**. Kimi bug: `--plan` can't combine with `-p`,
  and without it `kimi -p` auto-runs tools (verified: it wrote a file). Now `--agent-file` with
  `tools: []` / `subagents: []` (verified: write refused), `--output-format stream-json` parsed.
- Mix: three real bugs, each measured in the browser.
  (1) replace-mode kept the previous beat's master fader (+12 dB from the last auto-mix) → peaks
  +4.8 dBFS; master strip now resets. (2) the fader is post-limiter, so raising it defeats the
  ceiling → loudness now goes into a pre-limiter drive stage (`gain` before `limiter` in every
  production; Quick Mix "Loudness" drives it too); fader only rises with no limiter present.
  (3) Tone.Limiter overshoots on transients → safety soft-clipper after it (`softClipCurve`).
  Auto-mix is now a ≤3-pass measured loop. Afrobeats offline: −30 LUFS raw → −10.1 LUFS
  (target −9.5), peak −3.8 dBFS.
- Sound credits (Salamander CC BY attribution) shown in Settings; BUNDLED_AUDIO_LICENSES.md
  documents the sampled instruments. README rewritten for 2.0 (levels, Mac app, Vercel deploy).
- Machine note: file reads are throttled on this Mac (tsc 2–5 min at 1% CPU, eslint 12 min);
  `tsx server/index.ts` stalled indefinitely, so local runs use an esbuild bundle (`.pf-run/`).
- Verify: typecheck ✓ (front + server) · lint ✓ · 343/343 tests (22 files) ✓

## 2026-10-16 — S11: Mac app packaged + remaining fixes
- Melody page opens on a melodic part with notes (prefers Melody patterns) and the piano roll got a
  pattern picker (♪ = has notes for this part); there was no way to switch patterns from Melody before.
- Beginner: play mode follows the page (Song → Song mode; Beat/Melody → Pattern mode).
- Sound Lab: the hosted build returns generated audio inline (`audioBase64`); it was ignored, so
  hosted generations vanished. Now decoded (`src/audio/base64.ts`, tested) and saved to the library.
- `localRevise` (offline "change it" box) now has 6 tests incl. combined requests, limits, seeds, no mutation.
- `npm run start`: backend runs as one esbuild bundle under node (tsx stalled forever on this Mac);
  verified healthy + serving the studio on a spare port. tsx stays as the fallback.
- Desktop build, two real packaging bugs: (1) electron-builder 26 falls back to the PROJECT dir when the
  staged app has no node_modules and copies the repo's whole production dependency tree into the app
  (seen crawling node_modules for 75+ min) → staged app is now the projectDir with an explicit,
  absolute-path config ("no node modules returned", as intended). (2) ~/Desktop is iCloud File Provider:
  codesign rejects bundles built there even after `xattr -cr` → packaging happens in os.tmpdir(), only
  the .dmg is copied to release/. Verified the same bundle signs fine outside the synced folder.
- S11 checks: release/PulseForge-Studio-2.0.0-arm64.dmg (151.9 MiB, sha256 3b3feb5d…2dbb2c) mounts;
  app inside passes `codesign --verify --deep --strict`; Info.plist 2.0.0 + NSMicrophoneUsageDescription;
  PF_SMOKE_TEST=1 on the packaged binary → health 200, index 200, SPA fallback 200, login-shell PATH
  imported (22 entries, used for CLI discovery).
- Phone layout (<760 px): the page grew past the screen and painted over the top bar (column flex
  without min-height:0) → fixed; verified by geometry on the production build (screenshot tool was stale).
- Lint: earlier "clean" runs were not real (an `api` path with no matching config aborted eslint silently,
  and `eslint .` crawled release/). Ignores + api/** added; `npm run lint` found 1 real error (unused
  import in server/routes.ts), fixed, re-linted clean.
- Verify: typecheck ✓ (front + server) · 350/350 tests (24 files) ✓ · `npm run lint` ✓.
- Not verified here: an actual Vercel deployment (needs the user's Vercel account); the serverless
  entry is covered by server/serverless.test.ts (BYOK isolation, SSRF guard, rewrite paths).

## 2026-10-16 — Sampling / Chopped & Screwed round (stage map)
Request: 10–15 strong beat-making upgrades, lots of sampling + "chopped & screwed", presets and free
resources to go from scratch to a song fast. Found first: sampler channels are SILENT from steps
(graph.ts schedules step hits only via drumPlayers; samplers live in `instruments`) — this breaks the
existing "Slices → Drum Rack" flow. Stages (each with a failable check):
0 sampler steps play · 1 screw · 2 chop/stutter · 3 backspin · 4 tape stop · 5 slowed+reverb ·
6 vintage sampler emulations · 7 time-stretch / pitch-shift / fit-to-project · 8 chop→pads + shuffle ·
9 note repeat + live record · 10 groove library · 11 progression library · 12 song blueprints ·
13 chopped & screwed genre + templates · 14 free sampling resources + sample starters · 15 Sample page UI

## 2026-10-16 — Sampling / Chopped & Screwed / Prompt → audio: results
All 16 stages done, each with a failable check (unit tests + browser checks on real renders).
- **Critical pre-existing bug found & fixed: offline renders dropped every sampler-based voice.** Tone's
  OfflineContext runs all scheduled callbacks in a pre-pass BEFORE rendering audio, so the
  "voice ended → dispose()" handlers in SamplerInstrument (drum pads + sampler channels) and in audio
  clip playback disconnected every voice before it sounded. Proven in the browser on the pre-fix build:
  a drums-only loop rendered completely flat; after the fix it has full amplitude. Effect before the fix:
  WAV exports, bounces, stems and the producer's mix measurements had NO drums, samples or audio clips
  (why the auto-mix kept reporting "low end 90%+"). Fix: skip per-voice disposal when the context is
  offline (`isOfflineContext`), the offline graph is discarded after rendering anyway.
- Also fixed: step hits on sampler channels never played at all (scheduler only looked at drum players),
  so the old "Slices → Drum Rack" pads were silent from the step grid. Background analysis overwrote
  exact tempo/key with estimates (generated loops are now tagged with their real BPM/key; screw/stretch
  carry the tempo through). Chords no longer land on drum/sampler channels.
- New: src/engine/chop.ts (screw, chop repeat, stutter, backspin, tape stop, plate reverb, slowed+reverb,
  6 vintage sampler characters, WSOLA time-stretch, pitch-shift, fit-to-project), shared/chops.ts (chop →
  pads pattern + 4 flip styles), shared/grooves.ts (68 grooves), shared/progressions.ts (48 progressions,
  strict roman-numeral voicer), shared/blueprints.ts + src/state/blueprint.ts (11 song blueprints),
  live pad Rec + note repeat (shared/patterntools.ts), "screwed" genre (17th), 4 producer-built starter
  templates, src/ai/generate-audio.ts (prompt → full song / seamless loop / stem pack, on a scratch
  project) + chat intent detection, 12 sample starters, 5 verified free sampling sources + sampling tips.
- UI: Sample page (beginner) with Chop & Screw panel; Beat: Groove Library, Rec, Quantize, Note repeat,
  chop pads shown as pads; Melody: Chord progressions; Song: Song blueprint, Screw the song, Slowed +
  reverb, Bounce; Producer: output selector (Editable / Full song audio / Loop / Stem pack); AI Chat:
  "Create audio" mode (default, works without a provider) + audio intent routing with clip cards.
- Browser-verified on the production build: starter loop exactly 8 bars (22.857 s @84 BPM); screw 80% →
  28.57 s and −4 st; auto 8 pads + flip; groove library apply (Dembow: 16 hits, tempo 95); progression
  in C minor (Cm–Ab–Eb–Bb); blueprint → song; screwed song from chop pads non-silent; AI Chat
  "give me stems for a dark drill beat" → loop + 4 stems planned by Kimi, drums stem full amplitude,
  exactly 8 bars @142 BPM.
- Verify: typecheck ✓ (front + server) · lint ✓ · 397/397 tests (32 files) ✓.
- Machine: the serverless suite needs PF_TEST_WARMUP_MS (cold Fastify load took ~6.5 min through iCloud).

## 2026-10-16 — Visual overhaul + song-aware Visualizer

- Design system "Glass" (src/styles.css, every existing class kept): layered ink surfaces, frosted
  glass bars/rail/dialogs over a live ambient light (`AmbientGlow`, breathes with kick + bass), SF
  typography, spring motion, page transitions, custom selects/sliders/switches/scrollbars, steps lit in
  each channel's colour, MPC-style pads, segmented LED meters. Five themes (html[data-theme]) + any
  accent + `.no-glass`. Piano roll draws from the theme (src/ui/theme.ts).
- Trap fixed on the way: `backdrop-filter` (and a transform left by an animation) makes an element the
  containing block for its `position: fixed` children — the Settings window opened inside the 58px top
  bar. Glass on the top bar now lives on a ::before; the page transition uses fill-mode backwards.
- Visualizer (src/viz): `feed.ts` builds one per-frame snapshot shared by every view — song hits from
  the event list (`song.ts`: role per channel, binary-searched hits per frame incl. loop wrap, key →
  palette on the circle of fifths, 4-bar step-grid window), audio analysis (`analysis.ts`: bands, log
  spectrum, envelopes, spectral-flux onsets as fallback for audio-only material, AutoGain so loud masters
  still move). `renderer.ts`: WebGL2, half-float feedback buffer, point-sprite pass, mip-chain bloom with
  threshold, ACES, adaptive resolution, Canvas2D fallback. `scenes.ts`: 10 scenes.
- Visualizer page: auto-hiding glass dock, scene carousel, Auto (sections/energy), Look panel by level,
  "what it hears" signal strip, performance pads (vizFeed.trigger), full screen, video recording
  (canvas.captureStream + engine.getOutputStream → MediaRecorder → exportFiles). Top-bar LCD spectrum +
  beat dots, Home hero backdrop.
- Settings window (sidebar: Appearance, Workspace, Visuals, Accessibility, About). Workspace
  customization: presets + per-section switches (`useNavCustom`), hidden sections stay reachable (App's
  fallback only bounces sections the level doesn't allow and that aren't pinned).
- Fixed during verification: React StrictMode double-mount + `loseContext()` in dispose killed the
  canvas context for good (removed); scene brightness/contrast tuned scene by scene against screenshots
  (bloom threshold killed the haze); viz index now rebuilds on project identity (modifiedAt only changes
  on save).
- Verified in the browser (hidden pane: frames stepped through the `window.__pfViz` hook): all 10 scenes
  compile and render; kick/snare/hat envelopes follow the lofi template's hits; pads raise the kick
  envelope 0.36 → 0.90; a 5 s recording → 2.77 MB WebM (VP9 + Opus); workspace preset trims the rail to 5
  sections; phone width has no horizontal scroll.
- Verify: typecheck ✓ (front + server) · lint ✓ · 410/410 tests (33 files) ✓ · production build ✓.
- Machine: a local build copy at /private/tmp/pf-mirror (npm ci there) makes tsc 2.5 s / tests 6 s /
  vite build 1.6 s instead of minutes; copy edited files over explicitly (rsync of the iCloud tree sees
  every file as changed and restarts the dev server).

## 2026-10-16 — Clipped popups & top-bar overflow sweep

- Reported bug: the project menu (Project ▾) opened as a sliver under the top bar. It was
  `position: absolute` inside `.topbar`, which clips overflow (pre-existing; the old dropdown had the
  same flaw). Now rendered in <body> (`src/ui/shell/Portal.tsx`), anchored with `placeMenu()`, closes on
  outside click / Esc / resize. All 9 items verified visible and hit-testable.
- Same class, found by sweep:
  - Playlist clip context menu: portaled + `clampToWindow()` (could run off the bottom/right edge), and
    the `.palette` open animation no longer shifts these menus by -50% (new `.menu-pop` class).
  - Beat page step editor: real width (~374px) exceeded its 300px clamp → off-screen at the right edge;
    now a fixed 340px popover, portaled, exact clamp.
  - Settings window and the ⋯ transport popover: portaled (no longer depend on the top bar's styling).
  - Top bar ran out of squeeze steps: at 900px (Intermediate/Expert) and 780px (Beginner) the level
    switch, Save and Settings sat past the right edge; on phones ~270px of controls were unreachable.
    12 squeeze steps now (BPM label + Tap → popover, metronome + undo/redo → popover, narrower project
    name, LCD last, compact buttons/no logo, Beginner hides Pattern/Song which already follows the
    page); the ⋯ popover exists at every level once tools move into it; phones wrap to two rows
    (`tooBig()` counts rows).
  - Visualizer Look panel: max-height + scroll so short windows can't push it under the page edge.
- Verified with a geometry audit (essential controls inside the bar, no horizontal overflow) at
  1440/1150/900/780/375 px × all three levels; menus/popovers checked for on-screen rects and
  elementFromPoint hits. Typecheck ✓ · lint ✓ · 410/410 ✓ · build ✓.

## 2026-10-18 — AI on/off switch (pure production mode)

- `aiEnabled` in the store (localStorage `pf_ai`, default on) + `AiSwitch` in the top bar beside the level
  switch, a Settings → Workspace toggle, an onboarding choice (With AI / Studio only) and a ⌘K command.
- Off hides: AI Producer, Sound Lab, AI Chat, Connect (nav `ai: true`; App closes them even if pinned),
  "Produce a … beat" commands, the Beat page's "AI ▸ Continue", the Sample page's describe-a-loop prompt,
  the audio editor's cloud Stem Extractor, the AI status light and brain label (status bar says "AI off").
  Kept: starter loops (rendered locally from fixed specs), measured Auto-mix, the Visualizer.
- Home with AI off (`StudioHome`): same hero box and live backdrop, holding a searchable project shelf
  (recent / A–Z, open, continue, duplicate, import .pfproj, new project) and template tiles below.
- Verified in the browser: real click flips the switch, rail drops 2 sections at Beginner (4 at
  Intermediate+), Home shows the shelf, /producer bounces to Home, palette shows only "Turn AI features on",
  switching back restores everything; top bar fits at 780 px and 375 px for every level × AI state.

## 2026-11-09 — Polish pass + GitHub

- Startup: 10 occasional pages (Producer, Connect, AI Chat, Sound Lab, Record, Resources, Sample editor,
  Instrument editor, Visualizer, chord picker) load on demand and are prefetched when the studio is
  idle; React/audio/other libraries split into long-cached vendor chunks. App chunk 1,221 KB → 600 KB
  (179 KB gzipped); every lazy page verified rendering on the production build.
- Resilience: per-page error boundary (`ui/shell/ErrorBoundary.tsx`). A crash shows a recovery card
  (Try again / Go Home) while the top bar, nav and project keep working — verified by forcing the Mix page
  to crash and recovering it. Chunk-download failures get their own message.
- Startup runs once per page load (StrictMode's double effect in development created two starter
  projects on a fresh profile).
- Home shelf (AI off): delete with confirmation; the open project can't be deleted (autosave would
  resurrect it). Help sheet lists the Visualizer keys.
- CI: .github/workflows/ci.yml runs lint, typecheck, tests and a build on every push / PR.
- Verify: typecheck ✓ (front + server) · lint ✓ · 410/410 ✓ · build ✓.

## 2026-11-09 — Your data, worklet fix, README photos

- Research → upgrades (sources: MDN storage quotas & eviction; Chrome "Revisiting installability criteria"):
  `navigator.storage.persist()` requested on the first deliberate save and from Settings; whole-library
  `.pfbackup` export/restore (`src/storage/backup.ts`: every project incl. autosave-only ones + all audio;
  restore never overwrites newer local work; rejects non-backups, traversal paths and newer formats);
  Settings → Your data (usage/quota, protection status, backup/restore, export guide); autosave flushes on
  visibilitychange/pagehide and the web build warns on close only while an autosave is still pending;
  web app manifest + icons (menu-installable in Chrome 112+, no service worker needed).
- Bug: Tone caches ONE AudioWorklet module promise per context, so our meter worklet (registered through
  Tone) and Tone's BitCrusher (e-piano lofi presets) raced — the BitCrusher never registered and threw an
  uncaught NotSupportedError on every e-piano project (verified on the old live build in both load orders).
  The meter now registers on the raw context; both orders verified clean with a working meter (−4 dB).
- UX: genre tile titles no longer collide with the BPM range; Beat rack names no longer truncate to 3 letters.
- README: fun feature tour with 10 screenshots captured by headless Chrome from the production build
  (`docs/screenshots/`), live link, Mac download via GitHub Releases. Feature counts verified from code.
- Verify: typecheck ✓ · lint ✓ · tests ✓ · production build ✓; backup/restore/flush verified in the browser.

## 2026-12-05 — Glitch-free playback, Free AI, Beat Brain (Rust/WASM), 3D scenes, new kits

- Playback (the "I can't stop the loop" report): Pattern mode kept looping the selected pattern on the Song
  page, and starting past a loop region snapped back into it. Play mode now follows the page at every level
  (Settings → Playback to turn off); starting or seeking outside the loop region releases it with a toast;
  `L` toggles the loop (keeps your region), Home returns to the start; songs stop at their end.
  Pure decisions live in `src/engine/playback-plan.ts` with a golden-trace transport simulator (13 tests).
- Glitches: volume/pan/mute/solo/send/effect-param moves apply live (no graph rebuild, verified 0 rebuilds
  for 30 moves while playing; an instrument swap still rebuilds); edits only reschedule when the event
  signature changes; audio clips resume mid-clip after seeks/edits and are cut + resumed on loop wraps.
  Rack Solo now works (it did nothing).
- Song ruler: drag = loop those bars (beat/bar snap), drag the strip = move, drag an end = resize, click a
  section = loop it, click the dimmed strip = loop back on. Fixed an old offset: every absolute Song-page
  position (seek, split, place/drop a clip) landed a header-column width (~4 bars) to the right.
- Free AI: `free-ai` auto-chain over 4 keyless providers (Kilo, Pollinations legacy text endpoint, LLM7,
  OVHcloud), each measured live 2026-12-05; falls through on refusal, timeout AND 200-with-empty-body
  (reasoning models given ≥2048 tokens). New free-signup providers: Cerebras, SambaNova, Hugging Face,
  NVIDIA NIM; Groq/Gemini/Mistral/OpenRouter tagged with signup links. Verified in the app: auto chain
  answered via Kilo; a full production plan validated from the free tier in 17 s.
- Beat Brain: `wasm/beat-brain` (Rust, no deps, C ABI, 24 KB) samples 160 candidate beats/melodies from
  style priors and keeps the best by groove heuristics; `src/engine/beat-brain.ts` is a bit-identical
  TypeScript mirror (96-config parity test + negative control). Fixed a curation collapse found by measuring:
  196/200 basslines were one repeated note until the score targeted ~55% roots and 3 distinct pitches.
  Rebuild with `npm run build:wasm`.
- Sounds: 3 synthesized kits (Glitch Lab, Cinematic Hits, Vapor Tape) + 12 Glitch & Cinematic one-shots,
  all generated in code (nothing to license); every sound passes the render-cleanliness test.
- Visualizer: 3 raymarched SDF scenes (Bass Monolith, Crystal Cavern, Beat Planet); all 13 scenes compile
  and link in WebGL2 in the browser.
- Verify: typecheck ✓ · lint ✓ · 452 tests ✓ (serverless suite run outside the sandbox) · build ✓ ·
  browser: screenshot scenario passes bar 9, loop kept when starting inside, 0 console errors.


## 2026-12-08: Astra upgrades, on-device AI, Claude Artifact edition
- Mobile: iPhone home-screen bottom inset cut to 40% of the safe-area (gap more than halved).
- On-device AI: LFM2.5-350M / 1.2B and LFM3-1.7B via wllama (WebGPU → CPU), plus Chrome Gemini Nano.
  Output is schema-constrained and clamped to the genre templates (`shared/local-plan.ts`, 10 tests).
- Mixer: sidechain depth and release per channel; one-tap "Duck bass ↓ kick".
- Beat: "Continue ▸" writes an answer pattern (kick kept, hats varied, fill, melody answered in key;
  `shared/continue-pattern.ts`, 6 tests). Browser lists your saved instrument presets.
- Piano Roll: 🎤 Hum to melody (YIN pitch tracking, quantized and key-snapped; `shared/hum.ts`, 4 tests).
- Mix: persistent "Why Auto-mix did this" panel with band balance.
- Project menu: Export Session Sheet (.md) with timestamped marker comments, arrangement, notes and mix.
- Claude Artifact edition (`src/ai/claude-host.ts`): inside a Claude artifact, the AI routes run on the
  viewer's own Claude plan via the `sample` capability (Opus 5.5 / Sonnet 5.5 / Haiku 5.5 / Fable 5.2),
  using the server's own prompts, JSON repair and validators. Exports use the `downloads` capability.
  Build with `npx vite build --base ./`; publish without public/samples (sampled pianos/strings fall
  back to synth voices there) or the PWA icons/manifest. Server-only features (AI audio generation,
  stem separation, pack downloads) say so instead of failing silently.
- Verify: typecheck ✓ · lint ✓ · 494 tests ✓ · build ✓ · artifact build booted with a stubbed
  `window.claude`: full beat produced on the chosen model, export saved through downloads, 0 console errors.

## 2026-12-11: Choose the AI and model anywhere; your own .gguf on the device; app-like touch
- One "Choose your AI" sheet, opened from the status bar, Home, AI Producer, AI Chat, Sample, Connections and the command palette. Provider and model together, with search across every connected provider's live model list. Ollama models show size, parameters, quantization and an in-memory dot, with Load/Unload. Typed model ids work too. AI Chat now shares that choice.
- With no model chosen, Ollama never starts a model over 10 GB by itself (a 35B model pulled last used to be the default).
- Hosted / iPhone app: add your own .gguf (file or link). It is stored in this browser (OPFS), then Load / Unload / Delete, with context-size and CPU-only options and a fit warning for phones. The engine (wllama) is cached so it works offline once loaded. Engine errors now say what happened (memory vs. engine) and free the dead worker.
- Sound Lab: model and voice pickers for ElevenLabs / Fish Audio.
- Phones: no pinch or double-tap zoom, and a sideways drag moves only the strip under the finger, never the whole app.
- Verified: Chromium end-to-end with a synthetic GGUF (add, store, load on GPU, plan, unload, reload, reject non-GGUF, delete); iOS 27 simulator Safari (no pinch zoom, no page slide). Not verified: a real .gguf on a real iPhone.

## 2026-12-18: Works offline, real stems, full-song MIDI, one-step undo, lighter UI

- **Offline**: `scripts/sw.js` + the `offlineApp()` Vite plugin. Each build gets its own cache; pages try the network first (3.5 s), then use the cache. /api and other sites are never cached. Registered only on https at "/". Checked in Playwright: the page reloads with the network off.
- **Stems** (`src/audio/stems.ts`): one file for each mixer channel that has parts feeding it, through its buses and the reverb or delay it sends to. Parts wired straight to the master get their own stem. A sidechain key still plays, into a muted bus, so ducking stays in the stem. Chance hits are rolled once (`eventsToRender`), so the stems add up to the mix exactly (measured: max error 0).
- **Seamless loop export**: the region at its exact length, with the tails folded onto the start (`foldTail` now lives in shared/wav).
- **MIDI**: `songToMidi` exports every part, drums on channel 10 with General MIDI notes, as a format-1 file. A note now ends before the next note on the same pitch starts.
- **Undo**: `undo-gesture` turns a fader drag, or a run of arrow presses on one slider, into a single undo step. Mixer faders, pan, sends and sidechain knobs now record undo (the old pointer-up re-patch made undo land on the dragged value).
- **Keys**: `keyIsTaken`, so a fader or checkbox you clicked no longer swallows Space or ⌘Z. ⌘C / ⌘V copy and paste notes or clips at the playhead.
- **Storage**: switching projects saves the outgoing one, recents are kept in order, the database reconnects after a close, save() keeps edits made while it was writing, and autosave failures show one toast and retry.
- **Engine**: playback clips pattern steps to their clip; split clips play the same as the whole; region render; sampler buffers swap live; the audio session switches to play-and-record around the mic; playback resumes on wake or tap.
- **AI**: Cancel also stops the model download. Asking with no model on the device says so instead of starting a download. On Auto, a brain that doesn't answer hands over to the next one, with a note in the chat.
- **Speed**: the Piano Roll playhead, LCD, master meter and mixer meters are now small components of their own, so playing no longer redraws the note canvas or the whole mixer. Canvas pixel ratio is capped at 16 MP for iPhone Safari. Idle visuals do no analysis.
- **Touch**: overscroll containment applies only to the strips that scroll.
- Tests: `src/round-fixes.test.ts` (11 new). Full run 48 files / 519 tests. typecheck (app + server), eslint and build are clean.

## 2026-12-19: Two rounds merged: new sound tools, then visual and usability polish

**New tools** (from the parallel session)
- Drawable automation curves with a target picker, and "∿" automate buttons in the mixer and effect editor (`shared/automation.ts`, `AutomationLane`).
- Feel templates: MPC swing, shuffle, laid-back and more, or save your own from a part (`shared/feel.ts`, `FeelPanel`).
- Shared reverb / delay returns in the mixer; sidechain attack (`duck-follower` worklet).
- Pitch and stretch are independent on audio clips (`warp.ts`), worked out in a background worker.
- Free on-device stem splitting (`stem-split.ts`). ElevenLabs stems, seamless loop and no-vocals options; newer Fish models and speaking speed.
- MCP endpoint `/api/mcp`, `/api/beat.mid`, and `#beat=` links that open a whole song. Four new kits (29 in all).

**Visualizer**
- Play button: it was centred with a transform that its own entry animation replaced, so it slid in from the side (193 px off on a 1440 px window). Now centred by layout: 0 px on every frame, desktop and phone.
- White flashes: Nebula produced invalid pixels (1,541 in the test run) that bloom spread into flashes. Every scene now goes through `guarded()`. Snare flash is down from .35 to .14, exposure adapts, and colours keep their hue when bright.
- Resizing and quality changes keep the previous picture, so there is no black or bright blink. `AdaptiveScale` stops the quality going up and down.
- Beat Planet rebuilt (no seams, no dark square, real atmosphere, mirrored ring). Seams and lighting fixed in Skyline, Orbs, Phosphor, Galaxy, Warp, Halo, Cavern, Monolith and Kaleido. Scenes fit an upright phone.
- `e2e/viz-meter.mjs` measures all 13 scenes for invalid pixels, flashes and resize jumps.
- The window's background glow is drawn with gradients instead of three huge blur layers (less GPU memory).

**Usability**
- Beat opens on a pattern with drums, also when a song finishes while the page is open.
- Song: track names have their own line. Mixer: names and effects stay visible in a short window, and the duck button is a normal button. AI Producer: your request comes first, the on-device models below it.
- A dialog opened from a page now covers the top and bottom bars. Help fits a phone. Drum pad names, piano key names, channel sliders and list rows no longer collide on small screens.
- Pages fade in from 40% instead of from nothing.

## 2026-12-20: Song complexity, controls that stay inside their cards

- **Song complexity (AI Producer, Low / Medium / High, saved).** Low drops the counter-melody and the detours. Medium is the old behaviour. High tells the planner to write a fully developed song. On a fresh plan, the AI then re-edits the whole song three more times (hook, then lifts/bridge/verse-2 variation, then form polish), with progress shown and Cancel working between passes. After that, `applyComplexity` guarantees an intro, an outro, a lift into every hook, a bridge or breakdown, a varied verse 2 and a full-energy final hook, for every genre and length. It is pure and idempotent, so variations don't keep growing. With no AI connected, High builds the same form offline and says so. Full-song audio renders use it too.
- **Layout.** `.grid.two` caps at two columns: at 2000 px auto-fit used to make five narrow ones, which pushed the "What do you want back?" control 150–200 px out of its card. `.seg` wraps inside its parent. The mixer's effect-chip buttons, the Instrument keyboard and the Sound Lab rows no longer poke out at tablet width. A sweep of 15 pages × 5 sizes now reports nothing outside its card.
- Offline director: folk/acoustic/ballad/classical/cinematic/instrumental/ambient prompts get the gentle Lo-Fi template, not the default trap beat. There is no folk or classical template yet.

## 2026-12-29: Forge, live playing, real loudness, true stereo, history and links

- **Sound.** Forge, a wavetable synth of our own in one AudioWorklet file (71 sounds). Rebuilt instrument voices: held notes, glides, bend, live knobs. Drum steps can roll, change pitch and pan, or play on some passes; rows have their own length; choke groups.
- **Stereo.** The mixer folded every channel to mono at its pan knob. It no longer does (`stereo-pan.ts`), and Auto-Pan and the drawbar organ, which had the same fault, use `fx/auto-pan.ts`. `e2e/polish.spec.ts` plays a sides-only signal through all 31 effects.
- **Mix.** EQ 8, volume shaper, OTT, mid/side, clipper; tempo sync, dry/wet and drag to reorder on every effect; Master panel with LUFS, true peak, reference track, listening checks and Mix check.
- **Tempo.** Tempo automation runs through one map (`shared/tempo.ts`), live and in exports. Synced delays and modulation, Forge's synced LFO and delay, the Subtractive LFO and the Pluck echo now follow it too; before, they stayed at the starting tempo.
- **Playing.** MIDI controllers, typing keyboard, recording into Melody, Capture, step input, MIDI learn.
- **Out and back.** FLAC and MP3 (own encoders), loudness targets, tags and cover, zipped stems. Version history, crash and two-tab safety, songs as links, a backup a day into a folder.
- **Repeatability.** Two exports of one song differ by about -103 to -150 dB. Everything random is ours and seeded; what is left is Chrome adding up three or more connections into one node in no fixed order (one or two connections, or a chain, repeat to the bit). Left alone: chaining every note would cost more than it is worth.
- **A page that hangs.** The volume shaper could be started after its moment had passed and then stay behind the beat until the next change; it now joins where the bar is. That was the flaky "stays on the beat" test after a seek.
- **Failed downloads.** "Try again" could not recover, because the failure is remembered. It now saves, checks the connection, reloads and comes back to the same page.
- **Mac app.** Its permission list refused MIDI and the folder for daily backups. Both are allowed now for the studio's own page (read from the code; not run on a Mac).
- Tests: `forge/knobs.test.ts` turns every Forge control; `e2e/offline.spec.ts` opens, plays Forge and exports MP3 and FLAC with no connection.

## 2027-01-01: Faster start, calmer redraws, phone pages, Touch FX

- **Start.** `index.html` paints a start screen in your theme and accent before any script has arrived. Settings, the AI sheet, the browser, the inspector, search and the visualizer's renderer load when they are needed (they are fetched while idle, and the offline copy still holds everything).
- **Redraws.** Every screen used to redraw on every change of the store. They now name the fields they use (`useStudio(pickFields("project", "update"))`), and a mixer strip redraws only when its own track changes.
- **Touch FX.** `public/worklets/touch-fx.js` sits after the song and before the master tap, and puts out only the *difference* it makes, so it is exact silence when nobody touches it. It is live only: songs, exports and stems do not pass through it. `touch-fx.test.ts` runs the worklet itself; `e2e/touch-fx.spec.ts` listens in the browser.
- **Search.** ⌘K also finds the built-in sounds and your other songs, listed under the actions.
- **Phones.** Sounds was an empty page below 760 px, because its list was hidden with the desktop side panels. Song, Melody and song tools are one line that slides. Record no longer runs off the side. List actions that waited for a mouse show on touch.
- Two layout checks changed with the sliding toolbars: on a phone they now accept what can be slid into view, as the page tabs already did.
