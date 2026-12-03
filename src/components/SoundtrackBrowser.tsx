import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { ArrowLeft, ExternalLink, FileMusic, FolderOpen, Music2, Pause, Play, Repeat2, Search, SkipBack, SkipForward, Square, Trash2 } from "lucide-react";
import { EditorDialog } from "./LibraryEditor";
import { audio } from "../lib/audio";
import type { PreviewStatus, Track } from "../lib/audio";
import { music, sizeLabel, soundtrackSearch, soundtrackSite, timeLabel } from "../lib/soundtrack";
import type { Album, AlbumPage, MusicFile, MusicLibrary, Placement, Provider, ProviderSettings, Song } from "../lib/soundtrack";

interface Choice { key: string; title: string; album?: string; song?: Song; track?: Track; bytes?: number; start?: number; }
interface Props {
  provider: Provider;
  gameId?: string;
  gameTitle?: string;
  accent?: string;
  protectedFiles: string[];
  close: () => void;
  add: (game: string | null, tracks: Placement[]) => Promise<void>;
}

function Cover({ src }: { src?: string | null }) {
  const [failed, setFailed] = useState("");
  return <span className="soundtrack-cover" aria-hidden="true">
    {src && src !== failed ? <img src={src} alt="" loading="lazy" onError={() => setFailed(src)} /> : <Music2 />}
  </span>;
}

function fromLibrary(row: MusicFile): Choice {
  return {
    key: row.file, title: row.title, album: row.album ?? undefined, bytes: row.bytes,
    track: { file: row.file, title: row.title, start: 0, provider: row.provider, volume: 100 },
  };
}

export function SoundtrackBrowser({ provider: initialProvider, gameId, gameTitle, accent, protectedFiles, close, add }: Props) {
  const [provider, setProvider] = useState(initialProvider);
  const [query, setQuery] = useState(gameTitle ?? "");
  const [search, setSearch] = useState({ value: gameTitle ?? "", revision: 0 });
  const [library, setLibrary] = useState<MusicLibrary>();
  const [prefs, setPrefs] = useState<ProviderSettings>();
  const [albums, setAlbums] = useState<Album[]>([]);
  const [page, setPage] = useState<AlbumPage>();
  const [trackQuery, setTrackQuery] = useState("");
  const [albumLink, setAlbumLink] = useState("");
  const [savedAlbumOpen, setSavedAlbumOpen] = useState(false);
  const [localQuery, setLocalQuery] = useState("");
  const [localSort, setLocalSort] = useState("latest");
  const [limit, setLimit] = useState(80);
  const [destination, setDestination] = useState(gameId ?? "");
  const [selected, setSelected] = useState<Record<string, Choice>>({});
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [errorAction, setErrorAction] = useState<() => void>();
  const [notice, setNotice] = useState("");
  const [pendingRemoval, setPendingRemoval] = useState<string[]>();
  const [preview, setPreview] = useState<PreviewStatus>();
  const [previewed, setPreviewed] = useState<Choice>();
  const [volume, setVolume] = useState(55);
  const [repeat, setRepeat] = useState(false);
  const [seek, setSeek] = useState<number>();
  const ticket = useRef<string>(undefined);
  const [owner] = useState(() => crypto.randomUUID());

  const reload = useCallback(async () => {
    const data = await music.library();
    setLibrary(data);
    return data;
  }, []);

  const cancel = useCallback(() => {
    if (ticket.current) void music.cancel(ticket.current).catch(() => {});
    ticket.current = undefined;
    setLoading(false);
  }, []);

  useEffect(() => {
    let active = true;
    void music.settings().then(value => {
      if (active) { setPrefs(value); setVolume(value.previewVolume); }
    }).catch(problem => { if (active) setError(String(problem)); });
    void reload().catch(problem => { if (active) setError(String(problem)); });
    return () => {
      active = false;
      if (ticket.current) void music.cancel(ticket.current).catch(() => {});
      ticket.current = undefined;
      void music.preview(owner, { type: "stop" }).catch(() => {});
    };
  }, [owner, reload]);

  const request = useCallback(async <T,>(work: (id: string) => Promise<T>, receive: (value: T) => void, retry?: () => void) => {
    cancel();
    const id = crypto.randomUUID();
    ticket.current = id;
    setLoading(true);
    setError("");
    setErrorAction(undefined);
    try {
      const result = await work(id);
      if (ticket.current === id) receive(result);
    } catch (problem) {
      if (ticket.current === id) {
        setError(String(problem));
        setErrorAction(() => retry);
      }
    } finally {
      if (ticket.current === id) {
        ticket.current = undefined;
        setLoading(false);
      }
    }
  }, [cancel]);

  useEffect(() => {
    if (provider !== "khinsider" || !prefs?.khinsider || search.value.trim().length < 2) return;
    setPage(undefined);
    setAlbums([]);
    void request(ticket => music.find(search.value.trim(), ticket), setAlbums,
      () => setSearch(current => ({ ...current, revision: current.revision + 1 })));
  }, [prefs?.khinsider, provider, request, search]);

  useEffect(() => {
    if (!previewed) return;
    let active = true;
    let received = false;
    const poll = () => void audio.status().then(value => {
      if (!active) return;
      if (value.preview?.owner === owner && value.preview.file === previewed.track?.file) {
        received = true;
        setPreview(value.preview);
      } else if (received) {
        setPreviewed(undefined);
        setPreview(undefined);
        setSeek(undefined);
      }
    }).catch(() => {});
    poll();
    const interval = window.setInterval(poll, 210);
    return () => { active = false; window.clearInterval(interval); };
  }, [owner, previewed]);

  const openSite = (url: string) => void music.open(url).catch(problem => setError(String(problem)));
  function openAlbum(album: Album) {
    setTrackQuery("");
    setLimit(80);
    void request(ticket => music.album(album.id, ticket), setPage, () => openAlbum(album));
  }

  function changeProvider(next: Provider) {
    cancel();
    setError("");
    setErrorAction(undefined);
    setPage(undefined);
    setSavedAlbumOpen(false);
    setLimit(80);
    setProvider(next);
  }

  async function openSavedAlbum() {
    cancel();
    setWorking(true);
    setError("");
    setErrorAction(undefined);
    try {
      const result = await music.savedAlbum(albumLink);
      if (result) {
        setPage(result);
        setTrackQuery("");
        setLimit(80);
        setSavedAlbumOpen(false);
      }
    } catch (problem) { setError(String(problem)); }
    finally { setWorking(false); }
  }

  const originals = new Map<string, MusicFile>();
  for (const file of library?.files ?? []) {
    if (file.sourceUrl && (!originals.has(file.sourceUrl) || selected[file.file])) originals.set(file.sourceUrl, file);
  }
  function fromSong(song: Song, album: Album): Choice {
    const file = originals.get(song.url);
    return { key: file?.file ?? song.url, title: song.title, song, album: album.title, bytes: file?.bytes, track: file ? fromLibrary(file).track : undefined };
  }

  function toggle(choice: Choice) {
    setSelected(value => {
      const next = { ...value };
      if (next[choice.key]) delete next[choice.key];
      else next[choice.key] = choice;
      return next;
    });
  }

  async function importSong(choice: Choice) {
    if (!choice.song || working) return;
    setWorking(true);
    setError("");
    setErrorAction(undefined);
    try {
      const result = await music.import({ url: choice.song.url, title: choice.title, album: choice.album ?? "" });
      const track = result.tracks[0];
      if (track) {
        const data = await reload();
        const bytes = data.files.find(file => file.file === track.file)?.bytes;
        setSelected(value => {
          const next = { ...value };
          delete next[choice.song!.url];
          next[track.file] = { ...choice, key: track.file, track, bytes };
          return next;
        });
      }
      if (result.failures.length) setError(result.failures.join(" "));
    } catch (problem) { setError(String(problem)); }
    finally { setWorking(false); }
  }

  function listen(choice: Choice) {
    if (!choice.track) return;
    setPreviewed(choice);
    setPreview(undefined);
    setSeek(undefined);
    void music.preview(owner, { type: "play", file: choice.track.file, startMs: (selected[choice.key]?.start ?? 0) * 1000, volume, repeat })
      .catch(problem => { setPreviewed(undefined); setError(String(problem)); });
  }

  function stop() {
    setPreviewed(undefined);
    setPreview(undefined);
    setSeek(undefined);
    return music.preview(owner, { type: "stop" });
  }

  async function remove() {
    if (!pendingRemoval || working) return;
    setWorking(true);
    setError("");
    try {
      if (previewed?.track && pendingRemoval.includes(previewed.track.file)) await stop();
      const removed = await music.remove(pendingRemoval);
      const files = new Set((await reload()).files.map(file => file.file));
      setSelected(value => Object.fromEntries(Object.entries(value).filter(([, choice]) => !choice.track || files.has(choice.track.file))));
      setNotice("Удалено копий Lumora · " + removed);
      setPendingRemoval(undefined);
    } catch (problem) { setError(String(problem)); }
    finally { setWorking(false); }
  }

  const searchText = localQuery.trim().toLocaleLowerCase("ru");
  const local = (library?.files ?? []).filter(file =>
    [file.title, file.album, file.artist, file.format].some(value => value?.toLocaleLowerCase("ru").includes(searchText)));
  if (localSort === "title") local.sort((a, b) => a.title.localeCompare(b.title, "ru"));
  if (localSort === "size") local.sort((a, b) => b.bytes - a.bytes);
  const songs = page?.tracks.filter(song => song.title.toLocaleLowerCase("ru").includes(trackQuery.trim().toLocaleLowerCase("ru"))) ?? [];
  const chosen = Object.values(selected);
  const ready = chosen.filter(choice => choice.track);
  const unused = (library?.files ?? []).filter(file => !file.global && !file.usedBy.length && !protectedFiles.includes(file.file));
  const auditionChoices = provider === "local"
    ? local.map(row => fromLibrary(row))
    : page ? songs.map(song => fromSong(song, page.album)).filter(song => song.track) : ready;
  const auditionIndex = auditionChoices.findIndex(choice => choice.track?.file === previewed?.track?.file);
  const activePreview = preview && previewed?.track?.file === preview.file ? preview : undefined;
  const activePosition = seek ?? activePreview?.positionMs ?? 0;
  const remaining = provider === "local" ? local.length : songs.length;

  async function assign() {
    if (!ready.length || ready.length !== chosen.length || working) return;
    setWorking(true);
    setError("");
    try {
      await add(destination || null, ready.flatMap(({ track, start }) =>
        track ? [{ file: track.file, title: track.title, provider: track.provider, start }] : []));
      await reload();
      setSelected({});
      setNotice("Композиции добавлены в плейлист.");
    } catch (problem) { setError(String(problem)); }
    finally { setWorking(false); }
  }

  function startHere() {
    if (!previewed?.track || !activePreview) return;
    const start = Math.min(21600, Math.floor(activePreview.positionMs / 1000));
    setSelected(value => ({ ...value, [previewed.key]: { ...previewed, start } }));
  }

  const send = (action: Parameters<typeof music.preview>[1]) =>
    void music.preview(owner, action).catch(problem => setError(String(problem)));

  function commitSeek(value: number) {
    setSeek(undefined);
    send({ type: "seek", positionMs: value });
  }

  return <EditorDialog name="Браузер саундтреков" className="soundtrack-browser" close={close}
    style={accent ? { "--soundtrack-accent": accent } as CSSProperties : undefined}>
    <div className="soundtrack-toolbar" data-material="clear">
      <label className="sr-only" htmlFor="music-provider">Музыкальный провайдер</label>
      <select id="music-provider" value={provider} onChange={event => changeProvider(event.target.value as Provider)}>
        <option value="local">Локальная библиотека</option>
        <option value="khinsider">KHInsider</option>
      </select>
      {provider === "khinsider" ? <>
        <form onSubmit={event => { event.preventDefault(); setSearch({ value: query, revision: search.revision + 1 }); }}>
          <input aria-label="Поиск саундтреков" value={query} maxLength={120} onChange={event => setQuery(event.target.value)} />
          <button className="secondary" type="submit" disabled={query.trim().length < 2 || !prefs?.khinsider}><Search /> Найти</button>
        </form>
        <button className="secondary" onClick={() => openSite(page?.album.url ?? (query.trim() ? soundtrackSearch(query.trim()) : soundtrackSite))}>
          <ExternalLink /> Открыть на KHInsider
        </button>
      </> : <>
        <input aria-label="Поиск по музыкальной библиотеке" placeholder="Название, альбом или формат" value={localQuery}
          onChange={event => { setLocalQuery(event.target.value); setLimit(80); }} />
        <select aria-label="Сортировка музыки" value={localSort} onChange={event => { setLocalSort(event.target.value); setLimit(80); }}>
          <option value="latest">По дате добавления</option><option value="title">По названию</option><option value="size">По размеру</option>
        </select>
      </>}
    </div>
    {loading && <div className="soundtrack-message" role="status"><span>Запрашиваем каталог KHInsider…</span>
      <button className="secondary" onClick={cancel}>Отменить запрос</button></div>}
    {error && <div className="soundtrack-message" role="alert"><span>{error}</span>
      {errorAction && <button className="secondary" onClick={errorAction}>Повторить</button>}</div>}
    {provider === "khinsider" && prefs?.khinsider && !page && <>
      <button className="secondary soundtrack-saved-toggle" aria-expanded={savedAlbumOpen}
        onClick={() => setSavedAlbumOpen(value => !value)}><FolderOpen /> Открыть сохранённую страницу альбома</button>
      {savedAlbumOpen && <form className="soundtrack-saved" onSubmit={event => { event.preventDefault(); void openSavedAlbum(); }}>
        <p className="settings-hint">Сохраните открытый альбом в браузере через Ctrl+S, вставьте его ссылку и выберите HTML-файл.</p>
        <input aria-label="Ссылка на альбом KHInsider" type="url" maxLength={1000} value={albumLink}
          placeholder="https://downloads.khinsider.com/game-soundtracks/album/…" onChange={event => setAlbumLink(event.target.value)} />
        <button className="secondary" disabled={!albumLink.trim() || working}>Выбрать HTML</button>
      </form>}
    </>}
    {notice && <p className="art-status" role="status">{notice}</p>}
    <div className="soundtrack-content">
      {provider === "local" ? <>
        <div className="soundtrack-library-summary">
          <span>{library ? sizeLabel(library.bytes) : "Читаем музыкальную библиотеку…"}</span>
          <button className="secondary" title={library?.folder} onClick={() => void music.folder().catch(problem => setError(String(problem)))}><FolderOpen /> Папка музыки</button>
          <button className="secondary" disabled={!unused.length || working} onClick={() => setPendingRemoval(unused.map(row => row.file))}>
            <Trash2 /> Очистить неиспользуемые
          </button>
        </div>
        {pendingRemoval && <div className="soundtrack-message" role="group" aria-label="Подтверждение удаления">
          <span>Удалить {pendingRemoval.length} неиспользуемых копий из Lumora?</span>
          <button className="secondary" onClick={() => setPendingRemoval(undefined)}>Отмена</button>
          <button className="secondary" disabled={working} onClick={() => void remove()}>Удалить</button>
        </div>}
        {library && !local.length && <p className="settings-hint">{library.files.length ? "Подходящих композиций нет." : "Сохранённых композиций пока нет. Добавьте аудиофайл в настройках музыки."}</p>}
        <ul className="soundtrack-tracks">
          {local.slice(0, limit).map((file) => {
            const choice = fromLibrary(file);
            const locations = [file.global ? "Общий плейлист" : "", ...file.usedBy.map(id => library?.games[id]).filter(Boolean)].filter(Boolean);
            return <li key={file.file}>
              <input type="checkbox" aria-label={"Выбрать " + file.title} checked={Boolean(selected[choice.key])} onChange={() => toggle(choice)} />
              <button className="icon" aria-label={"Прослушать " + file.title} onClick={() => listen(choice)}><Play /></button>
              <div className="soundtrack-track-title"><strong>{file.title}</strong>
                <small>{[file.album, file.artist, file.provider === "khinsider" ? "KHInsider" : "Локальный файл"].filter(Boolean).join(" · ")}</small>
                {locations.length > 0 && <small>{locations.join(", ")}</small>}</div>
              <small>{file.format.toUpperCase()} · {timeLabel(file.durationMs)} · {sizeLabel(file.bytes)}</small>
              {file.sourceUrl && <button className="icon" aria-label={"Открыть источник " + file.title} onClick={() => openSite(file.sourceUrl!)}><ExternalLink /></button>}
              <button className="icon" disabled={!unused.some(row => row.file === file.file)}
                aria-label={"Удалить " + file.title} onClick={() => setPendingRemoval([file.file])}><Trash2 /></button>
            </li>;
          })}
        </ul>
      </> : page ? <>
        <div className="soundtrack-album-header">
          <button className="icon" aria-label="К альбомам" onClick={() => setPage(undefined)}><ArrowLeft /></button>
          <Cover src={page.album.cover} />
          <div><h3>{page.album.title}</h3><small>
            {[page.album.year, page.album.kind, page.album.count != null ? page.album.count + " треков" : null,
              page.album.durationMs != null ? timeLabel(page.album.durationMs) : null, ...page.album.formats].filter(Boolean).join(" · ")}
          </small></div>
        </div>
        <input className="soundtrack-track-search" aria-label="Поиск в альбоме" placeholder="Найти в альбоме" value={trackQuery}
          onChange={event => { setTrackQuery(event.target.value); setLimit(80); }} />
        <p className="settings-hint">Прослушайте трек на KHInsider и выберите разрешённый файл для импорта.</p>
        <ul className="soundtrack-tracks">
          {songs.slice(0, limit).map(song => {
            const choice = fromSong(song, page.album);
            return <li key={song.id}>
              <input type="checkbox" aria-label={"Выбрать " + song.title} checked={Boolean(selected[choice.key])} onChange={() => toggle(choice)} />
              {choice.track ? <button className="icon" aria-label={"Прослушать " + song.title} onClick={() => listen(choice)}><Play /></button>
                : <button className="icon" aria-label={"Открыть " + song.title + " на KHInsider"} onClick={() => openSite(song.url)}><ExternalLink /></button>}
              <div className="soundtrack-track-title"><strong>{song.title}</strong>
                {choice.track && <small>В локальной библиотеке</small>}</div>
              <small>{[timeLabel(song.durationMs), ...song.formats, ...song.sizes].join(" · ")}</small>
              <button className="secondary" disabled={working} onClick={() => void importSong(choice)}><FileMusic /> Из файла</button>
            </li>;
          })}
        </ul>
        {!songs.length && <p className="settings-hint">В альбоме нет треков с таким названием.</p>}
      </> : <>
        {prefs && !prefs.khinsider && <p className="settings-hint">KHInsider отключён в настройках музыки.</p>}
        {!loading && !error && prefs?.khinsider && search.value.trim().length >= 2 && !albums.length &&
          <p className="settings-hint">Альбомы не найдены.</p>}
        <div className="soundtrack-albums">
          {albums.map(album => <button className="soundtrack-album" data-material="frosted" key={album.id} onClick={() => openAlbum(album)}>
            <Cover src={album.cover} />
            <span><strong>{album.title}</strong><small>{[album.year, album.kind, album.count != null ? album.count + " треков" : null,
              "KHInsider"].filter(Boolean).join(" · ")}</small></span>
          </button>)}
        </div>
      </>}
      {remaining > limit && <button className="secondary" onClick={() => setLimit(limit + 80)}>Показать ещё</button>}
    </div>
    {previewed && <section className="soundtrack-player" aria-label="Предпрослушивание" data-material="frosted">
      <div className="soundtrack-playing"><strong>{previewed.title}</strong>
        <small role="status">{activePreview?.error ?? (activePreview?.phase === "finished" ? "Прослушивание завершено"
          : activePreview?.phase === "paused" ? "Пауза" : activePreview?.phase === "playing" ? previewed.album : "Подготовка аудио…")}</small></div>
      <div className="soundtrack-controls">
        <button className="icon" disabled={auditionIndex <= 0} aria-label="Предыдущая композиция" onClick={() => listen(auditionChoices[auditionIndex - 1])}><SkipBack /></button>
        <button className="icon" data-material="liquid" data-glass-interactive aria-label={activePreview?.phase === "playing" ? "Пауза" : "Воспроизвести"}
          onClick={() => {
            if (activePreview?.phase === "playing" || activePreview?.phase === "paused") send({ type: activePreview.phase === "playing" ? "pause" : "resume" });
            else listen(previewed);
          }}>{activePreview?.phase === "playing" ? <Pause /> : <Play />}</button>
        <button className="icon" disabled={auditionIndex < 0 || auditionIndex >= auditionChoices.length - 1} aria-label="Следующая композиция"
          onClick={() => listen(auditionChoices[auditionIndex + 1])}><SkipForward /></button>
        <button className="icon" aria-label="Остановить" onClick={() => void stop().catch(problem => setError(String(problem)))}><Square /></button>
        <button className="icon" aria-label="Повторять композицию" aria-pressed={repeat}
          onClick={() => { setRepeat(!repeat); send({ type: "repeat", enabled: !repeat }); }}><Repeat2 /></button>
      </div>
      <span>{timeLabel(activePosition)}</span>
      <input aria-label="Позиция предпрослушивания" data-pad-step="5000" type="range" min="0" max={activePreview?.durationMs ?? 1} step="100"
        value={activePosition} disabled={!activePreview?.seekable || activePreview.phase === "finished"}
        onChange={event => {
          const value = event.currentTarget.valueAsNumber;
          setSeek(value);
        }}
        onPointerUp={event => commitSeek(event.currentTarget.valueAsNumber)}
        onKeyUp={event => { if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) commitSeek(event.currentTarget.valueAsNumber); }}
        onBlur={event => { if (seek !== undefined) commitSeek(event.currentTarget.valueAsNumber); }} />
      <span>{timeLabel(activePreview?.durationMs)}</span>
      <input aria-label="Громкость предпрослушивания" data-pad-step="5" type="range" min="0" max="100" value={volume}
        onChange={event => { const level = event.currentTarget.valueAsNumber; setVolume(level); send({ type: "volume", level }); }} />
      <button className="secondary" disabled={!activePreview?.seekable} onClick={startHere}>Начинать отсюда</button>
    </section>}
    <footer className="soundtrack-footer">
      {chosen.length > 0 && <details>
        <summary>Выбрано · {chosen.length}{chosen.every(choice => choice.bytes != null) ? " · " + sizeLabel(chosen.reduce((sum, choice) => sum + (choice.bytes ?? 0), 0)) : ""}</summary>
        <ul className="soundtrack-picked">{chosen.map(choice => <li key={choice.key}>
          <span>{choice.title}{choice.start != null ? " · с " + timeLabel(choice.start * 1000) : ""}</span>
          {!choice.track && choice.song && <>
            <button className="icon" aria-label={"Открыть " + choice.title} onClick={() => openSite(choice.song!.url)}><ExternalLink /></button>
            <button className="secondary" disabled={working} onClick={() => void importSong(choice)}>Из файла</button>
          </>}
          <button className="icon" aria-label={"Снять выбор " + choice.title} onClick={() => toggle(choice)}><Trash2 /></button>
        </li>)}</ul>
      </details>}
      <div className="soundtrack-destination">
        <select aria-label="Куда добавить композиции" value={destination} onChange={event => setDestination(event.target.value)}>
          <option value="">Общий плейлист Lumora</option>
          {Object.entries(library?.games ?? {}).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
          {gameId && !library?.games[gameId] && <option value={gameId}>{gameTitle ?? "Музыка игры"}</option>}
        </select>
        <button className="primary" data-material="tinted" data-glass-interactive disabled={!ready.length || ready.length !== chosen.length || working}
          onClick={() => void assign()}>Добавить выбранные</button>
      </div>
    </footer>
  </EditorDialog>;
}
