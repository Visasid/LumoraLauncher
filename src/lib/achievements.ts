import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface Preferences {
  enabled: boolean; automatic: boolean; sessionMinutes: number;
  cacheHours: number; rarityDays: number; rarity: boolean; spoilers: boolean;
  rareEffects: boolean; frames: boolean; cardProgress: boolean; hideEmpty: boolean;
  notifications: boolean; toastSeconds: number; toastPosition: string;
  sound: boolean; volume: number; minimumRarity: number; muteWhenPlaying: boolean;
  systemWhenHidden: boolean; retryOffline: boolean;
}
export interface Summary {
  total: number; earned: number; officialTotal: number; officialEarned: number;
  customized: boolean; completedAt: number | null; widget: boolean;
}
export interface Overview { preferences: Preferences; summaries: Record<string, Summary>; }
export interface Binding {
  appId: number | null; mode: "manual" | "automatic"; autoMinutes: number | null;
  widget: boolean; spoilers: boolean | null;
}
export interface Custom {
  title: string; description: string; requirement: string; category: string; secret: boolean;
}
export interface Entry extends Custom {
  id: number; source: "steam" | "custom"; excluded: boolean; rarity: number | null;
  position: number; earned: boolean; earnedAt: number | null;
  method: "manual" | "automatic" | "custom"; hasIcon: boolean;
}
export interface Detail {
  binding: Binding; summary: Summary; entries: Entry[];
  sync: { schemaAt: number | null; rarityAt: number | null; progressAt: number | null;
    attemptAt: number | null; error: string | null; };
}
export interface Award {
  id: number; gameId: string; gameTitle: string; title: string; description: string;
  rarity: number | null; completed: boolean;
}
export interface Preview { id: number; title: string; hasIcon: boolean; rarity: number | null; }
export interface SteamConnection {
  config: { account: string; enabled: boolean }; hasKey: boolean;
  localAccounts: { id: string; name: string }[];
}
export interface SteamStatus { name: string; public: boolean; }
export type Change =
  | { type: "configure"; value: Binding }
  | { type: "mark"; id: number; earned: boolean; date?: number; unknown: boolean }
  | { type: "custom"; id?: number; value: Custom }
  | { type: "exclude"; id: number; excluded: boolean }
  | { type: "remove" | "removeIcon"; id: number }
  | { type: "move"; id: number; direction: number };
export interface Statistics {
  totals: { method: string; earned: number; unknownDate: number }[];
  rarest: { game: string; title: string; rarity: number; date: number | null }[];
  recent: { game: string; title: string; rarity: number | null; date: number }[];
  rarityCounts: number[];
  chart: { label: string; count: number }[];
  history: { game: string; kind: string; mode: string; date: number | null; detectedAt: number; active: boolean }[];
}
export const achievements = {
  overview: () => invoke<Overview>("achievement_overview"),
  detail: (game: string) => invoke<Detail>("achievement_detail", { game }),
  preview: (game: string) => invoke<Preview[]>("achievement_preview", { game }),
  stats: (method: string, period: string) => invoke<Statistics>("achievement_stats", { method, period }),
  preferences: (value: Preferences) => invoke<void>("achievement_preferences", { value }),
  connection: () => invoke<SteamConnection>("achievement_connection"),
  openKeyPage: () => invoke<void>("open_steam_api_key_page"),
  connect: (change: { type: "check" | "connect"; account: string; key?: string } | { type: "disconnect" }) =>
    invoke<SteamStatus | null>("achievement_connect", { change }),
  candidates: (game: string) => invoke<{ appIds: number[]; source: string }>("achievement_candidates", { game }),
  infer: (game: string) => invoke<void>("achievement_infer", { game }),
  refresh: (game: string) => invoke<void>("achievement_refresh", { game }),
  change: (game: string, change: Change) => invoke<{ id: number | null; detail: Detail }>("achievement_change", { game, change }),
  icon: (id: number, locked: boolean) => invoke<string | null>("achievement_icon", { id, locked }).then(path => path ? convertFileSrc(path) : null),
  pickIcon: (game: string, id: number) => invoke<void>("achievement_pick_icon", { game, id }),
  onChange: (update: (value: { game: string | null; awards: Award[] }) => void) =>
    listen<{ game: string | null; awards: Award[] }>("achievements-changed", e => update(e.payload)),
};
export const rarityLabels = ["Обычное", "Необычное", "Редкое", "Эпическое", "Легендарное"];
export const methodLabels: Record<string, string> = {
  automatic: "Steam · автоматически", manual: "Steam · вручную", custom: "Пользовательские",
};
export function rarityRank(percent: number | null) {
  if (percent === null) return -1;
  if (percent < 1) return 4;
  if (percent < 5) return 3;
  if (percent < 10) return 2;
  if (percent < 50) return 1;
  return 0;
}
export const percent = (s?: Summary) => s?.total ? Math.floor(100 * s.earned / s.total) : 0;
export const complete = (s?: Summary) => Boolean(s?.total && s.earned === s.total);
export const displayDate = (value: number | null) => value ? new Date(value * 1000).toLocaleDateString("ru-RU") : "Дата неизвестна";
