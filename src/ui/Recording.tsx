/** Recording Studio: mic onboarding, device select, metering, monitoring, count-in,
 * punch in/out, loop takes, comping lanes, latency calibration, vocal chain presets. */
import { useEffect, useState } from "react";
import { getHost } from "../host/adapter";
import { applyCommand } from "../state/commands";
import { useStudio, pickFields, usePlayhead } from "../state/store";
import { recorder, type Capture, type InputDevice, type RecorderState } from "../engine/recorder";
import { engine } from "../engine/engine";
import { importAudioData, ensureAssetLoaded, assetFromChannelData } from "../audio/assets";
import { normalizeBuffer } from "../engine/analysis";
import { secondsToTicks, ticksPerBar } from "../../shared/time";
import { bpmAt, secAt, tempoOf, tickAt } from "../../shared/tempo";
import { newId } from "../../shared/project";
import { EFFECT_CHAIN_PRESETS, presetEffects } from "../engine/effects";
import { PulseTunePanel } from "./PulseTune";
import { NumBox } from "./shell/NumBox";

const VOCAL_PRESETS = ["Clean Rap", "Aggressive Rap", "Melodic Rap", "Intimate Vocal", "Ad-Lib Wide", "Vocal Double", "Lo-Fi Vocal", "Telephone Vocal", "Podcast Voice", "Harmonized Vocal", "Background Vocal"];

/** The take being recorded. It lives outside the page, so you can leave Record mid-take, come back and
 *  still stop and save it. */
let take: { stop: () => Promise<Capture>; startTick: number } | null = null;

export function Recording() {
  const { project, update, dispatch, toast, setFlags, setTab, select } = useStudio(pickFields("project", "update", "dispatch", "toast", "setFlags", "setTab", "select"));
  const [devices, setDevices] = useState<InputDevice[]>([]);
  const [deviceId, setDeviceId] = useState<string>("");
  const [rec, setRec] = useState<RecorderState>(recorder.state);
  const [punchIn, setPunchIn] = useState(0);
  const barOf = (tick: number) => Math.round((tick / ticksPerBar(project.timeSignature) + 1) * 100) / 100, tickOf = (bar: number) => Math.round((bar - 1) * ticksPerBar(project.timeSignature));
  const [punchOut, setPunchOut] = useState(0);
  const [usePunch, setUsePunch] = useState(false);
  const [loopTakes, setLoopTakes] = useState(false);
  const [autoTrim, setAutoTrim] = useState(true);
  const [autoNormalize, setAutoNormalize] = useState(false);
  const [latencyMs, setLatencyMs] = useState(recorder.latencyCompMs);
  const [calibrating, setCalibrating] = useState(false);

  useEffect(() => {
    const unsub = recorder.subscribe((s) => {
      setRec(s);
      setFlags({ micActive: s.active, recording: s.recording });
    });
    return () => { unsub(); };
  }, [setFlags]);

  useEffect(() => () => { if (!recorder.isCapturing()) recorder.close(); }, []);

  const openMic = async (id?: string) => {
    try {
      await recorder.open(id || undefined);
      const list = await recorder.listDevices();
      setDevices(list);
      toast("Microphone connected", "success");
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const vocalTrack = () => {
    let track = useStudio.getState().project.tracks.find((t) => t.kind === "audio" && t.name.toLowerCase().includes("vocal"));
    if (!track) {
      dispatch({ type: "createTrack", name: "Vocals", kind: "audio", color: "#ff7bd5" });
      track = useStudio.getState().project.tracks.at(-1)!;
    }
    return track;
  };

  const startRecording = async () => {
    if (!rec.active) return toast("Open the microphone first", "error");
    await engine.init();
    const track = vocalTrack();
    // count-in: start transport countInBars earlier by scheduling start after metronome pre-roll
    const countTicks = project.countInBars * ticksPerBar(project.timeSignature);
    const startTick = usePlayhead.getState().ticks;
    if (countTicks > 0) {
      const wasMetro = project.metronome;
      if (!wasMetro) update((p) => ({ ...p, metronome: true }), { undoable: false });
      await engine.play(Math.max(0, startTick - countTicks));
      // begin capture when playhead crosses startTick
      const waitForPunch = () => new Promise<void>((resolve) => {
        const check = () => {
          if (!engine.playing || engine.positionTicks >= startTick - 6) resolve();
          else requestAnimationFrame(check);
        };
        check();
      });
      await waitForPunch();
      if (!wasMetro) update((p) => ({ ...p, metronome: false }), { undoable: false });
    } else {
      await engine.play(startTick);
    }
    const capture = recorder.startCapture();
    const mine = (take = { stop: capture.stop, startTick: usePunch ? punchIn : startTick });
    // ended by itself (mic unplugged, switched or turned off): save what was sung anyway
    void capture.done.then(() => { if (take === mine) void stopRecording(true); });
    toast(`Recording onto "${track.name}"…`, "info");

    if (usePunch && punchOut > punchIn) {
      const checkOut = () => {
        if (!recorder.isCapturing()) return;
        if (engine.positionTicks >= punchOut) stopRecording();
        else requestAnimationFrame(checkOut);
      };
      requestAnimationFrame(checkOut);
    }
  };

  const stopRecording = async (micEnded = false) => {
    if (!take) return;
    const { stop, startTick: recordedAt } = take;
    take = null;
    engine.pause();
    let raw: Blob | null = null;
    try {
      const { blob } = await stop();
      raw = blob;
      const { project } = useStudio.getState(); // this page may have been left and reopened since Record
      const data = await blob.arrayBuffer();
      if (data.byteLength < 2000) return toast("Recording was empty", "error");
      const takeNum = project.takes.length + 1;
      const asset = await importAudioData(`Take ${takeNum}`, data, "recording", {
        tags: ["vocal", "take"],
        licenseNote: "Your own recording.",
      });
      if (useStudio.getState().openElsewhere) throw new Error("this song is open in another tab");
      raw = null; // stored
      // the dry original goes into the library at once and stays there when the take itself is undone
      update((p) => ({ ...p, assets: [...p.assets, asset] }), { undoable: false });

      // optional post-processing: silence trim + normalize → separate "clean" asset
      let useAsset = asset;
      let trimShiftSec = 0;
      if (autoTrim || autoNormalize) {
        const buf = await ensureAssetLoaded(asset);
        if (buf) {
          const sr = buf.sampleRate;
          const d0 = buf.getChannelData(0);
          let first = 0, last = d0.length - 1;
          if (autoTrim) {
            const thr = Math.pow(10, -45 / 20);
            while (first < d0.length && Math.abs(d0[first]!) < thr) first++;
            while (last > first && Math.abs(d0[last]!) < thr) last--;
            const pad = Math.floor(sr * 0.05); // keep 50ms of air on each side
            first = Math.max(0, first - pad);
            last = Math.min(d0.length - 1, last + pad);
          }
          if (first < last && (autoNormalize || first > 0 || last < d0.length - 1)) {
            let chans: Float32Array[] = [];
            for (let c = 0; c < buf.numberOfChannels; c++) chans.push(buf.getChannelData(c).slice(first, last + 1));
            if (autoNormalize) chans = chans.map((c) => normalizeBuffer(c, 0.95));
            const clean = await assetFromChannelData(`Take ${takeNum} (clean)`, chans, sr, "render", { tags: ["vocal", "take", "clean"] });
            useAsset = clean;
            trimShiftSec = first / sr;
          }
        }
      }

      const track = vocalTrack();
      // latency compensation shifts the clip earlier; head-trim shifts it later
      const tempo = tempoOf(project), here = bpmAt(tempo, recordedAt);
      const compTicks = Math.round(secondsToTicks(recorder.latencyCompMs / 1000, here));
      const trimTicks = Math.round(secondsToTicks(trimShiftSec, here));
      const startTick = Math.max(0, recordedAt - compTicks + trimTicks);
      const lengthTicks = Math.max(24, Math.round(tickAt(tempo, secAt(tempo, startTick) + useAsset.durationSec) - startTick));
      const lane = loopTakes ? project.takes.filter((t) => t.trackId === track.id).length : 0;
      if (micEnded) toast("The microphone stopped, so the take was saved up to there", "info");
      // the take and its clip are one step: one undo takes back the recording, not half of it
      update((p) => applyCommand({
        ...p,
        assets: useAsset === asset ? p.assets : [...p.assets, useAsset],
        takes: [...p.takes, { id: newId("take"), trackId: track.id, assetId: useAsset.id, startTick, lengthTicks, lane, active: true, recordedAt: new Date().toISOString() }],
      }, { type: "placeAudioClip", trackId: track.id, assetId: useAsset.id, startTick }));
      toast(`Take ${takeNum} saved (${asset.durationSec.toFixed(1)}s)${recorder.latencyCompMs ? ` · comp ${recorder.latencyCompMs}ms` : ""}`, "success");
      if (loopTakes && !micEnded && engine.playing === false && project.loop.enabled) {
        // loop recording: immediately start the next take
        setTimeout(() => startRecording(), 300);
      }
    } catch (e) {
      if (!raw) return toast(`The take is in your library, but it could not be placed in the song: ${e}`, "error");
      // no room left, most likely: hand the recording over as a file rather than lose it
      const mine = await getHost().exportFiles([{ name: `Recording ${new Date().toISOString().slice(0, 19).replace(/:/g, "-")}.${/mp4/.test(raw.type) ? "m4a" : /ogg/.test(raw.type) ? "ogg" : /wav/.test(raw.type) ? "wav" : "webm"}`, mime: raw.type || "audio/webm", data: raw }]).then(() => true, () => false);
      toast(`The recording could not be stored in the studio (${e}). ${mine ? "It was saved as a file instead: import it when there is room" : "It could not be saved as a file either"}`, "error");
    }
  };

  const applyVocalChain = (presetName: string) => {
    const preset = EFFECT_CHAIN_PRESETS.find((p) => p.name === presetName);
    if (!preset) return;
    const track = vocalTrack();
    const mixerChannelId = track.mixerChannelId;
    if (!mixerChannelId) return toast("Vocal track has no mixer channel", "error");
    const effects = presetEffects(preset);
    update((p) => ({
      ...p,
      mixer: { channels: p.mixer.channels.map((c) => (c.id === mixerChannelId ? { ...c, effects } : c)) },
    }));
    toast(`"${preset.name}" chain applied to ${track.name}`, "success");
  };

  const takes = project.takes;
  const levelPct = Math.min(100, rec.level * 130);
  const outLatency = rec.active ? recorder.outputLatencyMs() : 0;

  return (
    <div className="rec-pane">
      <div className="rec-grid">
        <div className="card">
          <h3>1 · Microphone</h3>
          {!rec.active ? (
            <>
              <p className="dim small">What you record stays on this device. Your browser will ask for microphone permission.</p>
              <button className="btn primary" onClick={() => openMic()}>Enable Microphone</button>
              {rec.permission === "denied" && <p className="warn">Permission denied. Allow microphone access for this site in your browser settings (Safari/Chrome → Settings → Websites → Microphone), then retry.</p>}
            </>
          ) : (
            <>
              <div className="field"><label>Input device</label>
                <select aria-label="Input device" value={deviceId} onChange={(e) => { setDeviceId(e.target.value); openMic(e.target.value); }}>
                  <option value="">Default input</option>
                  {devices.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label}</option>)}
                </select></div>
              <div className="input-meter" title="Input level"><div className="fill" style={{ width: `${levelPct}%` }} /></div>
              <p className="dim small" style={{ marginTop: 6 }}>{rec.level > 0.98 ? "⚠ Input clipping — lower your input gain" : rec.level > 0.02 ? "Signal detected" : "No signal — check input"}</p>
              <label className="row small" style={{ marginTop: 6 }}>
                <input type="checkbox" checked={rec.monitoring} onChange={(e) => recorder.setMonitoring(e.target.checked)} />
                Input monitoring (hear yourself)
              </label>
              {rec.monitoring && (
                <p className="warn">Monitoring adds ~{outLatency}ms of latency and can feedback through speakers — use headphones.</p>
              )}
              <button className="btn small" style={{ marginTop: 8 }} onClick={() => recorder.close()}>Disable mic</button>
            </>
          )}
        </div>

        <div className="card">
          <h3>2 · Record</h3>
          <div className="row wrap small" style={{ marginBottom: 10 }}>
            <label className="row small">Count-in
              <select className="sel" value={project.countInBars} aria-label="Count-in" onChange={(e) => update((p) => ({ ...p, countInBars: Number(e.target.value) }))}>
                {[0, 1, 2].map((n) => <option key={n} value={n}>{n === 0 ? "None" : `${n} bar${n > 1 ? "s" : ""}`}</option>)}
              </select>
            </label>
            <label className="row small"><input type="checkbox" checked={project.metronome} onChange={() => update((p) => ({ ...p, metronome: !p.metronome }))} />Click while recording</label>
          </div>
          <div className="row">
            {!rec.recording ? (
              <button className="btn primary" disabled={!rec.active} onClick={startRecording}>● Start Recording</button>
            ) : (
              <button className="btn danger" onClick={() => void stopRecording()}>■ Stop & Save Take</button>
            )}
          </div>
          <label className="row small" style={{ marginTop: 10 }}>
            <input type="checkbox" checked={usePunch} onChange={(e) => { setUsePunch(e.target.checked); if (punchOut <= punchIn) setPunchOut(punchIn + 4 * ticksPerBar(project.timeSignature)); }} /> Only record from bar to bar (punch in and out)
          </label>
          {usePunch && (
            <div className="row">
              <NumBox value={barOf(punchIn)} min={1} max={9999} step={0.25} label="Punch in at bar" onChange={(b) => setPunchIn(tickOf(b))} />
              <span className="dim">→</span>
              <NumBox value={barOf(punchOut)} min={1} max={9999} step={0.25} label="Punch out at bar" onChange={(b) => setPunchOut(tickOf(b))} />
              <button className="btn small" onClick={() => { setPunchIn(Math.round(usePlayhead.getState().ticks)); }}>Start at the playhead</button>
            </div>
          )}
          <label className="row small" style={{ marginTop: 6 }}>
            <input type="checkbox" checked={loopTakes} onChange={(e) => setLoopTakes(e.target.checked)} /> Loop recording (stack takes in lanes)
          </label>
          <label className="row small dim" title="Trim leading/trailing silence from each take (dry original always kept)">
            <input type="checkbox" checked={autoTrim} onChange={(e) => setAutoTrim(e.target.checked)} /> Auto-trim silence
          </label>
          <label className="row small dim" title="Normalize each take to -0.5 dBFS (dry original always kept)">
            <input type="checkbox" checked={autoNormalize} onChange={(e) => setAutoNormalize(e.target.checked)} /> Auto-normalize takes
          </label>
          <p className="dim small" style={{ marginTop: 8 }}>Recording is dry — effects are applied on the mixer channel, the raw take is always preserved. Overdub by simply recording again over the same section.</p>
        </div>

        <div className="card">
          <h3>3 · Vocal chain</h3>
          <p className="dim small">One-click starting points applied to the Vocals mixer channel. They replace the channel's current effects.</p>
          <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
            {VOCAL_PRESETS.map((name) => (
              <button key={name} className="btn small" onClick={() => applyVocalChain(name)}>{name}</button>
            ))}
          </div>
        </div>

        <div className="card">
          <h3>3b · PulseTune — pitch correction <span className="faint">(experimental)</span></h3>
          <PulseTunePanel />
        </div>

        <div className="card">
          <h3>4 · Latency calibration</h3>
          <p className="dim small">Reported output latency: ~{rec.active ? outLatency : "—"}ms. Recorded takes are shifted earlier by the compensation value so they line up with the beat.</p>
          <div className="row">
            <label className="small dim">Compensation</label>
            <input className="num-input" type="number" aria-label="Compensation in milliseconds" value={latencyMs} onChange={(e) => { setLatencyMs(Number(e.target.value)); recorder.setLatencyComp(Number(e.target.value)); }} />
            <span className="dim small">ms</span>
            <button className="btn small" disabled={!rec.active || calibrating} onClick={async () => {
              setCalibrating(true);
              toast("Calibrating: 4 clicks will play — let the mic hear them (speakers up)");
              const res = await recorder.calibrate();
              setCalibrating(false);
              if ("error" in res) toast(res.error, "error");
              else { setLatencyMs(res.measuredMs); toast(`Measured round-trip: ${res.measuredMs}ms — compensation set`, "success"); }
            }}>{calibrating ? "Listening…" : "Auto-calibrate"}</button>
          </div>
        </div>

        <div className="card" style={{ gridColumn: "1 / -1" }}>
          <h3>Takes ({takes.length})</h3>
          {!takes.length && <p className="dim small">No takes yet. Recorded takes appear here and as clips on the Vocals track.</p>}
          {takes.map((t) => {
            const asset = project.assets.find((a) => a.id === t.assetId);
            return (
              <div key={t.id} className="take-row">
                <span className={t.active ? "" : "faint"} style={{ flex: 1 }}>
                  {asset?.name ?? "missing"} · lane {t.lane + 1} · @{t.startTick}t · {asset ? `${asset.durationSec.toFixed(1)}s` : ""}
                </span>
                <button className="btn small" onClick={() => {
                  // comping: activate this take (mute clips of other takes on same lane region)
                  update((p) => ({
                    ...p,
                    takes: p.takes.map((x) => (x.trackId === t.trackId ? { ...x, active: x.id === t.id } : x)),
                    clips: p.clips.map((c) => {
                      const owner = p.takes.find((x) => x.assetId === c.assetId && c.trackId === x.trackId);
                      return owner && owner.trackId === t.trackId ? { ...c, muted: owner.id !== t.id } : c;
                    }),
                  }));
                  toast("Take promoted — other takes muted (comp)", "success");
                }}>Use</button>
                <button className="btn small" onClick={() => { select({ assetId: t.assetId }); setTab("audio-editor"); }}>Edit</button>
                <button className="btn small danger" onClick={() => {
                  update((p) => ({ ...p, takes: p.takes.filter((x) => x.id !== t.id) }));
                }}>Remove</button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
