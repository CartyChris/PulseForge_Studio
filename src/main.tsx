import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import { installViewportFix, isIOS } from "./ui/shell/viewport";
import { installLongPress } from "./ui/shell/longpress";
import { useStudio, usePlayhead } from "./state/store";
import { engine } from "./engine/engine";
import { insertComposition, projectSummary } from "./state/composition";
import { applyCommands } from "./state/commands";
import { importAudioData, assetFromChannelData, sliceAsset, ensureProjectAssetsLoaded } from "./audio/assets";
import { renderProjectToWav, renderProject } from "./engine/render";
import { validateComposition } from "../shared/composition";
import { validateEditPlan } from "../shared/commands";
import { parseWavHeader, decodeWavSamples, peakLevel } from "../shared/wav";
import { saveProject, loadProjectWithRecovery, PROJECT_TEMPLATES } from "./storage/projects";
import { produced } from "./storage/starter-songs";
import { encodeInWorker } from "./workers/encode-client";
import { applyPulseTune } from "./ui/PulseTune";
import { EFFECT_DEFS } from "./engine/effects";
import { loadForge } from "./engine/forge";
import { INSTRUMENT_PRESETS, createInstrument, SYNTH_ENGINES } from "./engine/instruments";
import { SamplerInstrument, DEFAULT_SAMPLER_PARAMS } from "./engine/sampler";
import * as Tone from "tone";
import { DRUM_KITS } from "./engine/kits";
import { masterMeter, LoudnessMeter } from "./engine/master-meter";
import { monitor, useMonitor } from "./engine/monitor";
import { useReference, chooseReference, referencePosition } from "./engine/reference";
import { drawStats } from "./ui/master/draw";
import { levelPitches } from "../shared/part-levels";
import { LoudnessMeter as FileMeter } from "../shared/loudness";
import * as notetools from "../shared/notetools";
import * as patterntools from "../shared/patterntools";

/**
 * Scripting/testing surface. Used by the e2e suite and available to a future host
 * (AI OS) for programmatic control. Everything routes through the same validated
 * store/commands as the UI — no privileged paths.
 */
(window as unknown as Record<string, unknown>).__pulseforge = {
  useStudio, usePlayhead, engine,
  insertComposition, projectSummary, applyCommands,
  importAudioData, assetFromChannelData, sliceAsset, ensureProjectAssetsLoaded,
  renderProjectToWav, renderProject, encodeInWorker,
  validateComposition, validateEditPlan,
  applyPulseTune,
  EFFECT_DEFS, INSTRUMENT_PRESETS, DRUM_KITS,
  notetools, patterntools,
  master: { masterMeter, LoudnessMeter, monitor, useMonitor, useReference, chooseReference, referencePosition, drawStats },
  parseWavHeader, decodeWavSamples, peakLevel,
  saveProject, loadProjectWithRecovery, PROJECT_TEMPLATES, produced, levelPitches, FileMeter,
  Tone, loadForge, createInstrument, SYNTH_ENGINES, SamplerInstrument, DEFAULT_SAMPLER_PARAMS,
};

installViewportFix();
// iOS never fires contextmenu on a long press; everywhere else the platform already does
if (isIOS()) installLongPress();

// Hosted / home-screen app: keep the studio on this device so it opens with no connection (scripts/sw.js)
if (import.meta.env.PROD && import.meta.env.BASE_URL === "/" && location.protocol === "https:") {
  window.addEventListener("load", () => void navigator.serviceWorker?.register("/sw.js", { updateViaCache: "none" }).catch(() => {}));
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
