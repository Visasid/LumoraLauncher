import { invoke } from "@tauri-apps/api/core";
import type { Preview } from "./achievements";
import type { Session, Startup } from "./platform";

export interface LaunchPreferences {
  mode: Startup;
  animateReturn: boolean;
  zoom: boolean;
  dim: boolean;
  vignette: boolean;
  indicator: boolean;
  launchSound: boolean;
  returnSound: boolean;
  launchVolume: number;
  returnVolume: number;
  showRecaps: boolean;
  recapSeconds: number;
  minimize: boolean;
  autoOpen: boolean;
  timeout: number;
}

export const launchDefaults: LaunchPreferences = {
  mode: "full", animateReturn: true, zoom: true, dim: true, vignette: true, indicator: true,
  launchSound: true, returnSound: true, launchVolume: 55, returnVolume: 46, showRecaps: true, recapSeconds: 22,
  minimize: false, autoOpen: false, timeout: 60,
};
export const launchMillis = { full: 660, fast: 300, off: 0 } as const;

export type LaunchStatus =
  | { phase: "waitingForProcess" | "running"; sessionId: number }
  | { phase: "returning"; sessionId: number; counted: boolean }
  | { phase: "handedOff" | "cancelled" }
  | { phase: "failed"; message: string };

export interface Recap {
  id: number;
  gameId: string;
  endedAt: string;
  seconds: number;
  totalSeconds: number;
  awards: Preview[];
  earnedBefore: number;
  earnedAfter: number;
  total: number;
  completed: boolean;
  manual: boolean;
  syncing: boolean;
  syncError: string | null;
}

export const gameLaunch = {
  begin: (id: string) => invoke<LaunchStatus>("begin_game_launch", { id }),
  status: (game: string, session: number) => invoke<LaunchStatus>("game_launch_status", { game, session }),
  cancel: (game: string, session: number) => invoke<LaunchStatus>("cancel_game_wait", { game, session }),
  recap: (session: number) => invoke<Recap>("session_recap", { session }),
  pending: () => invoke<number[]>("pending_recaps"),
  dismiss: (session: number) => invoke<void>("dismiss_recap", { session }),
  history: (before: number) => invoke<Session[]>("session_history", { before }),
};
