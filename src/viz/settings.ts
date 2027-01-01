/** The visualizer's settings and the names of its scenes, apart from the renderer and its shaders, so that the studio can start without those. */
export type ColorMode = "song" | "accent" | "channels" | "rainbow" | "mono";

export interface VizSettings {
  intensity: number; // 0.3..1.6
  speed: number; // 0.2..2
  trails: number; // 0..1
  bloom: number; // 0..1.5
  grain: number; // 0..0.12
  aberration: number; // 0..2
  colorMode: ColorMode;
  /** 0.35..1 resolution cap; 0 = adaptive */
  quality: number;
}
export const DEFAULT_VIZ_SETTINGS: VizSettings = { intensity: 1, speed: 1, trails: 0.7, bloom: 0.8, grain: 0.035, aberration: 1, colorMode: "song", quality: 0 };

/** same ids, same order as SCENES in scenes.ts (viz.test.ts compares them) */
export const SCENE_IDS = ["flow", "halo", "nebula", "skyline", "orbs", "matrix", "warp", "galaxy", "kaleido", "phosphor", "monolith", "cavern", "planet"] as const;
