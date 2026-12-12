import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import catalog from "./demo-library.json";
import { initializeArtwork } from "./artwork";
import type { ArtworkIndex } from "./artwork";
import type { GameAppearance } from "./appearance";
import type { AudioSettings } from "./audio";
import { visualDefaults } from "./visual";
import type { VisualPreferences } from "./visual";
import { launchDefaults } from "./gameLaunch";
import type { LaunchPreferences } from "./gameLaunch";
import { defaultGlass } from "./glass";
import type { GlassPreferences } from "./glass";

export type Game = (typeof catalog)[number];
export type Startup = "full" | "fast" | "off";
export type HomeSort = "recent" | "added" | "alphabetical";
export interface Settings {
  atmosphere?: unknown;
  startup: Startup;
  reducedMotion: boolean;
  transitions: boolean;
  adaptiveColors: boolean;
  glass: boolean;
  glassMaterials: GlassPreferences;
  homeSort: HomeSort;
  showWidgets: boolean;
  startupSound: boolean;
  coverMotion: "off" | "selected" | "visible";
  parallax: number;
  liveBackgrounds: boolean;
  uiScale: number;
  gameLaunch: LaunchPreferences;
  gamepadShortcut: "f8" | "f9" | "f10";
  searchShortcut: "ctrlf" | "ctrlk" | "f3";
  visual: VisualPreferences;
}
export interface Snapshot {
  games: Game[];
  settings: Settings;
  selectedId: string;
  library: Library;
  artwork: ArtworkIndex;
  appearance: Record<string, GameAppearance>;
}
export interface GameInput {
  title: string;
  description: string;
  genre: string;
  kind: "exe" | "uri";
  target: string;
  arguments: string[];
  directory: string;
  trackingPath: string;
}
export interface Collection {
  id: string;
  name: string;
  gameIds: string[];
}
export interface Session {
  id: number;
  gameId: string;
  startedAt: string;
  endedAt: string | null;
  seconds: number;
  status: "active" | "completed" | "interrupted" | "adjusted";
  seen: boolean;
}
export interface SteamInstall {
  app: number; title: string; status: string; library: string; path: string;
  kind: string; build: string; size: number; tracking: string;
}
export interface Library {
  steam?: Record<string, SteamInstall>;
  entries: Record<string, GameInput>;
  collections: Collection[];
  sessions: Session[];
  totalSeconds: number;
  sessionCount: number;
  totals: Record<
    string,
    { seconds: number; count: number; lastPlayed: string }
  >;
  lastLaunched: Record<string, string>;
  hidden: string[];
  pinned: string[];
}
type Change =
  | { type: "gameFlags"; id: string; pinned: boolean; hidden: boolean }
  | { type: "saveGame"; id?: string; game: GameInput }
  | { type: "removeGame"; id: string }
  | { type: "setPlaytime"; id: string; seconds: number }
  | { type: "saveCollection"; id?: string; name: string; gameIds: string[] }
  | { type: "removeCollection"; id: string };
export async function changeLibrary(change: Change) {
  await writes;
  return invoke<Snapshot>("change_library", { change });
}
export const pickPath = (kind: "game" | "exe" | "directory") =>
  invoke<string | null>("pick_library_path", { kind });
export const readGameFile = (path: string) =>
  invoke<GameInput>("read_game_file", { path });
export async function transferLibrary(restore: boolean) {
  await writes;
  return invoke<Snapshot | null>("transfer_library", { restore });
}
export const onLibraryChange = (callback: () => void) =>
  listen("library-changed", callback);
export const windowsStartup = (enabled?: boolean) => invoke<boolean>("windows_startup", { enabled });
export const emptyLibrary = (): Library => ({
  entries: {},
  collections: [],
  sessions: [],
  totalSeconds: 0,
  sessionCount: 0,
  totals: {},
  lastLaunched: {},
  hidden: [],
  pinned: [],
});
export function playTime(value: number) {
  if (value < 60) return `${value} с`;
  if (value < 3600) return `${Math.floor(value / 60)} мин`;
  return `${Math.floor(value / 3600)} ч ${Math.floor((value % 3600) / 60)} мин`;
}
export const appDate = (date: string) =>
  new Date(date.replace(" ", "T") + "Z").toLocaleString("ru-RU");
export const defaults: Settings = {
  startup: "full",
  reducedMotion: false,
  transitions: true,
  adaptiveColors: true,
  glass: true,
  glassMaterials: defaultGlass,
  homeSort: "recent",
  showWidgets: true,
  startupSound: true,
  coverMotion: "selected",
  parallax: 25,
  liveBackgrounds: true,
  uiScale: 100,
  gameLaunch: launchDefaults,
  gamepadShortcut: "f10",
  searchShortcut: "ctrlf",
  visual: visualDefaults,
};
export const desktop = isTauri();
export const windowHandle = desktop ? getCurrentWindow() : null;
const key = "lumora.preview.v1";
export const demo = (): Snapshot => ({
  games: structuredClone(catalog),
  settings: { ...defaults },
  selectedId: catalog[0].id,
  library: emptyLibrary(),
  artwork: {},
  appearance: {},
});

function preview(): Snapshot {
  const state = demo();
  const saved = JSON.parse(localStorage.getItem(key) || "{}");
  state.settings = { ...defaults, ...saved.settings };
  state.settings.gameLaunch = { ...launchDefaults, ...saved.settings?.gameLaunch };
  state.settings.glassMaterials = { ...defaultGlass, ...saved.settings?.glassMaterials };
  state.settings.visual = mergeVisual(saved.settings?.visual);
  state.selectedId =
    state.games.find((g) => g.id === saved.selectedId)?.id ?? state.selectedId;
  state.games.forEach((game) => {
    game.favorite = saved.favorites?.includes(game.id) === true;
  });
  return state;
}

export async function loadLibrary(): Promise<Snapshot> {
  if (!desktop) return preview();
  const [state] = await Promise.all([
    invoke<Snapshot>("bootstrap"),
    initializeArtwork(),
  ]);
  return {
    ...state,
    settings: { ...defaults, ...state.settings, gameLaunch: { ...launchDefaults, ...state.settings?.gameLaunch },
      glassMaterials: { ...defaultGlass, ...state.settings?.glassMaterials }, visual: mergeVisual(state.settings?.visual) },
    artwork: state.artwork ?? {},
    appearance: state.appearance ?? {},
  };
}

function mergeVisual(value?: VisualPreferences): VisualPreferences {
  return { ...visualDefaults, ...value,
    library: { ...visualDefaults.library, ...value?.library }, home: { ...visualDefaults.home, ...value?.home } };
}
type Edit =
  | { kind: "select"; id: string }
  | { kind: "favorite"; id: string; favorite: boolean }
  | { kind: "settings"; settings: Settings }
  | { kind: "audioSettings"; value: AudioSettings };
let writes = Promise.resolve();
export function flushSettings(): Promise<void> {
  return writes;
}

export function persist(edit: Edit): Promise<void> {
  const save = async () => {
    if (desktop) {
      switch (edit.kind) {
        case "select":
          return invoke<void>("select_game", { id: edit.id });
        case "favorite":
          return invoke<void>("set_favorite", {
            id: edit.id,
            favorite: edit.favorite,
          });
        case "settings":
          return invoke<void>("save_settings", { settings: edit.settings });
        case "audioSettings":
          return invoke<void>("audio_save_settings", { value: edit.value });
      }
    }
    const state = preview();
    if (edit.kind === "audioSettings") return;
    if (edit.kind === "select") state.selectedId = edit.id;
    if (edit.kind === "settings") state.settings = edit.settings;
    if (edit.kind === "favorite") {
      const game = state.games.find((g) => g.id === edit.id);
      if (game) game.favorite = edit.favorite;
    }
    localStorage.setItem(
      key,
      JSON.stringify({
        selectedId: state.selectedId,
        settings: state.settings,
        favorites: state.games.filter((g) => g.favorite).map((g) => g.id),
      }),
    );
  };
  const pending = writes.then(save);
  writes = pending.catch(() => {});
  return pending;
}

export async function warmArt(paths: string[]) {
  await Promise.all(
    paths.map((path) => {
      const img = new Image();
      img.src = path;
      return img.decode().catch(() => {});
    }),
  );
}

export function withDeadline<T>(
  promise: Promise<T>,
  milliseconds: number,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(
      () => reject(new Error("Истекло время ожидания")),
      milliseconds,
    );
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
