import { invoke } from "@tauri-apps/api/core";
import type { AudioConfig, Playlist, Track } from "./audio";
import type { GameAppearance } from "./appearance";

export const soundtrackSite = "https://downloads.khinsider.com/";
export const soundtrackSearch = (query: string) => soundtrackSite + "search?" + new URLSearchParams({ search: query });
export type Provider = "local" | "khinsider";
export interface ProviderSettings { khinsider: boolean; previewVolume: number; }
export interface Album {
  id: string; title: string; url: string; cover: string | null; kind: string | null;
  year: number | null; count: number | null; durationMs: number | null; formats: string[];
}
export interface Song {
  id: string; url: string; title: string; durationMs: number | null; formats: string[]; sizes: string[];
}
export interface AlbumPage { album: Album; tracks: Song[]; }
export interface MusicFile {
  file: string; title: string; format: string; bytes: number; durationMs: number | null;
  provider: Provider; album: string | null; sourceUrl: string | null; artist: string | null;
  addedAt: string; usedBy: string[]; global: boolean;
}
export interface MusicLibrary {
  files: MusicFile[]; games: Record<string, string>; bytes: number; folder: string;
}
export interface Assignment { appearance: GameAppearance | null; config: AudioConfig | null; }
export type Placement = Omit<Track, "start" | "volume"> & { start?: number };
export type AssignCallback = (id: string | null, result: Assignment) => void;
type PreviewAction =
  | { type: "play"; file: string; startMs: number; volume: number; repeat: boolean }
  | { type: "pause" | "resume" | "stop" }
  | { type: "seek"; positionMs: number }
  | { type: "volume"; level: number }
  | { type: "repeat"; enabled: boolean };

export const music = {
  settings: (value?: ProviderSettings) => invoke<ProviderSettings>("music_provider_settings", { value }),
  find: (query: string, ticket: string) => invoke<Album[]>("soundtrack_find", { query, ticket }),
  album: (id: string, ticket: string) => invoke<AlbumPage>("soundtrack_album", { id, ticket }),
  health: (ticket: string) => invoke<void>("soundtrack_health", { ticket }),
  cancel: (ticket: string) => invoke<void>("soundtrack_cancel", { ticket }),
  open: (url: string) => invoke<void>("soundtrack_open", { url }),
  savedAlbum: (url: string) => invoke<AlbumPage | null>("soundtrack_saved_album", { url }),
  import: (origin: { url: string; title: string; album: string }) =>
    invoke<{ tracks: Track[]; failures: string[] }>("soundtrack_import", { origin }),
  library: () => invoke<MusicLibrary>("music_library"),
  preview: (owner: string, action: PreviewAction) => invoke<void>("music_preview", { owner, action }),
  assign: (game: string | null, tracks: Placement[]) => invoke<Assignment>("music_assign", { game, tracks }),
  remove: (files: string[]) => invoke<number>("music_remove", { files }),
  folder: () => invoke<void>("music_folder"),
};

export function appendTracks(playlist: Playlist, tracks: Placement[]): Playlist {
  const next = new Map(playlist.tracks.map(track => [track.file, track]));
  for (const track of tracks) {
    const existing = next.get(track.file);
    next.set(track.file, existing
      ? { ...existing, start: track.start ?? existing.start }
      : { ...track, start: track.start ?? 0, volume: 100 });
  }
  if (next.size > 32) throw new Error("В плейлисте может быть до 32 композиций.");
  return { ...playlist, tracks: [...next.values()] };
}

export function timeLabel(milliseconds: number | null | undefined) {
  if (milliseconds == null) return "—";
  const seconds = Math.floor(milliseconds / 1000);
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

export function sizeLabel(bytes: number) {
  if (bytes < 1024) return bytes + " Б";
  if (bytes < 1024 ** 2) return (bytes / 1024).toLocaleString("ru", { maximumFractionDigits: 1 }) + " КиБ";
  return (bytes / 1024 ** 2).toLocaleString("ru", { maximumFractionDigits: 1 }) + " МиБ";
}
