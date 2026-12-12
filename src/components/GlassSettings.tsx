import { useRef, useState } from "react";
import { Layers3, Play, RotateCcw } from "lucide-react";
import { defaultGlass, glassProperties, useGlassLight } from "../lib/glass";
import type { GlassPreferences } from "../lib/glass";
import type { Settings } from "../lib/platform";
import { useSettingsSectionActive } from "./SettingsView";
import { resetIfChanged, SettingChoice, SettingRange, SettingSelect, SettingSwitch } from "./SettingControls";

let edgeMap: string | undefined;
function getEdgeMap() {
  if (edgeMap) return edgeMap;
  const canvas = document.createElement("canvas");
  canvas.width = 160;
  canvas.height = 48;
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;
  const data = ctx.createImageData(canvas.width, canvas.height);
  const halfWidth = canvas.width / 2;
  const halfHeight = canvas.height / 2;
  const radius = 10;
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const u = x + 0.5 - halfWidth;
      const v = y + 0.5 - halfHeight;
      const dx = Math.abs(u) - (halfWidth - radius);
      const dy = Math.abs(v) - (halfHeight - radius);
      const corner = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
      const distance = radius - corner - Math.min(Math.max(dx, dy), 0);
      const faceX = corner ? Math.max(dx, 0) / corner : Number(dx > dy);
      const faceY = corner ? Math.max(dy, 0) / corner : Number(dy >= dx);
      const bend = 106 * Math.pow(Math.max(0, 1 - Math.max(0, distance) / 13), 1.45);
      const i = (y * canvas.width + x) * 4;
      data.data[i] = 128 - Math.sign(u) * faceX * bend;
      data.data[i + 1] = 128 - Math.sign(v) * faceY * bend;
      data.data[i + 2] = 128;
      data.data[i + 3] = 255;
    }
  }
  ctx.putImageData(data, 0, 0);
  edgeMap = canvas.toDataURL();
  return edgeMap;
}

export function GlassRefraction({ amount, thickness }: { amount: number; thickness: number }) {
  const map = getEdgeMap();
  if (!map) return null;
  return <svg className="glass-optics" width="0" height="0" aria-hidden="true">
    <defs>
      <filter id="lumora-glass-refraction" x="0" y="0" width="1" height="1"
        filterUnits="objectBoundingBox" primitiveUnits="objectBoundingBox" colorInterpolationFilters="sRGB">
        <feImage href={map} x="0" y="0" width="1" height="1" preserveAspectRatio="none" result="edge" />
        <feDisplacementMap in="SourceGraphic" in2="edge" scale={amount * (0.0006 + thickness * 0.00001)}
          xChannelSelector="R" yChannelSelector="G" />
      </filter>
    </defs>
  </svg>;
}

const levels = [
  ["lite", "Облегчённый"], ["balanced", "Сбалансированный"], ["advanced", "Расширенный"],
] as const;
const styles = [
  ["mixed", "Комбинированный"], ["frosted", "Матовое стекло"], ["clear", "Прозрачное стекло"],
  ["liquid", "Жидкое стекло"], ["custom", "Пользовательский"],
] as const;
const sliders = [
  ["transparency", "Общая прозрачность"], ["clear", "Прозрачность Clear Glass"],
  ["frosted", "Прозрачность Frosted Glass"], ["blur", "Интенсивность размытия"],
  ["refraction", "Интенсивность преломления"], ["edge", "Выраженность граней"],
  ["reflection", "Интенсивность отражений"], ["gloss", "Интенсивность бликов"],
  ["thickness", "Толщина стекла"],
] as const;
const switches = [
  ["pointer", "Реакция бликов на курсор"], ["tint", "Акцент в цвет игры"],
  ["contrast", "Адаптация контрастности"], ["brightDimming", "Затемнение на светлых фонах"],
] as const;

export function GlassSettings({ settings, images, accent, change }: {
  settings: Settings;
  images: { current: string; light: string; dark: string };
  accent: string;
  change: (next: Settings) => void;
}) {
  const [background, setBackground] = useState<keyof typeof images>("current");
  const image = images[background];
  const preview = useRef<HTMLDivElement>(null);
  const value = settings.glassMaterials;
  const active = useSettingsSectionActive();
  const light = useGlassLight(preview, image, active && settings.glass && (value.contrast || value.brightDimming));
  const update = (next: GlassPreferences, glass = settings.glass) => change({ ...settings, glass, glassMaterials: next });
  const swatches = [
    ["frosted", "Матовое"], ["clear", "Прозрачное"], ["liquid", "Жидкое"], ["tinted", "Цветное"],
  ] as const;
  return <div className="settings-panel glass-settings">
    <h2 data-setting-search="liquid clear tinted frosted прозрачность размытие"><Layers3 /> Стеклянные материалы</h2>
    <div className="glass-preview-tools">
      <label htmlFor="glass-preview-background">Фон предпросмотра</label>
      <select id="glass-preview-background" value={background}
        onChange={event => setBackground(event.target.value as keyof typeof images)}>
        <option value="current">Выбранная игра</option>
        <option value="light">Светлый</option>
        <option value="dark">Тёмный</option>
      </select>
    </div>
    <div className="glass-preview" ref={preview} style={{
      ...glassProperties(value, light), "--accent": accent,
    } as React.CSSProperties} aria-label="Предпросмотр материалов">
      <img alt="" src={image} />
      <div className="glass-samples">
        {swatches.map(([material, label]) => <button type="button" key={material} className="glass-sample"
          title={material === "tinted" ? "Включить адаптивный цвет" : "Применить стиль"}
          onClick={() => update(material === "tinted" ? { ...value, tint: true } : { ...value, style: material }, true)}
          data-material={material} data-glass-interactive>
          <span>{label}</span>{material === "liquid" && <Play />}
        </button>)}
      </div>
    </div>
    <SettingSwitch label="Стеклянные панели" value={settings.glass} change={glass => update(value, glass)}
      reset={settings.glass ? undefined : () => update(value, true)} />
    <SettingChoice label="Качество стекла" options={levels} value={settings.glass ? value.quality : undefined}
      change={quality => update({ ...value, quality }, true)}
      reset={resetIfChanged(value.quality, defaultGlass.quality, quality => update({ ...value, quality }))} />
    <SettingSelect label="Общий стиль" options={styles} value={value.style} change={style => update({ ...value, style })}
      reset={resetIfChanged(value.style, defaultGlass.style, style => update({ ...value, style }))} />
    {sliders.map(([key, label]) => {
      const change = (amount: number) => update({ ...value, [key]: amount });
      return <SettingRange key={key} label={label} value={value[key]} change={change}
        disabled={!settings.glass || (key === "refraction" && value.quality !== "advanced")}
        reset={resetIfChanged(value[key], defaultGlass[key], change)} />;
    })}
    {switches.map(([key, label]) => {
      const change = (enabled: boolean) => update({ ...value, [key]: enabled });
      return <SettingSwitch key={key} label={label} value={value[key]} change={change}
        disabled={!settings.glass || (key === "pointer" && value.quality === "lite")}
        reset={resetIfChanged(value[key], defaultGlass[key], change)} />;
    })}
    <button type="button" className="secondary" onClick={() => update(defaultGlass, true)}>
      <RotateCcw /> Сбросить стеклянные материалы
    </button>
  </div>;
}
