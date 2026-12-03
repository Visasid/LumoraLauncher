import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, BookOpen, Music2, Plus, Search, Trash2 } from "lucide-react";
import { audio, emptyPlaylist } from "../lib/audio";
import type { AudioConfig, AudioStatus, Playlist } from "../lib/audio";
import type { GameAppearance } from "../lib/appearance";
import { music, appendTracks, formats, sourceNames } from "../lib/soundtrack";
import type { AssignCallback, Category, Format, Placement, ProviderSettings, Source } from "../lib/soundtrack";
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
    {game && <Volume label="Громкость музыки игры" value={value.volume} change={volume => change({ ...value, volume })} />}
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
      <button type="button" className="secondary" onClick={() => browse("all")}><Search /> Найти саундтрек</button>
      <button type="button" className="secondary" onClick={() => browse("local")}><BookOpen /> Музыкальная библиотека</button>
    </div>
    {error && <p className="editor-error" role="alert">{error}</p>}
  </fieldset>;
}

function Volume({ label, value, change }: { label: string; value: number; change: (value: number) => void }) {
  return <label className="setting">
    <span>{label}</span>
    <span className="inline">
      <input type="range" min={0} max={100} value={value} onChange={e => change(e.target.valueAsNumber)} />
      <span className="setting-value" aria-hidden="true">{value}%</span>
    </span>
  </label>;
}

const switches = [
  ["musicEnabled", "Фоновая музыка"],
  ["builtinMusic", "Встроенная тема при пустом плейлисте"],
  ["normalizeVolume", "Выравнивать громкость треков"],
  ["uiEnabled", "Звуки интерфейса"],
  ["pauseMinimized", "Пауза музыки при сворачивании"],
  ["rememberPosition", "Продолжать с прежней позиции"],
] as const;

function ProviderControls() {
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
  async function save(check?: Source) {
    if (!prefs) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await music.settings(prefs);
      if (check) {
        ticket.current = crypto.randomUUID();
        await music.health(check, ticket.current);
      }
      setStatus(check ? sourceNames[check] + " · подключение работает." : "Настройки провайдеров сохранены.");
    } catch (problem) { setError(String(problem)); }
    finally { ticket.current = undefined; setBusy(false); }
  }
  return <details className="game-appearance-settings">
    <summary><Music2 /> Музыкальные провайдеры</summary>
    {prefs && <>
      {(["archive", "ostdb"] as const).map(source => <label className="setting" key={source}>
        <span>{sourceNames[source]}</span><input type="checkbox" className="switch" checked={prefs[source]}
          onChange={event => setPrefs({ ...prefs, [source]: event.target.checked })} disabled={busy} />
      </label>)}
      <Volume label="Громкость предпрослушивания по умолчанию" value={prefs.previewVolume}
        change={previewVolume => setPrefs({ ...prefs, previewVolume })} />
      <label className="setting"><span>Предпочтительный формат</span>
        <select value={prefs.preferredFormat} onChange={event => setPrefs({ ...prefs, preferredFormat: event.target.value as Format })}>
          {formats.map(format => <option value={format} key={format}>{format.toUpperCase()}</option>)}</select>
      </label>
      <label className="setting"><span>Параллельные загрузки</span>
        <select value={prefs.parallelDownloads} onChange={event => setPrefs({ ...prefs, parallelDownloads: Number(event.target.value) })}>
          {[1, 2, 3].map(value => <option value={value} key={value}>{value}</option>)}</select>
      </label>
      <label className="setting"><span>Кеш одного предпрослушивания</span>
        <select value={prefs.cacheMib} onChange={event => setPrefs({ ...prefs, cacheMib: Number(event.target.value) })}>
          {[8, 16, 32, 48, 64, 100].map(value => <option value={value} key={value}>{value} МиБ</option>)}</select>
      </label>
      <label className="setting"><span>Очищать оставшиеся временные файлы</span>
        <input type="checkbox" className="switch" checked={prefs.autoCleanup}
          onChange={event => setPrefs({ ...prefs, autoCleanup: event.target.checked })} />
      </label>
      <div className="soundtrack-actions">
        <button type="button" className="secondary" disabled={busy} onClick={() => void save()}>Сохранить провайдеры</button>
        {(["archive", "ostdb"] as const).map(source => <button type="button" className="secondary" key={source}
          disabled={busy || !prefs[source]} onClick={() => void save(source)}>Проверить {sourceNames[source]}</button>)}
      </div>
    </>}
    {status && <p className="art-status" role="status">{status}</p>}
    {error && <p className="editor-error" role="alert">{error}</p>}
  </details>;
}

export function MusicSettings({ value, update, assigned }: {
  value: AudioConfig; update: (config: AudioConfig) => void; assigned: AssignCallback;
}) {
  const [draft, setDraft] = useState(value);
  const [audioState, setAudioState] = useState<AudioStatus>();
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [browser, setBrowser] = useState<Category>();

  useEffect(() => {
    let active = true;
    const refresh = () => void audio.status().then(status => active && setAudioState(status)).catch(() => {});
    refresh();
    const interval = window.setInterval(refresh, 1200);
    return () => { active = false; window.clearInterval(interval); };
  }, []);

  async function save() {
    setBusy(true);
    setError("");
    setStatus("");
    try {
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
    await audio.save(next);
    setDraft(next);
    update(next);
  }

  return <section className="settings-panel" aria-labelledby="music-title">
    <h2 id="music-title"><Music2 /> Музыка и звуки</h2>
    {audioState?.track && <p className="settings-hint">{audioState.playing ? "Сейчас играет" : "На паузе"} · {audioState.track}</p>}
    <form onSubmit={event => { event.preventDefault(); void save(); }}>
      {switches.map(([field, label]) => <label className="setting" key={field}>
        <span>{label}</span>
        <input className="switch" type="checkbox" checked={draft.settings[field]}
          onChange={e => setDraft({ ...draft, settings: { ...draft.settings, [field]: e.target.checked } })} />
      </label>)}
      <Volume label="Громкость музыки" value={draft.settings.musicVolume}
        change={musicVolume => setDraft({ ...draft, settings: { ...draft.settings, musicVolume } })} />
      <Volume label="Громкость интерфейса" value={draft.settings.uiVolume}
        change={uiVolume => setDraft({ ...draft, settings: { ...draft.settings, uiVolume } })} />
      <Volume label="Громкость звука запуска" value={draft.settings.startupVolume}
        change={startupVolume => setDraft({ ...draft, settings: { ...draft.settings, startupVolume } })} />
      <label className="setting">
        <span>Переход между композициями</span>
        <span className="inline">
          <input type="range" min={0} max={3500} step={100} value={draft.settings.fadeMs}
            onChange={e => setDraft({ ...draft, settings: { ...draft.settings, fadeMs: e.target.valueAsNumber } })} />
          <span className="setting-value" aria-hidden="true">{(draft.settings.fadeMs / 1000).toLocaleString("ru-RU")} с</span>
        </span>
      </label>
      <h3>Общий плейлист</h3>
      <PlaylistFields value={draft.playlist} change={playlist => setDraft({ ...draft, playlist })} disabled={busy}
        builtin={draft.settings.builtinMusic} browse={setBrowser} />
      <div className="settings-actions">
        <button type="submit" className="secondary" disabled={busy}>Сохранить настройки звука</button>
      </div>
    </form>
    <ProviderControls />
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
