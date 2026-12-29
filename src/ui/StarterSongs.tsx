/** Finished songs to open and take apart: a cover, one line about it, and a listen before you open it. */
import { useEffect, useState } from "react";
import { PROJECT_TEMPLATES } from "../storage/projects";
import { useStudio } from "../state/store";
import { playPreview, stopPreview } from "../state/song-preview";
import { Icon } from "./shell/Icons";

const SONGS = PROJECT_TEMPLATES.filter((t) => t.cover);

export function StarterSongs({ onOpen }: { onOpen: (id: string) => void }) {
  const toast = useStudio((s) => s.toast);
  const [hearing, setHearing] = useState<{ id: string; ready: boolean } | null>(null);
  useEffect(() => stopPreview, []);

  const listen = (id: string) => {
    if (hearing?.id === id) return stopPreview();
    const p = SONGS.find((t) => t.id === id)!.create();
    // its big moment, not the intro
    const from = [...p.sections].find((s) => /drop|hook|chorus|^b$/i.test(s.name))?.startTick ?? 0;
    const playing = playPreview(p, (state) => setHearing((h) => (state === "playing" ? { id, ready: true } : h?.id === id ? null : h)), 4, from);
    setHearing({ id, ready: false });
    playing.catch((e) => toast(`Can't play it: ${e instanceof Error ? e.message : e}`, "error"));
  };

  return (
    <div className="song-grid">
      {SONGS.map((t) => {
        const on = hearing?.id === t.id;
        return (
          <div key={t.id} className={`song-tile ${on ? "on" : ""}`} style={{ ["--c1" as string]: t.cover![0], ["--c2" as string]: t.cover![1] }}>
            <button className="song-open" onClick={() => { stopPreview(); onOpen(t.id); }} title={`Open “${t.name}”`}>
              <span className="song-cover" aria-hidden />
              <b>{t.name}</b>
              <span>{t.description}</span>
            </button>
            <button className="song-play" aria-label={on ? `Stop ${t.name}` : `Listen to ${t.name}`} aria-pressed={on} title={on ? "Stop" : "Listen to a few bars"} onClick={() => listen(t.id)}>
              {on && !hearing!.ready ? <span className="song-wait" /> : <Icon name={on ? "stop" : "play"} size={15} />}
            </button>
          </div>
        );
      })}
    </div>
  );
}
