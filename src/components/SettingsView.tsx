import type { Settings } from "../lib/platform";
import { Monitor, Sparkles, SlidersHorizontal, Volume2 } from "lucide-react";
type SwitchKey =
  | "reducedMotion"
  | "transitions"
  | "adaptiveColors"
  | "glass"
  | "showWidgets"
  | "liveBackgrounds"
  | "startupSound";
const switches: [SwitchKey, string][] = [
  ["adaptiveColors", "Акцент в цвет игры"],
  ["transitions", "Плавная смена оформления"],
  ["glass", "Размытие панелей"],
  ["showWidgets", "Виджеты на главной"],
  ["liveBackgrounds", "Живые фоны игр"],
  ["reducedMotion", "Уменьшенное движение"],
  ["startupSound", "Звук запуска"],
];
export function SettingsView({
  settings,
  change,
  replay,
  children,
}: {
  settings: Settings;
  change: (settings: Settings) => void;
  replay: () => void;
  children?: React.ReactNode;
}) {
  return (
    <section className="page">
      <p className="eyebrow">
        <SlidersHorizontal /> Персонализация
      </p>
      <h1>Настройки</h1>
      <div className="settings-panels">
        <div className="settings-panel">
          <h2>
            <Monitor /> Интерфейс
          </h2>
          <label className="setting">
            <span>Масштаб интерфейса</span>
            <span className="inline">
              <input
                type="range"
                min="85"
                max="115"
                step="5"
                value={settings.uiScale}
                onChange={(e) =>
                  change({ ...settings, uiScale: Number(e.target.value) })
                }
              />
              {settings.uiScale}%
            </span>
          </label>
          {switches.map(([key, label]) => (
            <label className="setting" key={key}>
              <span>{label}</span>
              <input
                className="switch"
                type="checkbox"
                checked={settings[key]}
                onChange={(e) => change({ ...settings, [key]: e.target.checked })}
              />
            </label>
          ))}
          <label className="setting">
            <span>Интенсивность параллакса</span>
            <span className="inline">
              <input type="range" min={0} max={100} value={settings.parallax}
                onChange={(e) => change({ ...settings, parallax: e.target.valueAsNumber })} />
              <span className="setting-value" aria-hidden="true">{settings.parallax}%</span>
            </span>
          </label>
          <div className="setting">
            <span className="inline">
              <Sparkles /> Анимация запуска
            </span>
            <div className="segmented">
              {(["full", "fast", "off"] as const).map((mode, i) => (
                <button
                  key={mode}
                  aria-pressed={settings.startup === mode}
                  onClick={() => change({ ...settings, startup: mode })}
                >
                  {["Полная", "Быстрая", "Выкл."][i]}
                </button>
              ))}
            </div>
          </div>
          <button className="secondary" onClick={replay}>
            <Volume2 /> Предпросмотр запуска
          </button>
        </div>
        {children}
      </div>
    </section>
  );
}
