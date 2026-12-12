/** On-device AI card: your own .gguf models, small downloadable ones, or Chrome's Gemini Nano. */
import { isClaudeArtifactHost } from "../ai/claude-host";
import { nanoSupport, useOnDevice } from "../ai/ondevice";
import { LocalModels } from "./LocalModels";
import { Icon } from "./shell/Icons";

function OnDeviceAIInner() {
  const nano = useOnDevice((s) => s.nano);
  const why = useOnDevice((s) => s.nanoWhy);
  return (
    <div className="card ondevice">
      <h3><Icon name="bolt" /> AI on this device <span className="pill">free · private · no key</span></h3>
      <p className="small dim" style={{ marginTop: 0 }}>
        Run a small AI model right here: your own <b>.gguf</b> file, or one of the models below. Nothing is sent
        anywhere. It plans the beat and PulseForge's genre templates write every note, so even a tiny model stays
        on-genre. Load it when you want it, unload it to free the memory.
      </p>
      <LocalModels />
      {nano === "unavailable" && <p className="small faint" style={{ margin: "8px 0 0" }}>Gemini Nano: {why || nanoSupport().why}</p>}
    </div>
  );
}

/** Hidden inside a Claude artifact: it may not download model weights from other hosts, and Claude is the brain there. */
export function OnDeviceAI() {
  return isClaudeArtifactHost() ? null : <OnDeviceAIInner />;
}
