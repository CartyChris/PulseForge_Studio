/**
 * Session sheet: a Markdown summary to send with an export so collaborators can comment by time.
 * Lists tempo/key, the arrangement (sections with bar and time), every marker as a timestamped
 * comment, the project notes, and the mixer (levels, sidechains, effects). Pure: no DOM.
 */
import { PPQ } from "./time";
import { secAt, tempoOf } from "./tempo";
import type { Project } from "./project";

const TICKS_PER_BAR = PPQ * 4;

export function clock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function barBeat(tick: number): string {
  const bar = Math.floor(tick / TICKS_PER_BAR) + 1;
  const beat = Math.floor((tick % TICKS_PER_BAR) / PPQ) + 1;
  return `${bar}.${beat}`;
}

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

export function sessionSheet(project: Project, opts: { exportedFile?: string; date?: Date } = {}): string {
  const bpm = project.bpm, tempo = tempoOf(project);
  const at = (tick: number) => `bar ${barBeat(tick)} · ${clock(secAt(tempo, tick))}`;
  const end = Math.max(0, ...project.clips.map((c) => c.startTick + c.lengthTicks), ...project.sections.map((s) => s.startTick + s.lengthTicks));
  const lines: string[] = [];
  lines.push(`# ${project.name}`, "");
  lines.push(`**${bpm} BPM · ${project.key} ${project.scale} · ${clock(secAt(tempo, end))} long**${opts.exportedFile ? ` · audio: \`${opts.exportedFile}\`` : ""}`);
  lines.push(`_Session sheet exported ${(opts.date ?? new Date()).toISOString().slice(0, 10)} from PulseForge Studio. Reply with comments as \`bar.beat: note\` or \`m:ss: note\`._`, "");

  if (project.sections.length) {
    lines.push("## Arrangement", "", "| Section | Starts | Length |", "|---|---|---|");
    for (const s of [...project.sections].sort((a, b) => a.startTick - b.startTick)) {
      lines.push(`| ${cell(s.name)} | ${at(s.startTick)} | ${Math.round(s.lengthTicks / TICKS_PER_BAR)} bars |`);
    }
    lines.push("");
  }

  lines.push("## Comments", "");
  if (project.markers.length) {
    for (const m of [...project.markers].sort((a, b) => a.tick - b.tick)) lines.push(`- **${at(m.tick)}**: ${m.name}`);
  } else {
    lines.push("_No markers yet. Add markers on the timeline ruler and they appear here as timestamped comments._");
  }
  lines.push("");

  if (project.notes.trim()) lines.push("## Notes", "", project.notes.trim(), "");

  const chans = project.mixer.channels.filter((c) => c.kind !== "master");
  if (chans.length) {
    const name = (id: string | null) => project.mixer.channels.find((c) => c.id === id)?.name ?? "—";
    lines.push("## Mix", "", "| Channel | Level | Pan | Effects | Notes |", "|---|---|---|---|---|");
    for (const c of chans) {
      const fx = c.effects.filter((e) => e.enabled).map((e) => e.presetName ?? e.type).join(", ") || "—";
      const extra = [c.muted ? "muted" : "", c.sidechainFromId ? `ducks under ${name(c.sidechainFromId)}` : ""].filter(Boolean).join("; ") || "";
      lines.push(`| ${cell(c.name)} | ${c.volumeDb > 0 ? "+" : ""}${c.volumeDb} dB | ${c.pan === 0 ? "C" : c.pan < 0 ? `L${Math.round(-c.pan * 100)}` : `R${Math.round(c.pan * 100)}`} | ${cell(fx)} | ${cell(extra)} |`);
    }
    lines.push("");
  }
  return lines.join("\n");
}
