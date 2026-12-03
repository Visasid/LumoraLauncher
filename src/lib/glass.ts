import { useEffect, useState } from "react";
import type { CSSProperties, RefObject } from "react";

export interface GlassPreferences {
  quality: "lite" | "balanced" | "advanced";
  style: "frosted" | "clear" | "liquid" | "mixed" | "custom";
  transparency: number;
  clear: number;
  frosted: number;
  blur: number;
  refraction: number;
  edge: number;
  reflection: number;
  gloss: number;
  thickness: number;
  pointer: boolean;
  tint: boolean;
  contrast: boolean;
  brightDimming: boolean;
}

export const defaultGlass: GlassPreferences = {
  quality: "balanced", style: "mixed", transparency: 55, clear: 74, frosted: 45,
  blur: 52, refraction: 47, edge: 57, reflection: 50, gloss: 45, thickness: 55,
  pointer: true, tint: true, contrast: true, brightDimming: true,
};

export interface GlassLight { top: number; body: number; }
const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));

export function glassProperties(value: GlassPreferences, light?: GlassLight): CSSProperties {
  const lite = value.quality === "lite";
  const advanced = value.quality === "advanced";
  const boost = advanced ? 1.15 : 1;
  const shade = (region: number) => {
    const contrast = value.contrast ? clamp((region - 0.32) * 0.23, 0, 0.1) : 0;
    const bright = value.brightDimming ? clamp((region - 0.46) * 0.3, 0, 0.13) : 0;
    return contrast + bright;
  };
  const alpha = (specific: number, bias: number) =>
    clamp(1 - (value.transparency * 0.51 + specific * 0.49) / 100 + bias, 0.16, 0.88);
  return {
    "--glass-clear-alpha": alpha(value.clear, -0.055),
    "--glass-frost-alpha": alpha(value.frosted, 0.045),
    "--glass-liquid-alpha": alpha((value.clear + value.frosted) / 2, 0.02),
    "--glass-top-shade": shade(light?.top ?? 0.3),
    "--glass-body-shade": shade(light?.body ?? 0.3),
    "--glass-clear-blur": value.blur * (lite ? 0.017 : 0.06) + "px",
    "--glass-frost-blur": value.blur * (lite ? 0.045 : advanced ? 0.23 : 0.19) + "px",
    "--glass-liquid-blur": value.blur * (lite ? 0.025 : 0.095) + "px",
    "--glass-rim": value.edge * 0.004 * boost,
    "--glass-specular": value.gloss * 0.0038 * boost,
    "--glass-reflection": value.reflection * 0.0047 * boost,
    "--glass-depth": 0.6 + value.thickness * 0.027 * boost + "px",
    "--glass-tint-strength": value.tint ? "100%" : "0%",
  } as CSSProperties;
}

interface ImageMap { width: number; height: number; pixels: Uint8ClampedArray; }
const sampleWidth = 64;
const sampleHeight = 40;
const images = new Map<string, Promise<ImageMap | undefined>>();

function readImage(source: string) {
  const known = images.get(source);
  if (known) return known;
  const pending = new Promise<ImageMap | undefined>(resolve => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = sampleWidth;
      canvas.height = sampleHeight;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      try {
        context?.drawImage(image, 0, 0, sampleWidth, sampleHeight);
        const data = context?.getImageData(0, 0, sampleWidth, sampleHeight);
        resolve(data ? { width: image.naturalWidth, height: image.naturalHeight, pixels: data.data } : undefined);
      } catch {
        resolve(undefined);
      }
    };
    image.onerror = () => resolve(undefined);
    image.src = source;
  });
  if (images.size >= 48) images.delete(images.keys().next().value!);
  images.set(source, pending);
  return pending;
}

function lightFor(map: ImageMap, width: number, height: number, x: number, y: number, zoom: number): GlassLight {
  const fit = Math.max(width / map.width, height / map.height);
  const imageWidth = map.width * fit * zoom;
  const imageHeight = map.height * fit * zoom;
  const left = -(map.width * fit - width) * x * zoom - width * (zoom - 1) / 2;
  const top = -(map.height * fit - height) * y * zoom - height * (zoom - 1) / 2;
  function sample(begin: number, end: number) {
    let level = 0;
    let count = 0;
    for (let row = 0; row < sampleHeight; row++) {
      const point = ((row + 0.5) / sampleHeight * imageHeight + top) / height;
      if (point < begin || point > end) continue;
      for (let column = 0; column < sampleWidth; column++) {
        const pointX = (column + 0.5) / sampleWidth * imageWidth + left;
        if (pointX < 0 || pointX > width) continue;
        const index = (row * sampleWidth + column) * 4;
        level += (0.2126 * map.pixels[index] + 0.7152 * map.pixels[index + 1] + 0.0722 * map.pixels[index + 2]) / 255;
        count++;
      }
    }
    return count ? level / count : 0.3;
  }
  return { top: sample(0, 0.12), body: sample(0.32, 0.96) };
}

export function useGlassLight(
  root: RefObject<HTMLElement | null>, source: string, enabled: boolean, x = 65, y = 46, zoom = 100,
) {
  const [sample, setSample] = useState<GlassLight>();
  useEffect(() => {
    const node = root.current;
    if (!node || !source || !enabled) return;
    let current = true;
    let observer: ResizeObserver | undefined;
    let frame = 0;
    void readImage(source).then(map => {
      if (!current || !map) {
        if (current) setSample(undefined);
        return;
      }
      const sampleForSize = () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          if (!current || !node.clientWidth || !node.clientHeight) return;
          const value = lightFor(map, node.clientWidth, node.clientHeight, x / 100, y / 100, zoom / 100);
          setSample(value);
        });
      };
      observer = new ResizeObserver(sampleForSize);
      observer.observe(node);
      sampleForSize();
    });
    return () => {
      current = false;
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [root, source, enabled, x, y, zoom]);
  return enabled ? sample : undefined;
}

export function useGlassPointer(root: RefObject<HTMLElement | null>, enabled: boolean) {
  useEffect(() => {
    const node = root.current;
    if (!node || !enabled) return;
    let active: HTMLElement | undefined;
    let bounds: DOMRect | undefined;
    let x = 0, y = 0, frame = 0;
    const selector = "[data-glass-interactive], .hero-actions button, .rail-arrow, .top nav button, .top .icon";
    const clear = () => {
      if (active) {
        active.removeAttribute("data-glass-lit");
        active.style.removeProperty("--glass-pointer-x");
        active.style.removeProperty("--glass-pointer-y");
      }
      active = undefined;
      bounds = undefined;
      cancelAnimationFrame(frame);
      frame = 0;
    };
    const move = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || !(event.target instanceof Element)) return;
      const target = event.target.closest<HTMLElement>(selector) ?? undefined;
      if (target !== active) {
        clear();
        if (!target || target.matches(":disabled")) return;
        active = target;
        bounds = target.getBoundingClientRect();
      }
      if (!active || !bounds?.width || !bounds.height) return;
      x = clamp((event.clientX - bounds.left) / bounds.width) * 100;
      y = clamp((event.clientY - bounds.top) / bounds.height) * 100;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        active?.style.setProperty("--glass-pointer-x", x.toFixed(1) + "%");
        active?.style.setProperty("--glass-pointer-y", y.toFixed(1) + "%");
        active?.setAttribute("data-glass-lit", "");
      });
    };
    node.addEventListener("pointermove", move, { passive: true });
    node.addEventListener("pointerleave", clear);
    node.addEventListener("scroll", clear, { capture: true, passive: true });
    window.addEventListener("resize", clear);
    return () => {
      clear();
      node.removeEventListener("pointermove", move);
      node.removeEventListener("pointerleave", clear);
      node.removeEventListener("scroll", clear, true);
      window.removeEventListener("resize", clear);
    };
  }, [root, enabled]);
}
