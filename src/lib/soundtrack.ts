import { invoke } from "@tauri-apps/api/core";
import type { AudioConfig, Playlist, Track } from "./audio";
import type { GameAppearance } from "./appearance";

export type Source = "archive" | "ostdb";
export type Category = "all" | Source | "local";
export type Format = "mp3" | "flac" | "ogg" | "wav";
export const formats: Format[] = ["mp3", "flac", "ogg", "wav"];
export const sourceNames: Record<Source, string> = { archive: "Internet Archive", ostdb: "OSTDB" };
export interface ProviderSettings {
  archive: boolean; ostdb: boolean; previewVolume: number; preferredFormat: Format;
  parallelDownloads: number; cacheMib: number; autoCleanup: boolean;
}
export interface Album {
  id: string; title: string; url: string; cover: string | null; source: Source;
  game: string | null; igdbId: number | null; artist: string | null; year: number | null; count: number | null;
  available: number | null; license: string | null; links: { label: string; url: string }[];
}
export interface AudioId { item: string; file: string; }
export const audioKey = (id: AudioId) => JSON.stringify([id.item, id.file]);
export interface Variant { id: AudioId; format: Format; bytes: number | null; license: string | null; restricted: boolean; }
export interface Song {
  id: string; title: string; durationMs: number | null; number: number | null; artist: string | null; variants: Variant[];
}
export interface AlbumPage { album: Album; tracks: Song[]; }
export interface SearchPage { albums: Album[]; errors: string[]; more: boolean; }
export interface Progress { id: AudioId; phase: "waiting" | "downloading" | "done" | "failed" | "cancelled"; received: number; total: number | null; }
export interface Downloaded { id: AudioId; track: Track | null; error: string | null; }
export interface MusicFile {
  file: string; title: string; format: string; bytes: number; durationMs: number | null;
  provider: "local" | "archive"; album: string | null; sourceUrl: string | null; artist: string | null;
  albumId: string | null; trackId: string | null; licenseUrl: string | null;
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
  find: (query: string, category: Exclude<Category, "local">, page: number, ticket: string, hint?: string) =>
    invoke<SearchPage>("soundtrack_find", { request: { query, category, page, ticket, hint } }),
  album: (source: Source, id: string, ticket: string) => invoke<AlbumPage>("soundtrack_album", { source, id, ticket }),
  health: (source: Source, ticket: string) => invoke<void>("soundtrack_health", { source, ticket }),
  cancel: (ticket: string) => invoke<void>("soundtrack_cancel", { ticket }),
  open: (url: string) => invoke<void>("soundtrack_open", { url }),
  download: (ticket: string, files: AudioId[]) => invoke<Downloaded[]>("soundtrack_download", { ticket, files }),
  progress: (ticket: string) => invoke<Progress[]>("soundtrack_progress", { ticket }),
  library: () => invoke<MusicLibrary>("music_library"),
  preview: (owner: string, action: PreviewAction) => invoke<void>("music_preview", { owner, action }),
  onlinePreview: (request: { id: AudioId; owner: string; startMs: number; volume: number; repeat: boolean }) =>
    invoke<string>("soundtrack_preview", { request }),
  stopPreview: (owner: string) => invoke<void>("soundtrack_stop_preview", { owner }),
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
