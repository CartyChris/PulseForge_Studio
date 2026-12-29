/** A song's arrangement (or its first pattern) as a few coloured boxes. */
import type { Thumb } from "../../shared/project-diff";

export function SongThumb({ thumb }: { thumb?: Thumb }) {
  const rows = Math.max(3, ...(thumb ?? []).map(([row]) => row + 1));
  return (
    <svg className="song-thumb" viewBox={`0 0 1000 ${rows * 100}`} preserveAspectRatio="none" aria-hidden="true">
      {(thumb ?? []).map(([row, x, w, color], i) => <rect key={i} x={x} y={row * 100 + 14} width={w} height={72} fill={color} />)}
    </svg>
  );
}
