import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { appDataDir } from "@tauri-apps/api/path";

export const artSlots = [
  ["grid", "Обложка"],
  ["wide", "Широкая обложка"],
  ["hero", "Фон"],
  ["logo", "Логотип"],
  ["icon", "Иконка"],
] as const;
export type Slot = (typeof artSlots)[number][0];
export interface Asset {
  file: string;
  thumbnail: string;
  animation: string | null;
  provider: string;
  providerId: string | null;
  credit: string | null;
}
export interface GameArtwork {
  assets: Partial<Record<Slot, Asset>>;
  matchId: number | null;
}
export type ArtworkIndex = Record<string, GameArtwork>;
export interface Match {
  id: number;
  name: string;
  verified: boolean;
  releaseDate: number | null;
}
export interface Choice {
  token: string;
  provider: "steam" | "steamgriddb";
  providerId: string;
  preview: string;
  motionPreview?: string | null;
  width: number;
  height: number;
  credit: string | null;
  mime: string | null;
}
export interface ArtPage {
  choices: Choice[];
  hasMore: boolean;
  notice?: string | null;
}
export type ArtFilter = "all" | "static" | "animated";

let cacheRoot: string | undefined;
let cacheSeparator = "/";
let initializing: Promise<void> | undefined;
export function initializeArtwork() {
  initializing ??= appDataDir()
    .then((path) => {
      if (typeof path === "string") {
        const separator = path.includes("\\") ? "\\" : "/";
        cacheSeparator = separator;
        cacheRoot = path.replace(/[\\/]+$/, "") + separator;
      }
    })
    .catch(() => {
      initializing = undefined;
    });
  return initializing;
}
export function artUrl(file?: string | null) {
  if (
    !cacheRoot ||
    !file ||
    !/^[a-f0-9]{64}-(?:thumb\.webp|full\.webp|motion\.(?:webp|gif))$/.test(file)
  )
    return undefined;
  return convertFileSrc(cacheRoot + ["artwork", file].join(cacheSeparator));
}
export function videoUrl(file?: string | null) {
  if (!cacheRoot || !file || !/^[a-f0-9]{32}\.(?:mp4|webm)$/.test(file))
    return undefined;
  return convertFileSrc(cacheRoot + ["backgrounds", file].join(cacheSeparator));
}
export const artKeyStatus = () => invoke<boolean>("art_key_status");
export const artSetKey = (key: string | null) =>
  invoke<void>("art_set_key", { key });
export const artTestKey = () => invoke<void>("art_test_key");
export const artSearch = (ticket: string, query: string) =>
  invoke<Match[]>("art_search", { ticket, query });
export const artGallery = (
  ticket: string,
  game: number,
  slot: Slot,
  page: number,
  motion: ArtFilter,
) => invoke<ArtPage>("art_gallery", { ticket, game, slot, page, motion });
export const artCancel = (ticket: string) =>
  invoke<void>("art_cancel", { ticket });
export const artBind = (id: string, game: number) =>
  invoke<ArtworkIndex>("art_bind", { id, game });
export const artApply = (id: string, token: string) =>
  invoke<ArtworkIndex>("art_apply", { id, token });
export const artRecommend = (id: string, game: number, ticket: string) =>
  invoke<{ index: ArtworkIndex; added: number; failures: string[] }>(
    "art_recommend",
    { id, game, ticket },
  );
export const artPickLocal = (id: string, slot: Slot) =>
  invoke<ArtworkIndex | null>("art_pick_local", { id, slot });
export const artRemove = (id: string, slot: Slot) =>
  invoke<ArtworkIndex>("art_remove", { id, slot });
export const artClean = () => invoke<number>("art_clean");
