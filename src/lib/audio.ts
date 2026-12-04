import { invoke } from "@tauri-apps/api/core";
import type { GameAppearance } from "./appearance";

export interface Track { file: string; title: string; start: number; volume?: number; provider?: "local" | "archive"; }
export interface Playlist {
  tracks: Track[];
  order: "sequence" | "shuffle" | "repeatTrack";
  repeat: boolean;
  volume: number;
}

export interface AudioSettings {
  musicEnabled: boolean;
  builtinMusic: boolean;
  musicVolume: number;
  normalizeVolume: boolean;
  uiEnabled: boolean;
  uiVolume: number;
  startupVolume: number;
  fadeMs: number;
  pauseMinimized: boolean;
  rememberPosition: boolean;
}

export interface AudioConfig { settings: AudioSettings; playlist: Playlist; }
export interface AudioStatus {
  track: string | null; playing: boolean; positionMs: number; error: string | null;
  preview?: PreviewStatus | null;
}
export interface PreviewStatus {
  owner: string; file: string; phase: "starting" | "playing" | "paused" | "finished" | "error";
  positionMs: number; durationMs: number | null; seekable: boolean; error: string | null;
}
export type Cue = "startup" | "select" | "page" | "menu" | "confirm" | "back" | "navigation" | "toggleOn" | "toggleOff"
  | "gameLaunch" | "gameReturn" | "error" | "achievement" | "rareAchievement"
  | "epicAchievement" | "legendaryAchievement" | "gameCompletion";

export const emptyPlaylist: Playlist = { tracks: [], order: "sequence", repeat: true, volume: 100 };
export const audio = {
  config: () => invoke<AudioConfig>("audio_config"),
  save: (value: AudioConfig) => invoke<void>("audio_save", { value }),
  saveGame: (id: string, playlist: Playlist) => invoke<GameAppearance>("audio_save_game", { id, playlist }),
  pick: (remaining: number) => invoke<{ tracks: Track[]; failures: string[] }>("audio_pick", { remaining }),
  scene: (id: string | null, minimized: boolean, covered: boolean, running: boolean, boot: boolean) =>
    invoke<void>("audio_scene", { id, minimized, covered, running, boot }),
  windowCovered: () => invoke<boolean>("audio_window_covered"),
  cue: (cue: Cue, level?: number, timelineMs?: number) => invoke<void>("audio_cue", { cue, level, timelineMs }),
  status: () => invoke<AudioStatus>("audio_status"),
};
