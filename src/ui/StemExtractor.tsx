/** Stem Extractor — splits a song into vocals / drums / bass / other.
 * "On this device" runs in a worker: free, private, works everywhere, rougher result.
 * The AI providers (ElevenLabs, Replicate) sound cleaner, but the user's audio is UPLOADED:
 * this panel says so and asks before sending.
 * Results come back as separate assets, optionally placed on new tracks on the Song page. */
import { useEffect, useRef, useState } from "react";
import { useStudio, pickFields } from "../state/store";
import { api, detectServerMode, serverMode, base64FromArrayBuffer, subscribeJobs, type ProviderInfo, type JobInfo } from "../api";
import { ensureAssetLoaded, importAudioData } from "../audio/assets";
import { encodeWav } from "../../shared/wav";
import { runDsp } from "../engine/dsp-jobs";
import { STEM_NAMES, type SplitStems } from "../engine/stem-split";

/** Minutes one split can hold: four full-length copies have to fit in memory. */
const MAX_MINUTES = matchMedia("(pointer: coarse)").matches ? 6 : 15;
const ON_DEVICE = "device";

const STEM_COLORS: Record<string, string> = { vocals: "#ff7bd5", drums: "#ffd166", bass: "#e8663c", other: "#4cc2ff", guitar: "#8ef58a", piano: "#7b6cff" };

export function StemExtractor({ targetAssetId }: { targetAssetId?: string }) {
  const { project, dispatch, addAsset, setFlags, toast, setTab, select } = useStudio(pickFields("project", "dispatch", "addAsset", "setFlags", "toast", "setTab", "select"));
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [providerId, setProviderId] = useState(ON_DEVICE);
  const [local, setLocal] = useState<{ progress: number; note: string } | null>(null);
  const cancel = useRef<AbortController | null>(null);
  useEffect(() => () => cancel.current?.abort(), []);
  const [assetId, setAssetId] = useState(targetAssetId ?? "");
  const [consent, setConsent] = useState(false);
  const [job, setJob] = useState<JobInfo | null>(null);
  const [importing, setImporting] = useState(false);
  const [addTracks, setAddTracks] = useState(true);

  const stemProviders = providers.filter((p) => p.capabilities.includes("stem-separation"));

  useEffect(() => {
    // the hosted site can't take whole songs (4.5 MB limit), so it offers the on-device split only
    void detectServerMode().then(() => (serverMode === "serverless" ? null : api.providers())).then((r) => r && setProviders(r.providers)).catch(() => {});
  }, []);

  // live job updates over the existing SSE stream — resubscribes only when the job id
  // changes, so progress ticks don't tear down and rebuild the EventSource
  const jobId = job?.id;
  useEffect(() => {
    if (!jobId) return;
    return subscribeJobs((j) => { if (j.id === jobId) setJob(j); });
  }, [jobId]);

  const chosen = assetId || targetAssetId || "";

  const place = (stem: string, assetId: string) => {
    dispatch({ type: "createTrack", name: `Stem: ${stem}`, kind: "audio", color: STEM_COLORS[stem.toLowerCase()] ?? "#8a93a6" });
    const track = useStudio.getState().project.tracks.at(-1)!;
    dispatch({ type: "placeAudioClip", trackId: track.id, assetId, startTick: 0 });
  };

  const splitHere = async () => {
    const asset = project.assets.find((a) => a.id === chosen);
    if (!asset) return toast("Pick the audio to split first", "error");
    if (asset.durationSec > MAX_MINUTES * 60) return toast(`This is ${Math.round(asset.durationSec / 60)} minutes long. On this device the limit is ${MAX_MINUTES}. Trim it in the Audio Editor first`, "error");
    const projectId = project.id;
    const ctl = (cancel.current = new AbortController());
    try {
      setLocal({ progress: 0, note: "Listening…" });
      const buf = await ensureAssetLoaded(asset);
      if (!buf) throw new Error("Could not load the audio");
      const channels = Array.from({ length: Math.min(2, buf.numberOfChannels) }, (_, c) => buf.getChannelData(c).slice());
      const stems = await runDsp<SplitStems>({ op: "split", channels, rate: buf.sampleRate }, { signal: ctl.signal, onProgress: (p) => setLocal({ progress: p * 0.9, note: "Splitting…" }) });
      let made = 0;
      for (const [i, name] of STEM_NAMES.entries()) {
        if (ctl.signal.aborted) return;
        setLocal({ progress: 0.9 + i * 0.025, note: `Saving ${name}…` });
        const data = stems[name];
        stems[name] = []; // one copy at a time, phones have little memory
        if (data.every((c) => c.every((v) => Math.abs(v) < 1e-3))) continue; // e.g. no vocal in a mono song
        const made1 = await importAudioData(`${asset.name} — ${name}.wav`, encodeWav(data, buf.sampleRate, 16), "render", { licenseNote: "Split from your own audio on this device. Your rights to the original still apply.", tags: ["stem", name] });
        if (ctl.signal.aborted) return; // cancelled while it was being saved
        if (useStudio.getState().project.id !== projectId) throw new Error("Another song was opened meanwhile, so the rest of the stems were not added");
        addAsset(made1);
        if (addTracks) place(name, made1.id);
        made++;
      }
      toast(`${made} stems ready${addTracks ? " on their own tracks" : " in the library"}`, "success");
      if (addTracks) setTab("playlist");
    } catch (e) {
      if (!ctl.signal.aborted) toast(`Split failed: ${e instanceof Error ? e.message : e}`, "error");
    } finally {
      setLocal(null);
    }
  };

  const start = async () => {
    if (providerId === ON_DEVICE) return splitHere();
    const asset = project.assets.find((a) => a.id === chosen);
    if (!asset) return toast("Pick an audio asset to split first", "error");
    if (!providerId) return toast("Configure a stem-separation provider first (AI Assistant → Providers → Replicate)", "error");
    if (!consent) return toast("Tick the upload-consent box first — your audio leaves this machine", "error");
    try {
      setFlags({ cloudActive: true, aiBusy: true });
      const buf = await ensureAssetLoaded(asset);
      if (!buf) throw new Error("Could not load asset audio");
      const chans: Float32Array[] = [];
      for (let c = 0; c < buf.numberOfChannels; c++) chans.push(buf.getChannelData(c));
      const wav = encodeWav(chans, buf.sampleRate, 16);
      const { job } = await api.separateStems(providerId, base64FromArrayBuffer(wav), "audio/wav", asset.name);
      setJob(job);
      toast("Stem separation started — this can take a few minutes", "info");
    } catch (e) {
      toast(`Stem separation failed to start: ${e}`, "error");
    } finally {
      setFlags({ cloudActive: false, aiBusy: false });
    }
  };

  const importStems = async () => {
    if (!job?.stems) return;
    setImporting(true);
    const src = project.assets.find((a) => a.id === chosen);
    try {
      for (const [stemName, backendId] of Object.entries(job.stems)) {
        const res = await fetch(api.assetUrl(backendId));
        if (!res.ok) throw new Error(`Download ${stemName}: HTTP ${res.status}`);
        const data = await res.arrayBuffer();
        const asset = await importAudioData(`${src?.name ?? "audio"} — ${stemName}`, data, "ai", {
          licenseNote: job.licenseNote ?? "Separated stems of your own audio — the provider's terms apply.",
        });
        addAsset(asset);
        if (addTracks) {
          place(stemName, asset.id);
        }
      }
      toast(`${Object.keys(job.stems).length} stems imported${addTracks ? " and placed on new tracks" : ""}`, "success");
      if (addTracks) setTab("playlist");
      else { select({ assetId: undefined }); }
      setJob(null);
    } catch (e) {
      toast(`Stem import failed: ${e}`, "error");
    }
    setImporting(false);
  };

  return (
    <div>
      <p className="faint small" style={{ marginTop: 0 }}>
        Split a song or recording into vocals, drums, bass and everything else.{" "}
        {providerId === ON_DEVICE
          ? "This one runs on your device: free, and nothing is uploaded. Expect some bleed between the parts. It works best on stereo songs with the singer in the middle."
          : <strong style={{ color: "var(--yellow)" }}>Your audio is uploaded to the provider, which may charge you for it.</strong>}
      </p>

      {!targetAssetId && (
        <div className="field"><label>Audio to split</label>
          <select value={assetId} onChange={(e) => setAssetId(e.target.value)}>
            <option value="">— select an asset —</option>
            {project.assets.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select></div>
      )}

      <div className="field"><label>Split with</label>
        <select value={providerId} onChange={(e) => setProviderId(e.target.value)}>
          <option value={ON_DEVICE}>This device (free, private)</option>
          {stemProviders.map((p) => <option key={p.id} value={p.id}>{p.name}{p.configured ? "" : " (not configured)"}</option>)}
        </select>
        {stemProviders.length > 0 && !stemProviders.some((p) => p.configured) && (
          <span className="faint small">For cleaner, AI-made stems, add an ElevenLabs or Replicate key under Connections.</span>
        )}
      </div>

      {providerId !== ON_DEVICE && <label className="row small" style={{ padding: "4px 0" }}>
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
        I understand this uploads my audio to the selected provider
      </label>}
      <label className="row small" style={{ padding: "4px 0" }}>
        <input type="checkbox" checked={addTracks} onChange={(e) => setAddTracks(e.target.checked)} />
        Place stems on new tracks on the Song page automatically
      </label>

      {local && (
        <div className="job-card" style={{ marginTop: 10 }} role="status">
          <div className="row"><strong className="small">{local.note}</strong><div className="spacer" /><span className="dim small">{Math.round(local.progress * 100)}%</span></div>
          <div className="progress"><div className="fill" style={{ width: `${Math.round(local.progress * 100)}%` }} /></div>
          <button className="btn small danger" onClick={() => cancel.current?.abort()}>Cancel</button>
        </div>
      )}
      {!job && !local && (
        <div className="row end" style={{ marginTop: 8 }}>
          <button className="btn primary" onClick={start} disabled={!chosen || (providerId !== ON_DEVICE && !consent)}>Split into Stems</button>
        </div>
      )}

      {job && (
        <div className="job-card" style={{ marginTop: 10 }}>
          <div className="row">
            <strong className="small">{job.prompt}</strong>
            <div className="spacer" />
            <span className="dim small">{job.status}</span>
          </div>
          <div className="progress"><div className="fill" style={{ width: `${Math.round(job.progress * 100)}%` }} /></div>
          {job.status === "running" && (
            <button className="btn small danger" onClick={async () => { await api.cancelJob(job.id).catch(() => {}); setJob(null); }}>Cancel</button>
          )}
          {job.status === "failed" && (
            <>
              <p className="small" style={{ color: "var(--red)" }}>{job.error}</p>
              <button className="btn small" onClick={() => setJob(null)}>Dismiss</button>
            </>
          )}
          {job.status === "completed" && job.stems && (
            <>
              <div className="row" style={{ flexWrap: "wrap", gap: 6, margin: "6px 0" }}>
                {Object.keys(job.stems).map((s) => (
                  <span key={s} className="fx-chip" style={{ borderColor: STEM_COLORS[s.toLowerCase()] ?? "var(--line)", fontSize: 11, padding: "3px 8px" }}>{s}</span>
                ))}
              </div>
              {job.licenseNote && <p className="faint small">{job.licenseNote}</p>}
              <div className="row end">
                <button className="btn small" onClick={() => setJob(null)}>Discard</button>
                <button className="btn small primary" disabled={importing} onClick={importStems}>
                  {importing ? "Importing…" : "Import Stems into Project"}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
