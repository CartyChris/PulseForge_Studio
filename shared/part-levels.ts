/**
 * How loud a part will be, worked out from its notes: the loudness of every built-in sound was measured once
 * (part-levels.generated.ts) and adds up over the hits and notes that play. This is what lets the producer set
 * a balanced mix without rendering anything.
 */



/** The two pitches a preset is measured at. */
export const levelPitches = (category: string): [number, number] => (category === "Bass" ? [33, 45] : [60, 74]);
