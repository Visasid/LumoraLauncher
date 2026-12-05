import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, BookOpen, Music2, Plus, Search, Trash2 } from "lucide-react";
import { flushSettings, persist } from "../lib/platform";
import type { PreferenceDefaults } from "../lib/settings";
import { resetIfChanged, SettingRange, SettingSelect, SettingSwitch } from "./SettingControls";
import { useSettingsSectionActive } from "./SettingsView";
import { audio, emptyPlaylist } from "../lib/audio";
import type { AudioConfig, AudioSettings, AudioStatus, Playlist } from "../lib/audio";
import type { GameAppearance } from "../lib/appearance";
import { music, appendTracks, formats } from "../lib/soundtrack";
import type { AssignCallback, Category, Placement, ProviderSettings } from "../lib/soundtrack";
import { SoundtrackBrowser } from "./SoundtrackBrowser";

function PlaylistFields({ value, change, disabled, browse, game = false, builtin = false }: {
  value: Playlist; change: (value: Playlist) => void; disabled: boolean; browse: (category: Category) => void;
  game?: boolean; builtin?: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function pick() {
    setPending(true);
    setError("");
    try {
      const result = await audio.pick(32 - value.tracks.length);
      if (result.tracks.length) {
        const extra = result.tracks.filter(track => !value.tracks.some(current => current.file === track.file));
        if (extra.length) change(appendTracks(value, extra));
      }
      setError(result.failures.join(" "));
    } catch (error) { setError(String(error)); }
    finally { setPending(false); }
  }

  function move(index: number, direction: number) {
    const tracks = [...value.tracks];
    [tracks[index], tracks[index + direction]] = [tracks[index + direction], tracks[index]];
    change({ ...value, tracks });
  }

  return <fieldset className="playlist-fields" disabled={pending || disabled}>
    <label className="setting">
      <span>Порядок воспроизведения</span>
      <select value={value.order} onChange={e => change({ ...value, order: e.target.value as Playlist["order"] })}>
        <option value="sequence">По порядку</option>
        <option value="shuffle">Случайный</option>
        <option value="repeatTrack">Повторять композицию</option>
      </select>
    </label>
    <label className="setting">
      <span>Зацикливать плейлист</span>
      <input className="switch" type="checkbox" checked={value.repeat} disabled={value.order === "repeatTrack"}
        onChange={e => change({ ...value, repeat: e.target.checked })} />
    </label>
    {game && <SettingRange label="Громкость музыки игры" value={value.volume} change={volume => change({ ...value, volume })} />}
    {value.tracks.length ? <ol className="music-tracks">
      {value.tracks.map((track, index) => <li key={track.file}>
        <span className="music-track-title">{track.title}
          <small>{track.provider === "archive" ? "Internet Archive" : "Локальный файл"}</small></span>
        <label className="music-track-start">
          <span>Начало, с</span>
          <input aria-label={"Начало, с — " + track.title} type="number" required min={0} max={21600}
            value={Number.isNaN(track.start) ? "" : track.start}
            onChange={e => change({ ...value, tracks: value.tracks.map((item, i) => i === index ? { ...item, start: e.target.valueAsNumber } : item) })} />
        </label>
        <label className="music-track-start">
          <span>Громкость, %</span>
          <input aria-label={"Громкость — " + track.title} type="number" required min={0} max={100}
            value={Number.isNaN(track.volume) ? "" : track.volume ?? 100}
            onChange={e => change({ ...value, tracks: value.tracks.map((item, i) => i === index ? { ...item, volume: e.target.valueAsNumber } : item) })} />
        </label>
        <div className="inline">
          <button type="button" className="icon" aria-label={"Выше — " + track.title} disabled={index === 0}
            onClick={() => move(index, -1)}><ArrowUp /></button>
          <button type="button" className="icon" aria-label={"Ниже — " + track.title} disabled={index === value.tracks.length - 1}
            onClick={() => move(index, 1)}><ArrowDown /></button>
          <button type="button" className="icon" aria-label={"Убрать — " + track.title}
            onClick={() => change({ ...value, tracks: value.tracks.filter((_, i) => i !== index) })}><Trash2 /></button>
        </div>
      </li>)}
    </ol> : <p className="settings-hint">{game ? "Используется общая музыка Lumora." :
      builtin ? "При пустом плейлисте играет «Ночное свечение»." : "Плейлист пуст."}</p>}
    <div className="soundtrack-actions">
      <button type="button" className="secondary" disabled={value.tracks.length >= 32} onClick={() => void pick()}>
        <Plus /> Добавить из файла
      </button>
      <button type="button" className="secondary" onClick={() => browse("archive")}><Search /> Найти саундтрек</button>
      <button type="button" className="secondary" onClick={() => browse("local")}><BookOpen /> Музыкальная библиотека</button>
    </div>
    {error && <p className="editor-error" role="alert">{error}</p>}
  </fieldset>;
}


const switches = [
  ["musicEnabled", "Фоновая музыка"],
  ["builtinMusic", "Встроенная тема при пустом плейлисте"],
  ["normalizeVolume", "Выравнивать громкость треков"],
  ["uiEnabled", "Звуки интерфейса"],
  ["pauseMinimized", "Пауза музыки при сворачивании или перекрытии развёрнутым окном"],
  ["rememberPosition", "Продолжать с прежней позиции"],
] as const;

function ProviderControls({ standard }: { standard?: ProviderSettings }) {
  const [prefs, setPrefs] = useState<ProviderSettings>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const ticket = useRef<string>(undefined);
  useEffect(() => {
    let live = true;
    void music.settings().then(value => { if (live) setPrefs(value); }).catch(problem => {
      if (live) setError(String(problem));
    });
    return () => {
      live = false;
      if (ticket.current) void music.cancel(ticket.current).catch(() => {});
    };
  }, []);
  async function save(check = false) {
    if (!prefs) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await music.settings(prefs);
      if (check) {
        ticket.current = crypto.randomUUID();
        await music.health(ticket.current);
      }
      setStatus(check ? "Internet Archive · подключение работает." : "Настройки сохранены.");
    } catch (problem) { setError(String(problem)); }
    finally { ticket.current = undefined; setBusy(false); }
  }
  function field<K extends keyof ProviderSettings>(current: ProviderSettings, key: K) {
    const change = (value: ProviderSettings[K]) => setPrefs({ ...current, [key]: value });
    return { value: current[key], change, disabled: busy, reset: !busy && standard ? resetIfChanged(current[key], standard[key], change) : undefined };
  }
  return <details className="game-appearance-settings">
    <summary><Music2 /> Internet Archive</summary>
    {prefs && <>
      <SettingSwitch label="Искать саундтреки в Internet Archive" {...field(prefs, "archive")} />
      <SettingRange label="Громкость предпрослушивания по умолчанию" {...field(prefs, "previewVolume")} />
      <SettingSelect label="Предпочтительный формат" {...field(prefs, "preferredFormat")}
        options={formats.map(format => [format, format.toUpperCase()])} />
      <SettingSelect label="Параллельные загрузки" {...field(prefs, "parallelDownloads")}
        options={[1, 2, 3].map(value => [value, String(value)])} />
      <SettingSelect label="Кеш одного предпрослушивания" {...field(prefs, "cacheMib")}
        options={[8, 16, 32, 48, 64, 100].map(value => [value, value + " МиБ"])} />
      <SettingSwitch label="Очищать оставшиеся временные файлы" {...field(prefs, "autoCleanup")} />
      <div className="soundtrack-actions">
        <button type="button" className="secondary" disabled={busy} onClick={() => void save()}>Сохранить</button>
        <button type="button" className="secondary" disabled={busy || !prefs.archive}
          onClick={() => void save(true)}>Проверить Internet Archive</button>
      </div>
    </>}
    {status && <p className="art-status" role="status">{status}</p>}
    {error && <p className="editor-error" role="alert">{error}</p>}
  </details>;
}

export function MusicSettings({ value, update, assigned, standard }: {
  value: AudioConfig; standard?: PreferenceDefaults; update: (config: AudioConfig) => void; assigned: AssignCallback;
}) {
  const [draft, setDraft] = useState(value);
  const [audioState, setAudioState] = useState<AudioStatus>();
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [browser, setBrowser] = useState<Category>();

  const activeSection = useSettingsSectionActive();
  useEffect(() => {
    if (!activeSection) return;
    let active = true;
    const refresh = () => void audio.status().then(status => active && setAudioState(status)).catch(() => {});
    refresh();
    const interval = window.setInterval(refresh, 1200);
    return () => { active = false; window.clearInterval(interval); };
  }, [activeSection]);

  function field<K extends keyof AudioSettings>(key: K) {
    const change = (next: AudioSettings[K]) => {
      const settings = { ...draft.settings, [key]: next };
      setDraft(current => ({ ...current, settings }));
      update({ ...value, settings });
      setError("");
      void persist({ kind: "audioSettings", value: settings }).catch(problem => setError(String(problem)));
    };
    return { value: draft.settings[key], change, disabled: busy,
      reset: !busy && standard ? resetIfChanged(draft.settings[key], standard.audio[key], change) : undefined };
  }
  async function save() {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await flushSettings();
      await audio.save(draft);
      update(draft);
      setStatus("Настройки звука сохранены.");
    } catch (error) { setError(String(error)); }
    finally { setBusy(false); }
  }

  async function add(destination: string | null, tracks: Placement[]) {
    if (destination !== null) {
      assigned(destination, await music.assign(destination, tracks));
      return;
    }
    const next = { ...draft, playlist: appendTracks(draft.playlist, tracks) };
    await flushSettings();
    await audio.save(next);
    setDraft(next);
    update(next);
  }

  return <section className="settings-panel" aria-labelledby="music-title">
    <h2 id="music-title"><Music2 /> Музыка и звуки</h2>
    {audioState?.track && <p className="settings-hint">{audioState.playing ? "Сейчас играет" : "На паузе"} · {audioState.track}</p>}
    <form onSubmit={event => { event.preventDefault(); void save(); }}>
      {switches.map(([key, label]) => <SettingSwitch key={key} label={label} {...field(key)} />)}
      <SettingRange label="Громкость музыки" {...field("musicVolume")} />
      <SettingRange label="Громкость интерфейса" {...field("uiVolume")} />
      <SettingRange label="Громкость звука запуска" {...field("startupVolume")} />
      <SettingRange label="Переход между композициями" max={3500} step={100} unit=" мс" {...field("fadeMs")} />
      <div className="settings-actions">
        <button type="button" className="secondary" onClick={() => void audio.cue("select", draft.settings.uiVolume).catch(setError)}>
          Прослушать звук интерфейса
        </button>
      </div>
      <h3>Общий плейлист</h3>
      <PlaylistFields value={draft.playlist} change={playlist => setDraft({ ...draft, playlist })} disabled={busy}
        builtin={draft.settings.builtinMusic} browse={setBrowser} />
      <div className="settings-actions">
        <button type="submit" className="secondary" disabled={busy}>Сохранить настройки звука</button>
      </div>
    </form>
    <ProviderControls standard={standard?.archive} />
    {(error || audioState?.error) && <p className="editor-error" role="alert">{error || audioState?.error}</p>}
    {status && <p className="art-status" role="status">{status}</p>}
    {browser && <SoundtrackBrowser initialCategory={browser} close={() => setBrowser(undefined)}
      protectedFiles={draft.playlist.tracks.map(track => track.file)} add={add} />}
  </section>;
}

export function GameMusic({ id, title, accent, value, update, assigned }: {
  id: string; title: string; accent?: string; value?: Playlist | null; update: (value: GameAppearance) => void; assigned: AssignCallback;
}) {
  const [draft, setDraft] = useState(value ?? emptyPlaylist);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [browser, setBrowser] = useState<Category>();

  async function save() {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      update(await audio.saveGame(id, draft));
      setStatus("Музыка игры сохранена.");
    } catch (error) { setError(String(error)); }
    finally { setBusy(false); }
  }

  async function add(destination: string | null, tracks: Placement[]) {
    if (destination !== id) {
      assigned(destination, await music.assign(destination, tracks));
      return;
    }
    const next = appendTracks(draft, tracks);
    update(await audio.saveGame(id, next));
    setDraft(next);
  }

  return <details className="game-appearance-settings">
    <summary><Music2 /> Музыка игры</summary>
    <form onSubmit={event => { event.preventDefault(); void save(); }}>
      <PlaylistFields value={draft} change={setDraft} disabled={busy} game browse={setBrowser} />
      <div className="settings-actions">
        <button type="submit" className="secondary" disabled={busy}>Сохранить музыку игры</button>
      </div>
    </form>
    {error && <p className="editor-error" role="alert">{error}</p>}
    {status && <p className="art-status" role="status">{status}</p>}
    {browser && <SoundtrackBrowser initialCategory={browser} gameId={id} gameTitle={title} accent={accent} close={() => setBrowser(undefined)}
      protectedFiles={draft.tracks.map(track => track.file)} add={add} />}
  </details>;
}
