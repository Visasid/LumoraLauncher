import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import catalog from "./demo-library.json";

export type Game = (typeof catalog)[number];
export type Startup = "full" | "fast" | "off";
export interface Settings {
  startup: Startup;
  reducedMotion: boolean;
  transitions: boolean;
  adaptiveColors: boolean;
  glass: boolean;
  showWidgets: boolean;
  startupSound: boolean;
  uiScale: number;
}
export interface Snapshot {
  games: Game[];
  settings: Settings;
  selectedId: string;
}
export const defaults: Settings = {
  startup: "full",
  reducedMotion: false,
  transitions: true,
  adaptiveColors: true,
  glass: true,
  showWidgets: true,
  startupSound: true,
  uiScale: 100,
};
export const desktop = isTauri();
export const windowHandle = desktop ? getCurrentWindow() : null;
const key = "lumora.preview.v1";
export const demo = (): Snapshot => ({
  games: structuredClone(catalog),
  settings: { ...defaults },
  selectedId: catalog[0].id,
});

function preview(): Snapshot {
  const state = demo();
  const saved = JSON.parse(localStorage.getItem(key) || "{}");
  state.settings = { ...defaults, ...saved.settings };
  state.selectedId =
    state.games.find((g) => g.id === saved.selectedId)?.id ?? state.selectedId;
  state.games.forEach((game) => {
    game.favorite = saved.favorites?.includes(game.id) === true;
  });
  return state;
}

export async function loadLibrary(): Promise<Snapshot> {
  return desktop ? invoke<Snapshot>("bootstrap") : preview();
}
type Edit =
  | { kind: "select"; id: string }
  | { kind: "favorite"; id: string; favorite: boolean }
  | { kind: "settings"; settings: Settings };
let writes = Promise.resolve();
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
      }
    }
    const state = preview();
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
