import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { Playlist } from "./audio";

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
}
export interface GameAppearance {
  options: Appearance;
  video?: string | null;
  music?: Playlist | null;
}

export const saveAppearance = (id: string, options: Appearance) =>
  invoke<GameAppearance>("appearance_save", { id, options });

export const selectBackgroundVideo = (id: string, remove: boolean) =>
  invoke<GameAppearance | null>("appearance_video", { id, remove });

const paletteCache = new Map<string, string | null>();
export function usePalette(id: string, file: string | undefined, enabled: boolean) {
  const [derived, setDerived] = useState<{ file: string; accent: string | null }>();
  useEffect(() => {
    if (!file || !enabled) return;
    const cached = paletteCache.get(file);
    if (cached !== undefined) {
      setDerived({ file, accent: cached });
      return;
    }
    let current = true;
    const delay = window.setTimeout(() => {
      void invoke<string | null>("appearance_palette", { id }).then(accent => {
        if (!current) return;
        if (paletteCache.size >= 128) paletteCache.clear();
        paletteCache.set(file, accent);
        setDerived({ file, accent });
      }).catch(() => {});
    }, 180);
    return () => {
      current = false;
      window.clearTimeout(delay);
    };
  }, [id, file, enabled]);
  return enabled && file && derived?.file === file ? derived.accent : null;
}
