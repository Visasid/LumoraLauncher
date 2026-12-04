import { useEffect, useState } from "react";
import { desktop, windowsStartup } from "../lib/platform";
import type { HomeSort, Settings } from "../lib/platform";
import { audio } from "../lib/audio";
import { Monitor, Sparkles, SlidersHorizontal, Volume2 } from "lucide-react";
type SwitchKey =
  | "reducedMotion"
  | "transitions"
  | "adaptiveColors"
  | "showWidgets"
  | "liveBackgrounds"
  | "startupSound";
const switches: [SwitchKey, string][] = [
  ["adaptiveColors", "Акцент в цвет игры"],
  ["transitions", "Плавная смена оформления"],
  ["showWidgets", "Виджеты на главной"],
  ["liveBackgrounds", "Живые фоны игр"],
  ["reducedMotion", "Уменьшенное движение"],
  ["startupSound", "Звук заставки Lumora"],
];
type QualitySettings = Pick<Settings, "glass" | "transitions" | "liveBackgrounds" | "coverMotion" | "parallax">;
const profiles: { label: string; settings: QualitySettings; glassQuality?: Settings["glassMaterials"]["quality"] }[] = [
  { label: "Минимальный", settings: { glass: false, transitions: false, liveBackgrounds: false, coverMotion: "off", parallax: 0 } },
  { label: "Сбалансированный", settings: { glass: true, transitions: true, liveBackgrounds: true, coverMotion: "selected", parallax: 25 }, glassQuality: "balanced" },
  { label: "Максимальный", settings: { glass: true, transitions: true, liveBackgrounds: true, coverMotion: "visible", parallax: 50 }, glassQuality: "advanced" },
];
export function SettingsView({
  settings,
  change,
  replay,
  about,
  children,
}: {
  settings: Settings;
  change: (settings: Settings) => void;
  replay: () => void;
  about: React.ReactNode;
  children?: React.ReactNode;
}) {
  const [startup, setStartup] = useState<boolean>();
  const [updatingStartup, setUpdatingStartup] = useState(false);
  const [startupError, setStartupError] = useState("");
  useEffect(() => {
    if (!desktop) return;
    let live = true;
    void windowsStartup().then(enabled => {
      if (live) setStartup(enabled === true);
    }).catch(error => {
      if (live) setStartupError(String(error));
    });
    return () => { live = false; };
  }, []);
  async function updateStartup(enabled: boolean) {
    setStartupError("");
    setUpdatingStartup(true);
    try {
      setStartup(await windowsStartup(enabled));
    } catch (error) {
      setStartupError(String(error));
    } finally {
      setUpdatingStartup(false);
    }
  }
  const currentProfile = profiles.find(profile =>
    (Object.keys(profile.settings) as (keyof QualitySettings)[]).every(key => profile.settings[key] === settings[key]) &&
    (!profile.glassQuality || profile.glassQuality === settings.glassMaterials.quality),
  );
  return (
    <section className="page" onChangeCapture={event => {
      const input = event.target;
      if (desktop && input instanceof HTMLInputElement && input.type === "checkbox") {
        void audio.cue(input.checked ? "toggleOn" : "toggleOff").catch(() => {});
      }
    }}>
      <p className="eyebrow">
        <SlidersHorizontal /> Персонализация
      </p>
      <h1>Настройки</h1>
      <div className="settings-panels">
        {about}
        <div className="settings-panel">
          <h2>
            <Monitor /> Интерфейс
          </h2>
          <div className="setting quality-setting">
            <span>{currentProfile ? "Профиль качества" : "Профиль качества · свой"}</span>
            <div className="segmented" role="group" aria-label="Профиль качества">
              {profiles.map(profile => (
                <button key={profile.label} aria-pressed={currentProfile === profile}
                  onClick={() => change({ ...settings, ...profile.settings, glassMaterials: {
                    ...settings.glassMaterials, quality: profile.glassQuality ?? settings.glassMaterials.quality,
                  } })}>
                  {profile.label}
                </button>
              ))}
            </div>
          </div>
          {desktop && <label className="setting">
            <span>Запускать Lumora при входе в Windows</span>
            <input className="switch" type="checkbox" checked={startup === true}
              disabled={startup === undefined || updatingStartup}
              onChange={event => void updateStartup(event.target.checked)} />
          </label>}
          {startupError && <p className="editor-error" role="alert">{startupError}</p>}
          <label className="setting">
            <span>Сортировка игр на главной</span>
            <select value={settings.homeSort} onChange={event => change({ ...settings, homeSort: event.target.value as HomeSort })}>
              <option value="recent">По недавно запущенным</option>
              <option value="added">По порядку добавления</option>
              <option value="alphabetical">По алфавиту</option>
            </select>
          </label>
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
