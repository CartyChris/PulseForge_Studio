/** Several samples across the keyboard: each recorded at its own note, playing its own stretch of keys. */
import type { AudioAsset } from "../../shared/project";
import { midiToName } from "../../shared/time";
import type { SampleZone } from "../engine/sampler";
import { splitKeys } from "../engine/zones";

const NOTES = Array.from({ length: 128 }, (_, i) => i);

function NotePick({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <label className="zone-note"><span className="dim small">{label}</span>
      <select className="sel" value={value} onChange={(e) => onChange(Number(e.target.value))}>{NOTES.map((m) => <option key={m} value={m}>{midiToName(m)}</option>)}</select>
    </label>
  );
}

export function SampleZones({ assets, mainRoot, zones, onChange }: { assets: AudioAsset[]; mainRoot: number | null; zones: SampleZone[]; onChange: (z: SampleZone[]) => void }) {
  const patch = (i: number, p: Partial<SampleZone>) => zones.map((z, j) => (j === i ? { ...z, ...p } : z));
  const add = () => {
    const taken = [mainRoot, ...zones.map((z) => z.root)];
    const root = [60, 72, 48, 84, 36, 96, 24, 66, 54, 78, 42].find((m) => !taken.includes(m)) ?? NOTES.find((m) => !taken.includes(m))!;
    onChange(splitKeys(mainRoot, [...zones, { assetId: assets[0]!.id, root, lo: 0, hi: 127 }]));
  };
  return (
    <section className="card" style={{ marginTop: 12 }} aria-label="Key zones">
      <h3>Key Zones</h3>
      <p className="dim small" style={{ margin: "-4px 0 8px" }}>Add more recordings of an instrument, each at the note it was played. Every key uses the nearest one; other keys play the main sample.</p>
      {zones.map((z, i) => (
        <div className="zone-row" key={i}>
          <select className="sel" aria-label={`Zone ${i + 1} sample`} value={z.assetId} onChange={(e) => onChange(patch(i, { assetId: e.target.value }))}>
            {!assets.some((a) => a.id === z.assetId) && <option value={z.assetId}>Missing sample</option>}
            {assets.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <NotePick label="Recorded at" value={z.root} onChange={(root) => onChange(splitKeys(mainRoot, patch(i, { root })))} />
          <NotePick label="From" value={z.lo} onChange={(lo) => onChange(patch(i, { lo, hi: Math.max(lo, z.hi) }))} />
          <NotePick label="To" value={z.hi} onChange={(hi) => onChange(patch(i, { hi, lo: Math.min(hi, z.lo) }))} />
          <button className="mini-btn" aria-label={`Remove zone ${i + 1}`} onClick={() => onChange(splitKeys(mainRoot, zones.filter((_, j) => j !== i)))}>✕</button>
        </div>
      ))}
      <button className="btn small" disabled={!assets.length || zones.length >= 64} onClick={add}>+ Add sample</button>
      {!assets.length && <span className="dim small"> Import or record a sample first.</span>}
    </section>
  );
}
