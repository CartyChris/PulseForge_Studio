/** 🎤 Hum: sing or hum a line, get piano-roll notes (YIN pitch tracking, quantized, snapped to key). */
import { isClaudeArtifactHost } from "../ai/claude-host";
import { useRef, useState } from "react";
import { useStudio, pickFields } from "../state/store";
import { humToNotes } from "../../shared/hum";
import { setAudioSession } from "../engine/audio-session";

const MAX_SEC = 12;

function HumButtonInner({ channelId, patternId }: { channelId: string; patternId: string }) {
  const { project, dispatch, toast } = useStudio(pickFields("project", "dispatch", "toast"));
  const [rec, setRec] = useState(false);
  const stopRef = useRef<(() => void) | null>(null);

  const start = async () => {
    if (!navigator.mediaDevices?.getUserMedia) return toast("This browser can't use the microphone", "error");
    let stream: MediaStream;
    setAudioSession("play-and-record");
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch {
      setAudioSession("playback");
      return toast("Microphone permission was declined", "error");
    }
    const ctx = new AudioContext();
    const src = ctx.createMediaStreamSource(stream);
    // ScriptProcessor is deprecated but is the one capture path that works on every browser incl. iOS Safari
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    const chunks: Float32Array[] = [];
    proc.onaudioprocess = (e) => chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    const mute = ctx.createGain();
    mute.gain.value = 0;
    src.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
    setRec(true);
    toast("Listening… hum your line, then tap Stop", "info");
    const timer = window.setTimeout(() => stopRef.current?.(), MAX_SEC * 1000);
    stopRef.current = () => {
      stopRef.current = null;
      window.clearTimeout(timer);
      proc.disconnect(); src.disconnect();
      stream.getTracks().forEach((t) => t.stop());
      setAudioSession("playback");
      const sr = ctx.sampleRate;
      void ctx.close();
      setRec(false);
      const total = chunks.reduce((s, c) => s + c.length, 0);
      const all = new Float32Array(total);
      let o = 0;
      for (const c of chunks) { all.set(c, o); o += c.length; }
      const pattern = project.patterns.find((p) => p.id === patternId);
      const notes = humToNotes(all, sr, project.bpm, project.key, project.scale, pattern?.lengthSteps ?? 64);
      if (!notes.length) return toast("No pitch heard. Hum a bit louder, closer to the mic", "error");
      dispatch({ type: "addNotes", patternId, channelId, replace: false, notes: notes.map((n) => ({ ...n, pan: 0, probability: 1 })) });
      toast(`${notes.length} notes from your hum, snapped to ${project.key} ${project.scale} (⌘Z to undo)`, "success");
    };
  };

  return (
    <button className={`btn small ${rec ? "danger" : ""}`} onClick={() => (rec ? stopRef.current?.() : void start())}
      title="Hum or sing a melody into the mic; it becomes notes in this pattern, quantized and snapped to the project key">
      {rec ? "■ Stop" : "🎤 Hum"}
    </button>
  );
}

/** Hidden inside a Claude artifact, whose frame refuses the microphone. */
export function HumButton(props: { channelId: string; patternId: string }) {
  return isClaudeArtifactHost() ? null : <HumButtonInner {...props} />;
}
