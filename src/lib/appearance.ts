import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { Playlist } from "./audio";
import type { GameArtwork } from "./artwork";
import type { Startup } from "./platform";

export interface Appearance {
  accent?: string | null;
  parallax?: number | null;
  liveBackground?: boolean | null;
  zoom?: number | null;
  backgroundX?: number | null;
  backgroundY?: number | null;
  darkness?: number | null;
  logoSize?: number | null;
  centerLogo?: boolean;
  launchMode?: Startup | null;
}
export interface GameAppearance {
  atmosphere?: unknown;
  options: Appearance;
  video?: string | null;
  music?: Playlist | null;
}

export const saveAppearance = (id: string, options: Appearance) =>
  invoke<GameAppearance>("appearance_save", { id, options });

export const selectBackgroundVideo = (id: string, remove: boolean) =>
  invoke<GameAppearance | null>("appearance_video", { id, remove });

const paletteCache = new Map<string, string | null>();
export function paletteKey(media?: GameArtwork["assets"]) {
  return [media?.wide?.thumbnail, media?.hero?.thumbnail, media?.grid?.thumbnail]
    .filter(Boolean).join("/");
}

export function usePalette(id: string, source: string, enabled: boolean) {
  const [derived, setDerived] = useState<{ source: string; accent: string | null }>();
  useEffect(() => {
    if (!source || !enabled) return;
    const cached = paletteCache.get(source);
    if (cached !== undefined) {
      setDerived({ source, accent: cached });
      return;
    }
    let current = true;
    const delay = window.setTimeout(() => {
      void invoke<string | null>("appearance_palette", { id }).then(accent => {
        if (!current) return;
        if (paletteCache.size >= 128) paletteCache.clear();
        paletteCache.set(source, accent);
        setDerived({ source, accent });
      }).catch(() => {});
    }, 180);
    return () => {
      current = false;
      window.clearTimeout(delay);
    };
  }, [id, source, enabled]);
  return enabled && derived?.source === source ? derived.accent : null;
}
