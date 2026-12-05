import { createContext, useContext, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, Ref } from "react";
import {
  DatabaseBackup, Gamepad2, Info, KeyRound, Layers3, Monitor, Music2, Palette,
  RotateCcw, Search, SlidersHorizontal, Sparkles, Trophy, X,
} from "lucide-react";
import { defaults, desktop, windowsStartup } from "../lib/platform";
import type { Settings } from "../lib/platform";
import { audio } from "../lib/audio";
import { EditorDialog } from "./LibraryEditor";
import { resetIfChanged, SettingChoice, SettingRange, SettingSelect, SettingSwitch } from "./SettingControls";

const categories = [
  ["about", "О Lumora", Info, "обновления stable beta версия"],
  ["general", "Общие", SlidersHorizontal, "автозапуск windows сортировка"],
  ["interface", "Интерфейс", Monitor, "масштаб виджеты производительность качество"],
  ["appearance", "Оформление", Palette, "дизайн цвет фон обои параллакс"],
  ["glass", "Стеклянные материалы", Layers3, "liquid clear tinted frosted прозрачность размытие"],
  ["animation", "Анимации", Sparkles, "заставка обложки движение"],
  ["music", "Музыка и звуки", Music2, "громкость аудио саундтрек плеер"],
  ["launch", "Запуск игр", Gamepad2, "игровой процесс возврат свернуть"],
  ["achievements", "Достижения", Trophy, "награды всплывающие уведомления редкость"],
  ["controls", "Управление", Gamepad2, "геймпад gamepad mode горячие клавиши клавиатура"],
  ["integrations", "Интеграции", KeyRound, "steamgriddb steam api"],
  ["data", "Данные и резервные копии", DatabaseBackup, "импорт экспорт восстановление"],
] as const;

export type SettingsCategory = (typeof categories)[number][0];
export type SettingsScreen = { back(): boolean };
type CategoryContent = Partial<Record<SettingsCategory, ReactNode>>;
type SearchEntry = { node: HTMLElement; id: SettingsCategory; label: string; haystack: string };
const normalize = (text: string) => text.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
const searchTargets = ".setting, label, [data-setting-search], summary, button, h3";
const inputs = "input:not([type=hidden]), select, textarea, button:not(.setting-reset), summary";
const firstControl = (node: HTMLElement) => node.matches(inputs) ? node : node.querySelector<HTMLElement>(inputs);
const SettingsSectionActive = createContext(true);
export const useSettingsSectionActive = () => useContext(SettingsSectionActive);

function indexSettings(host: HTMLElement): SearchEntry[] {
  const entries: SearchEntry[] = [];
  for (const [id, category, , aliases] of categories) {
    const panel = host.querySelector<HTMLElement>(`[data-settings-category="${id}"]`);
    if (!panel) continue;
    entries.push({ id, node: panel, label: category, haystack: normalize(category + " " + aliases) });
    for (const node of panel.querySelectorAll<HTMLElement>(searchTargets)) {
      if (node.closest("dialog, .music-tracks, .settings-preview, .update-version, .release-notes, .setting-reset") ||
        node.parentElement?.closest(".setting, [data-setting-search]")) continue;
      const control = firstControl(node);
      const title = node.matches(".setting") ? node.firstElementChild : node;
      const label = (control?.getAttribute("aria-label") || title?.textContent || "").trim();
      if (!label || label.length > 150) continue;
      const description = node.querySelector(".settings-hint")?.textContent || "";
      entries.push({ id, node, label, haystack: normalize(label + " " + description + " " + (node.dataset.settingSearch ?? "")) });
    }
  }
  return entries;
}

export function SettingsView({ panels, focusAbout, reset, ref }: {
  panels: CategoryContent; focusAbout: boolean;
  reset: (category: SettingsCategory | "all") => Promise<void>;
  ref?: Ref<SettingsScreen>;
}) {
  const [category, setCategory] = useState<SettingsCategory>("about");
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState<SearchEntry[]>([]);
  const [selected, select] = useState<{ node: HTMLElement }>();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const scroll = useRef<HTMLElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const activeCategory = category;
  useLayoutEffect(() => { if (focusAbout) setCategory("about"); }, [focusAbout]);
  const words = normalize(query).split(/\s+/).filter(Boolean);

  useLayoutEffect(() => {
    if (!query.trim() || !content.current) return;
    const host = content.current;
    const refresh = () => setIndex(indexSettings(host));
    refresh();
    const observer = new MutationObserver(refresh);
    observer.observe(host, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [Boolean(query.trim())]);

  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [activeCategory]);

  useLayoutEffect(() => {
    const node = selected?.node;
    if (!node?.isConnected) return;
    for (let details = node.closest("details"); details; details = details.parentElement?.closest("details") ?? null) {
      details.open = true;
    }
    const control = node.matches("[data-settings-category]") ? node.querySelector<HTMLElement>("h2") : firstControl(node);
    const el = control && !control.matches(":disabled") ? control : node;
    if (el.tabIndex < 0 && !el.hasAttribute("tabindex")) el.tabIndex = -1;
    el.focus({ preventScroll: true });
    node.scrollIntoView({ block: "center", inline: "nearest" });
    node.dataset.settingHighlight = "";
    const timer = window.setTimeout(() => delete node.dataset.settingHighlight, 2200);
    return () => {
      window.clearTimeout(timer);
      delete node.dataset.settingHighlight;
    };
  }, [selected]);

  function clear(focus = false) {
    setQuery("");
    if (focus) input.current?.focus();
  }

  useImperativeHandle(ref, () => ({
    back() {
      if (query) { clear(true); return true; }
      if (content.current?.contains(document.activeElement)) {
        sidebar.current?.querySelector<HTMLElement>("[aria-current=page]")?.focus();
        return true;
      }
      return false;
    },
  }));

  function open(id: SettingsCategory) {
    setCategory(id);
    setQuery("");
    select(undefined);
    setError("");
    setFeedback("");
    if (scroll.current) scroll.current.scrollTop = 0;
  }

  async function restore(scope: SettingsCategory | "all") {
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      await reset(scope);
      setFeedback(scope === "all" ? "Настройки восстановлены." : "Настройки раздела восстановлены.");
    } catch (problem) {
      setError(String(problem));
    } finally {
      setBusy(false);
    }
  }

  const available = categories.filter(([id]) => panels[id] != null);
  const results = words.length ? index.filter(entry => words.every(word => entry.haystack.includes(word))).slice(0, 40) : [];
  const canReset = !["data", "integrations"].includes(activeCategory);
  return <section ref={scroll} className="page settings-page" onChangeCapture={event => {
    const target = event.target;
    if (desktop && target instanceof HTMLInputElement && target.type === "checkbox") {
      void audio.cue(target.checked ? "toggleOn" : "toggleOff").catch(() => {});
    }
  }}>
    <h1>Настройки</h1>
    <div className="settings-layout">
      <aside className="settings-sidebar settings-panel" aria-label="Навигация по настройкам">
        <div className="settings-search">
          <Search aria-hidden="true" />
          <input ref={input} id="settings-search" type="search" placeholder="Поиск настроек" aria-label="Поиск настроек"
            value={query} onChange={e => setQuery(e.target.value)} onKeyDown={event => {
              if (event.key === "Escape" && query) { event.stopPropagation(); clear(); }
            }} data-pad-id="settings-search" />
          {query && <button type="button" className="icon" onClick={() => clear(true)} aria-label="Очистить поиск настроек"><X /></button>}
        </div>
        <nav ref={sidebar} aria-label="Категории настроек">
          {available.map(([id, title, Icon]) => <button type="button" key={id}
            aria-current={id === activeCategory ? "page" : undefined}
            data-pad-id={"settings-" + id} data-pad-initial={id === activeCategory ? "" : undefined}
            onClick={() => open(id)}><Icon />{title}</button>)}
        </nav>
      </aside>
      <div className="settings-content">
        {words.length > 0 && <section className="settings-results settings-panel" aria-label="Результаты поиска настроек">
          <h2>Результаты поиска</h2>
          {results.length ? results.map(({ id, node, label }, i) => <button type="button" key={id + "-" + i} onClick={() => {
            open(id);
            select({ node });
          }}><strong>{label}</strong><small>{categories.find(([key]) => key === id)?.[1]}</small></button>) :
            <p className="settings-hint" role="status">Подходящие параметры не найдены.</p>}
        </section>}
        <div ref={content} hidden={Boolean(words.length)} inert={busy}>
          {available.map(([id]) => <section key={id} data-settings-category={id} hidden={id !== activeCategory}>
            <SettingsSectionActive.Provider value={id === activeCategory && !words.length}>
              {panels[id]}
            </SettingsSectionActive.Provider>
          </section>)}
        </div>
        {!words.length && <footer className="settings-footer">
          {canReset && <button type="button" className="secondary" disabled={busy} onClick={() => void restore(activeCategory)}>
            <RotateCcw /> Сбросить раздел
          </button>}
          <button type="button" className="secondary" disabled={busy} onClick={() => setConfirm(true)}>
            Сбросить все настройки
          </button>
          {feedback && <p role="status">{feedback}</p>}
          {error && <p className="editor-error" role="alert">{error}</p>}
        </footer>}
      </div>
    </div>
    {confirm && <EditorDialog name="Сбросить все настройки?" close={() => { setConfirm(false); }}>
      <p>Параметры Lumora вернутся к значениям по умолчанию. Библиотека, музыка, история сессий, достижения и ключи подключений сохранятся.</p>
      <div className="dialog-controls">
        <button type="button" className="secondary" data-pad-initial onClick={() => setConfirm(false)}>Отмена</button>
        <button type="button" className="primary" onClick={() => { setConfirm(false); void restore("all"); }}>Сбросить настройки</button>
      </div>
    </EditorDialog>}
  </section>;
}

const homeSort = [["recent", "По недавно запущенным"], ["added", "По порядку добавления"], ["alphabetical", "По алфавиту"]] as const;
const coverMotion = [["off", "Выключено"], ["selected", "Только выбранная игра"], ["visible", "Все видимые игры"]] as const;
const startupModes = [["full", "Полная"], ["fast", "Быстрая"], ["off", "Выкл."]] as const;
type Quality = Pick<Settings, "glass" | "transitions" | "liveBackgrounds" | "coverMotion" | "parallax">;
const profiles: { label: string; settings: Quality; glassQuality?: Settings["glassMaterials"]["quality"] }[] = [
  { label: "Минимальный", settings: { glass: false, transitions: false, liveBackgrounds: false, coverMotion: "off", parallax: 0 } },
  { label: "Сбалансированный", settings: { glass: true, transitions: true, liveBackgrounds: true, coverMotion: "selected", parallax: 25 }, glassQuality: "balanced" },
  { label: "Максимальный", settings: { glass: true, transitions: true, liveBackgrounds: true, coverMotion: "visible", parallax: 50 }, glassQuality: "advanced" },
];
type BasicSection = "general" | "interface" | "appearance" | "animation" | "controls";
const headlines = {
  general: ["Общие", SlidersHorizontal], interface: ["Интерфейс", Monitor],
  appearance: ["Оформление", Palette], animation: ["Анимации", Sparkles],
  controls: ["Управление", Gamepad2],
} as const;
export const searchShortcutLabels = { ctrlf: "Ctrl+F", ctrlk: "Ctrl+K", f3: "F3" } as const;

export function BasicSettings({ section, settings, change, replay, children, startup, startWithWindows, startupBusy }: {
  section: BasicSection; settings: Settings; change: (settings: Settings) => void;
  replay?: () => void; children?: ReactNode; startup?: boolean;
  startWithWindows?: (value: boolean) => void; startupBusy?: boolean;
}) {
  const [heading, Icon] = headlines[section];
  const field = <K extends keyof Settings>(key: K) => {
    const update = (value: Settings[K]) => change({ ...settings, [key]: value });
    return { value: settings[key], change: update, reset: resetIfChanged(settings[key], defaults[key], update) };
  };
  const current = profiles.find(profile =>
    (Object.keys(profile.settings) as (keyof Quality)[]).every(key => profile.settings[key] === settings[key]) &&
    (!profile.glassQuality || profile.glassQuality === settings.glassMaterials.quality));
  return <section className="settings-panel">
    <h2><Icon /> {heading}</h2>
    {section === "general" && <>
      {desktop && startWithWindows && <SettingSwitch label="Запускать Lumora при входе в Windows" value={startup === true}
        disabled={startup === undefined || startupBusy} change={startWithWindows}
        reset={startup && !startupBusy ? () => startWithWindows(false) : undefined} />}
      <SettingSelect label="Сортировка игр на главной" options={homeSort} {...field("homeSort")} />
    </>}
    {section === "interface" && <>
      <SettingChoice label={current ? "Профиль качества" : "Профиль качества · свой"} value={current?.label}
        options={profiles.map(profile => [profile.label, profile.label])} change={label => {
          const profile = profiles.find(profile => profile.label === label)!;
          change({ ...settings, ...profile.settings, glassMaterials: {
            ...settings.glassMaterials, quality: profile.glassQuality ?? settings.glassMaterials.quality,
          } });
        }} />
      <SettingRange label="Масштаб интерфейса" min={85} max={115} step={5} {...field("uiScale")} />
      <SettingSwitch label="Виджеты на главной" {...field("showWidgets")} />
    </>}
    {section === "appearance" && <>
      <SettingSwitch label="Акцент в цвет игры" {...field("adaptiveColors")} />
      <SettingSwitch label="Живые фоны игр" {...field("liveBackgrounds")} />
      <SettingRange label="Интенсивность параллакса" {...field("parallax")} />
    </>}
    {section === "animation" && <>
      <SettingSwitch label="Плавная смена оформления" {...field("transitions")} />
      <SettingSwitch label="Уменьшенное движение" {...field("reducedMotion")} />
      <SettingSelect label="Анимация обложек" options={coverMotion} {...field("coverMotion")} />
      <SettingSwitch label="Звук заставки Lumora" {...field("startupSound")} />
      <SettingChoice label="Анимация запуска" options={startupModes} {...field("startup")} />
      <button className="secondary" onClick={replay}><Sparkles /> Предпросмотр запуска</button>
    </>}
    {section === "controls" && <>
      <SettingSelect label="Горячая клавиша Gamepad Mode" options={[["f8", "F8"], ["f9", "F9"], ["f10", "F10"]]}
        {...field("gamepadShortcut")} />
      <SettingSelect label="Горячая клавиша поиска" options={[["ctrlf", "Ctrl+F"], ["ctrlk", "Ctrl+K"], ["f3", "F3"]]}
        {...field("searchShortcut")} />
    </>}
    {children}
  </section>;
}

export function useWindowsStartup(report: (problem: unknown) => void, enabled: boolean) {
  const [startup, setStartup] = useState<boolean>();
  const [startupBusy, setStartupBusy] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void windowsStartup().then(value => { if (live) setStartup(value === true); })
      .catch(() => {});
    return () => { live = false; };
  }, [enabled]);
  async function set(enabled: boolean) {
    setStartupBusy(true);
    try { setStartup(await windowsStartup(enabled)); }
    finally { setStartupBusy(false); }
  }
  return { startup, startupBusy, set, startWithWindows: (enabled: boolean) => { void set(enabled).catch(report); } };
}
