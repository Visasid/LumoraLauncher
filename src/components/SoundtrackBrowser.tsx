import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import {
  ArrowLeft, Download, ExternalLink, FolderOpen, Music2, Pause, Play, Repeat2,
  Search, SkipBack, SkipForward, Square, Trash2,
} from "lucide-react";
import { EditorDialog } from "./LibraryEditor";
import { audio } from "../lib/audio";
import type { PreviewStatus, Track } from "../lib/audio";
import { audioKey, music, sizeLabel, sourceNames, timeLabel } from "../lib/soundtrack";
import type {
  Album, AlbumPage, Category, MusicFile, MusicLibrary, Placement, Progress, ProviderSettings,
  SearchPage, Song, Variant,
} from "../lib/soundtrack";

interface Choice { key: string; title: string; album?: string; bytes?: number; variant?: Variant; track?: Track; start?: number; }
interface Props {
  initialCategory: Category;
  gameId?: string;
  gameTitle?: string;
  accent?: string;
  protectedFiles: string[];
  close: () => void;
  add: (game: string | null, tracks: Placement[]) => Promise<void>;
}

const phaseNames: Record<Progress["phase"], string> = {
  waiting: "В очереди", downloading: "Загружается", done: "Сохранено", failed: "Ошибка", cancelled: "Отменено",
};
const emptySearch: SearchPage = { albums: [], errors: [], more: false };

function Cover({ src }: { src?: string | null }) {
  const [failed, setFailed] = useState("");
  return <span className="soundtrack-cover" aria-hidden="true">
    {src && src !== failed ? <img src={src} alt="" loading="lazy" onError={() => setFailed(src)} /> : <Music2 />}
  </span>;
}

function fromLibrary(row: MusicFile): Choice {
  return { key: row.file, title: row.title, album: row.album ?? undefined, bytes: row.bytes,
    track: { file: row.file, title: row.title, start: 0, provider: row.provider, volume: 100 } };
}

function playable(choice: Choice) {
  return Boolean(choice.track || (choice.variant && !choice.variant.restricted));
}

function licenseLabel(url?: string | null) {
  if (!url) return "Условия использования неизвестны";
  const parts = url.split("/").filter(Boolean);
  if (parts.includes("zero")) return "CC0 " + parts.at(-1);
  if (parts.includes("mark")) return "Public Domain Mark";
  return ["CC", parts.at(-2)?.toUpperCase(), parts.at(-1)].filter(Boolean).join(" ");
}

export function SoundtrackBrowser({ initialCategory, gameId, gameTitle, accent, protectedFiles, close, add }: Props) {
  const [category, setCategory] = useState(initialCategory);
  const [query, setQuery] = useState(gameTitle ?? "");
  const [search, setSearch] = useState({ query: gameTitle ?? "", page: 1, revision: 0, hint: "" });
  const [results, setResults] = useState<SearchPage>(emptySearch);
  const [albumPage, setAlbumPage] = useState<AlbumPage>();
  const [local, setLocal] = useState<MusicLibrary>();
  const [prefs, setPrefs] = useState<ProviderSettings>();
  const [fileQuery, setFileQuery] = useState("");
  const [sort, setSort] = useState("latest");
  const [limit, setLimit] = useState(80);
  const [destination, setDestination] = useState(gameId ?? "");
  const [selected, setSelected] = useState<Record<string, Choice>>({});
  const [variants, setVariants] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState<() => void>();
  const [notice, setNotice] = useState("");
  const [pendingRemoval, setPendingRemoval] = useState<string[]>();
  const [queue, setQueue] = useState<Progress[]>([]);
  const [downloading, setDownloading] = useState("");
  const [preview, setPreview] = useState<PreviewStatus>();
  const [playing, setPlaying] = useState<{ choice: Choice; file?: string }>();
  const [volume, setVolume] = useState(55);
  const [repeat, setRepeat] = useState(false);
  const [seek, setSeek] = useState<number>();
  const [owner] = useState(() => crypto.randomUUID());
  const requestId = useRef<string>(undefined);
  const previewVersion = useRef(0);
  const downloadId = useRef<string>(undefined);
  const content = useRef<HTMLDivElement>(null);
  const lastAlbum = useRef<string>(undefined);

  const reload = useCallback(async () => { setLocal(await music.library()); }, []);

  useEffect(() => {
    let live = true;
    void music.settings().then(value => {
      if (live) { setPrefs(value); setVolume(value.previewVolume); }
    }).catch(problem => { if (live) setError(String(problem)); });
    void reload().catch(problem => { if (live) setError(String(problem)); });
    return () => {
      live = false;
      if (requestId.current) void music.cancel(requestId.current).catch(() => {});
      if (downloadId.current) void music.cancel(downloadId.current).catch(() => {});
      requestId.current = undefined;
      previewVersion.current++;
      void music.stopPreview(owner).catch(() => {});
    };
  }, [owner, reload]);

  const cancel = useCallback(() => {
    if (requestId.current) void music.cancel(requestId.current).catch(() => {});
    requestId.current = undefined;
    setLoading(false);
  }, []);

  const request = useCallback(async <T,>(work: (id: string) => Promise<T>, accept: (value: T) => void, again?: () => void) => {
    cancel();
    const id = crypto.randomUUID();
    requestId.current = id;
    setLoading(true);
    setError("");
    setRetry(undefined);
    try {
      const value = await work(id);
      if (requestId.current === id) accept(value);
    } catch (problem) {
      if (requestId.current === id) { setError(String(problem)); setRetry(() => again); }
    } finally {
      if (requestId.current === id) { requestId.current = undefined; setLoading(false); }
    }
  }, [cancel]);

  const enabled = Boolean(prefs && (category === "all" ? prefs.archive || prefs.ostdb :
    category === "local" || prefs[category]));
  useEffect(() => {
    if (!enabled || category === "local" || search.query.trim().length < 2) return;
    setAlbumPage(undefined);
    if (search.page === 1) setResults(emptySearch);
    const again = () => setSearch(current => ({ ...current, revision: current.revision + 1 }));
    void request(ticket => music.find(search.query.trim(), category, search.page, ticket, search.hint || undefined), value => {
      setResults(current => search.page === 1 ? value : { ...value, albums: [
        ...current.albums, ...value.albums.filter(album => !current.albums.some(old => old.source === album.source && old.id === album.id)),
      ] });
      if (value.errors.length) { setError(value.errors.join(" ")); setRetry(() => again); }
    }, again);
  }, [category, enabled, request, search]);

  useEffect(() => {
    if (!playing?.file) return;
    let active = true;
    let seen = false;
    const poll = () => void audio.status().then(status => {
      if (!active) return;
      if (status.preview?.owner === owner && status.preview.file === playing.file) {
        seen = true;
        setPreview(status.preview);
      } else if (seen) {
        setPlaying(undefined);
        setPreview(undefined);
        setSeek(undefined);
      }
    }).catch(() => {});
    poll();
    const handle = window.setInterval(poll, 220);
    return () => { active = false; window.clearInterval(handle); };
  }, [owner, playing?.file]);

  useEffect(() => {
    if (!downloading) return;
    let active = true;
    const poll = () => void music.progress(downloading).then(value => { if (active) setQueue(value); }).catch(() => {});
    poll();
    const handle = window.setInterval(poll, 300);
    return () => { active = false; window.clearInterval(handle); };
  }, [downloading]);

  const report = (problem: unknown) => { setError(String(problem)); setRetry(undefined); };
  const openSite = (url: string) => void music.open(url).catch(report);
  const sound = () => void audio.cue("confirm").catch(() => {});

  function switchCategory(next: Category) {
    cancel();
    setError("");
    setRetry(undefined);
    setAlbumPage(undefined);
    setFileQuery("");
    setLimit(80);
    setResults(emptySearch);
    setCategory(next);
    setSearch(current => ({ query, page: 1, revision: current.revision + 1, hint: "" }));
  }

  function openAlbum(album: Album) {
    lastAlbum.current = album.source + "-" + album.id;
    setFileQuery("");
    setLimit(80);
    void request(ticket => music.album(album.source, album.id, ticket), value => {
      // The search result can carry a game name that the detail endpoint does not repeat.
      setAlbumPage({ ...value, album: { ...value.album, game: value.album.game ?? album.game } });
      content.current?.scrollTo(0, 0);
      sound();
    }, () => openAlbum(album));
  }

  function backToResults() {
    setAlbumPage(undefined);
    requestAnimationFrame(() => {
      if (!content.current?.closest(".gamepad-mode")) return;
      [...content.current.querySelectorAll<HTMLButtonElement>("[data-pad-id]")]
        .find(button => button.dataset.padId === lastAlbum.current)?.focus();
    });
  }

  const originals = new Map<string, MusicFile>();
  for (const file of local?.files ?? []) {
    if (file.provider === "archive" && file.albumId && file.trackId) {
      originals.set(audioKey({ item: file.albumId, file: file.trackId }), file);
    }
  }

  function fromSong(song: Song, album: Album, explicit?: Variant): Choice {
    const key = JSON.stringify([album.id, song.id]);
    const isSaved = (file: Variant) => originals.has(audioKey(file.id));
    const variant = explicit ?? song.variants.find(file => audioKey(file.id) === variants[key])
      ?? song.variants.find(file => (!file.restricted || isSaved(file)) && file.format === prefs?.preferredFormat)
      ?? song.variants.find(isSaved)
      ?? song.variants.find(file => !file.restricted) ?? song.variants[0];
    const file = variant && originals.get(audioKey(variant.id));
    return { key, variant, title: song.title, album: album.title, bytes: variant?.bytes ?? undefined,
      track: file ? fromLibrary(file).track : undefined };
  }

  function toggle(choice: Choice) {
    setSelected(current => {
      const next = { ...current };
      if (next[choice.key]) delete next[choice.key];
      else next[choice.key] = { ...choice, start: undefined };
      return next;
    });
  }

  function changeVariant(song: Song, album: Album, key: string) {
    const variant = song.variants.find(file => audioKey(file.id) === key);
    if (!variant) return;
    const choice = fromSong(song, album, variant);
    setVariants(current => ({ ...current, [choice.key]: key }));
    setSelected(current => {
      if (!current[choice.key]) return current;
      const next = { ...current };
      if (playable(choice)) next[choice.key] = { ...choice, start: next[choice.key].start };
      else delete next[choice.key];
      return next;
    });
  }

  async function stop() {
    previewVersion.current++;
    setPlaying(undefined);
    setPreview(undefined);
    setSeek(undefined);
    await music.stopPreview(owner);
  }

  async function listen(choice: Choice) {
    const version = ++previewVersion.current;
    setPlaying({ choice });
    setPreview(undefined);
    setSeek(undefined);
    const startMs = (selected[choice.key]?.start ?? 0) * 1000;
    try {
      await music.stopPreview(owner);
      if (previewVersion.current !== version) return;
      let file: string;
      if (choice.track) {
        file = choice.track.file;
        await music.preview(owner, { type: "play", file, startMs, volume, repeat });
      } else if (choice.variant && !choice.variant.restricted) {
        file = await music.onlinePreview({ id: choice.variant.id, owner, startMs, volume, repeat });
      } else return;
      if (previewVersion.current === version) setPlaying({ choice, file });
    } catch (problem) {
      if (previewVersion.current !== version) return;
      setPlaying(undefined);
      if (String(problem) !== "Операция отменена.") report(problem);
    }
  }

  async function remove() {
    if (!pendingRemoval || working) return;
    setWorking(true);
    setPendingRemoval(undefined);
    try {
      if (playing?.choice.track && pendingRemoval.includes(playing.choice.track.file)) await stop();
      const removed = await music.remove(pendingRemoval);
      setSelected(value => Object.fromEntries(Object.entries(value)
        .filter(([, choice]) => !choice.track || !pendingRemoval.includes(choice.track.file))));
      await reload();
      setNotice("Удалено копий Lumora · " + removed);
    } catch (problem) { report(problem); }
    finally { setWorking(false); }
  }

  async function importLocal() {
    setWorking(true);
    try {
      const result = await audio.pick(32);
      if (result.tracks.length) {
        await reload();
        if (category !== "local") {
          setSort("latest");
          switchCategory("local");
        }
        setNotice("Файлы в музыкальной библиотеке · " + result.tracks.length);
      }
      if (result.failures.length) report(result.failures.join(" "));
    } catch (problem) { report(problem); }
    finally { setWorking(false); }
  }

  const needle = fileQuery.trim().toLocaleLowerCase("ru");
  const files = (local?.files ?? []).filter(file => [file.title, file.album, file.artist, file.format]
    .some(value => value?.toLocaleLowerCase("ru").includes(needle)));
  if (sort === "title") files.sort((a, b) => a.title.localeCompare(b.title, "ru"));
  if (sort === "size") files.sort((a, b) => b.bytes - a.bytes);
  const songs = albumPage?.tracks.filter(song => [song.title, song.artist]
    .some(value => value?.toLocaleLowerCase("ru").includes(needle))) ?? [];
  const chosen = Object.values(selected);
  const remote = chosen.filter(choice => !choice.track && playable(choice));
  const pendingIds = remote.flatMap(choice => choice.variant ? [choice.variant.id] : []);
  const inUse = new Set(protectedFiles);
  const unused = new Set((local?.files ?? []).filter(file => !file.global && !file.usedBy.length && !inUse.has(file.file)).map(file => file.file));
  const queueById = new Map(queue.map(item => [audioKey(item.id), item]));
  const nearby = category === "local" ? files.map(fromLibrary)
    : albumPage ? songs.map(song => fromSong(song, albumPage.album)).filter(playable) : chosen.filter(playable);
  const index = nearby.findIndex(choice => choice.key === playing?.choice.key);
  const position = seek ?? preview?.positionMs ?? 0;

  async function assign(placeInPlaylist: boolean) {
    if (!chosen.length || chosen.length > 32 || working) return;
    setWorking(true);
    setError("");
    setRetry(undefined);
    setNotice("");
    let current = { ...selected };
    const failures: string[] = [];
    try {
      if (pendingIds.length) {
        const id = crypto.randomUUID();
        downloadId.current = id;
        setDownloading(id);
        setQueue(pendingIds.map(id => ({ id, phase: "waiting", received: 0, total: null })));
        const results = await music.download(id, pendingIds);
        const byId = new Map(results.map(value => [audioKey(value.id), value]));
        current = Object.fromEntries(Object.entries(current).map(([key, choice]) => {
          const result = choice.variant && byId.get(audioKey(choice.variant.id));
          if (result?.error) failures.push(choice.title + " · " + result.error);
          return [key, result?.track ? { ...choice, track: result.track } : choice];
        }));
        setSelected(current);
      }
      const ready = Object.values(current).filter(choice => choice.track);
      if (placeInPlaylist && ready.length) {
        const placements = ready.flatMap(({ track, start }) => track ? [{ file: track.file, title: track.title, provider: track.provider, start }] : []);
        await add(destination || null, placements);
        const readyKeys = new Set(ready.map(choice => choice.key));
        setSelected(Object.fromEntries(Object.entries(current).filter(([key]) => !readyKeys.has(key))));
        setNotice("Добавлено в плейлист · " + ready.length);
        sound();
      } else if (!placeInPlaylist) {
        const saved = remote.filter(choice => current[choice.key]?.track).length;
        if (saved) setNotice("Сохранено в музыкальную библиотеку · " + saved);
      }
      await reload();
      if (failures.length) report(failures.join(" "));
    } catch (problem) { report([...failures, String(problem)].join(" ")); }
    finally { downloadId.current = undefined; setDownloading(""); setWorking(false); }
  }

  const send = (action: Parameters<typeof music.preview>[1]) => void music.preview(owner, action).catch(report);
  const commitSeek = (positionMs: number) => { setSeek(undefined); send({ type: "seek", positionMs }); };
  const startHere = () => {
    if (!playing || !preview?.seekable) return;
    const start = Math.min(21600, Math.floor(preview.positionMs / 1000));
    const choice = playing.choice;
    setSelected(current => ({ ...current, [choice.key]: { ...(current[choice.key] ?? choice), start } }));
  };
  const closeBrowser = () => {
    if (downloading) { setNotice("Завершите или отмените текущую загрузку."); return; }
    close();
  };

  const artistLine = (album: Album) =>
    [album.game && album.game !== album.title ? album.game : null, album.artist, album.year,
      album.count != null ? album.count + " комп." : null].filter(Boolean).join(" · ");

  return <EditorDialog name="Браузер саундтреков" className="soundtrack-browser" close={closeBrowser}
    style={accent ? { "--soundtrack-accent": accent } as CSSProperties : undefined}>
    <div className="soundtrack-toolbar" data-material="clear">
      <div className="segmented soundtrack-tabs" role="group" aria-label="Категории саундтреков">
        {([["all", "Все результаты"], ["archive", "Доступные аудиофайлы"], ["ostdb", "Официальные саундтреки"],
          ["local", "Локальная библиотека"]] as const).map(([value, label]) =>
          <button type="button" key={value} aria-pressed={category === value} onClick={() => switchCategory(value)}>{label}</button>)}
      </div>
      {category !== "local" ? <form onSubmit={event => {
        event.preventDefault();
        setSearch(current => ({ query, page: 1, revision: current.revision + 1, hint: "" }));
      }}>
        <input aria-label="Поиск саундтреков" placeholder="Название игры или саундтрека" value={query}
          maxLength={150} onChange={event => setQuery(event.target.value)} />
        <button className="secondary" disabled={!enabled || query.trim().length < 2}><Search /> Найти</button>
      </form> : <>
        <input aria-label="Поиск по музыкальной библиотеке" placeholder="Название, альбом или формат" value={fileQuery}
          onChange={event => { setFileQuery(event.target.value); setLimit(80); }} />
        <select aria-label="Сортировка музыки" value={sort} onChange={event => { setSort(event.target.value); setLimit(80); }}>
          <option value="latest">По дате добавления</option><option value="title">По названию</option><option value="size">По размеру</option>
        </select>
      </>}
    </div>
    {loading && <div className="soundtrack-message" role="status"><span>Загружаем каталог…</span>
      <button className="secondary" onClick={cancel}>Отменить запрос</button></div>}
    {error && <div className="soundtrack-message" role="alert"><span>{error}</span>
      {retry && <button className="secondary" onClick={retry}>Повторить</button>}</div>}
    {notice && <p className="art-status" role="status">{notice}</p>}
    <div className="soundtrack-content" ref={content}>
      {category === "local" ? <>
        <div className="soundtrack-library-summary">
          <span>{local ? sizeLabel(local.bytes) : "Читаем музыкальную библиотеку…"}</span>
          <button className="secondary" disabled={working} onClick={() => void importLocal()}><FolderOpen /> Добавить из файла</button>
          <button className="secondary" title={local?.folder} onClick={() => void music.folder().catch(report)}>Папка музыки</button>
          <button className="secondary" disabled={!unused.size || working} onClick={() => setPendingRemoval([...unused])}>
            <Trash2 /> Очистить неиспользуемые
          </button>
        </div>
        {pendingRemoval && <div className="soundtrack-message" role="group" aria-label="Подтверждение удаления">
          <span>Удалить {pendingRemoval.length} неиспользуемых копий из Lumora?</span>
          <button className="secondary" onClick={() => setPendingRemoval(undefined)}>Отмена</button>
          <button className="secondary" disabled={working} onClick={() => void remove()}>Удалить</button>
        </div>}
        {local && !files.length && <p className="settings-hint">{local.files.length ? "Подходящих композиций нет." : "Сохранённых композиций пока нет."}</p>}
        <ul className="soundtrack-tracks">
          {files.slice(0, limit).map(file => {
            const choice = fromLibrary(file);
            const locations = [file.global ? "Общий плейлист" : "", ...file.usedBy.map(id => local?.games[id])].filter(Boolean);
            return <li key={file.file}>
              <input type="checkbox" disabled={working} aria-label={"Выбрать " + file.title} checked={Boolean(selected[choice.key])} onChange={() => toggle(choice)} />
              <button className="icon" aria-label={"Прослушать " + file.title} onClick={() => void listen(choice)}><Play /></button>
              <div className="soundtrack-track-title"><strong>{file.title}</strong>
                <small>{[file.album, file.artist, file.provider === "archive" ? "Internet Archive" : "Локальный файл", file.licenseUrl && licenseLabel(file.licenseUrl)].filter(Boolean).join(" · ")}</small>
                {locations.length > 0 && <small>{locations.join(", ")}</small>}</div>
              <small>{file.format.toUpperCase()} · {timeLabel(file.durationMs)} · {sizeLabel(file.bytes)}</small>
              {file.provider === "archive" && file.sourceUrl && <button className="icon" aria-label={"Открыть источник " + file.title}
                onClick={() => openSite(file.sourceUrl!)}><ExternalLink /></button>}
              <button className="icon" disabled={working || !unused.has(file.file)} aria-label={"Удалить " + file.title}
                onClick={() => setPendingRemoval([file.file])}><Trash2 /></button>
            </li>;
          })}
        </ul>
        {files.length > limit && <button className="secondary" onClick={() => setLimit(limit + 80)}>Показать ещё</button>}
      </> : albumPage ? <>
        <div className="soundtrack-album-header">
          <button className="icon" data-pad-initial aria-label="К результатам" onClick={backToResults}><ArrowLeft /></button>
          <Cover src={albumPage.album.cover} />
          <div><h3>{albumPage.album.title}</h3>
            <small>{[sourceNames[albumPage.album.source], artistLine(albumPage.album)].filter(Boolean).join(" · ")}</small>
            {albumPage.album.source === "archive" && <small>
              {albumPage.album.available ? "Доступных композиций · " + albumPage.album.available : "Доступных аудиофайлов нет"}
            </small>}
          </div>
        </div>
        <div className="soundtrack-actions soundtrack-album-actions">
          <button className="secondary" onClick={() => openSite(albumPage.album.url)}><ExternalLink /> Открыть страницу альбома</button>
          {albumPage.album.source === "archive" && <button className="secondary" disabled={working}
            onClick={() => void importLocal()}><FolderOpen /> Добавить из файла</button>}
          {albumPage.album.source === "ostdb" && <>
            <button className="secondary" disabled={!prefs?.archive} onClick={() => {
              const { title, id } = albumPage.album;
              setQuery(title);
              setCategory("archive");
              setSearch(current => ({ query: title, hint: id, page: 1, revision: current.revision + 1 }));
            }}><Search /> Найти аудиофайлы</button>
            {albumPage.album.links.map(link => <button className="secondary" key={link.url} onClick={() => openSite(link.url)}>
              <ExternalLink /> {link.label}
            </button>)}
          </>}
          {albumPage.album.source === "archive" && albumPage.album.license &&
            <button className="secondary" onClick={() => openSite(albumPage.album.license!)}>Лицензия записи · {licenseLabel(albumPage.album.license)}</button>}
        </div>
        {albumPage.album.source === "ostdb" ? <p className="settings-hint">В каталоге есть метаданные релиза и ссылки на площадки.</p> : <>
          <input className="soundtrack-track-search" aria-label="Поиск в альбоме" placeholder="Найти в альбоме"
            value={fileQuery} onChange={event => { setFileQuery(event.target.value); setLimit(80); }} />
          {!songs.length && <p className="settings-hint">{albumPage.tracks.length ? "Подходящих композиций нет." : "Отдельных файлов поддерживаемых форматов нет."}</p>}
          <ul className="soundtrack-tracks">
            {songs.slice(0, limit).map(song => {
              const choice = fromSong(song, albumPage.album);
              const variant = choice.variant;
              const progress = variant && queueById.get(audioKey(variant.id));
              const available = playable(choice);
              return <li key={song.id}>
                <div className="soundtrack-row-controls">
                  {available ? <>
                    <input type="checkbox" aria-label={"Выбрать " + song.title} checked={Boolean(selected[choice.key])}
                      disabled={working} onChange={() => toggle(choice)} />
                    <button className="icon" aria-label={"Прослушать " + song.title} onClick={() => void listen(choice)}><Play /></button>
                  </> : <button className="icon soundtrack-open-source" aria-label={"Открыть альбом на сайте · " + song.title}
                    title="Открыть альбом на Internet Archive" onClick={() => openSite(albumPage.album.url)}><ExternalLink /></button>}
                </div>
                <div className="soundtrack-track-title"><strong>{song.number != null ? song.number + ". " : ""}{song.title}</strong>
                  <small>{[song.artist, choice.track ? "В библиотеке" : variant?.restricted ? "Ограничен источником" :
                    variant?.license ? licenseLabel(variant.license) : "Лицензия не указана",
                    progress && phaseNames[progress.phase]].filter(Boolean).join(" · ")}</small>
                  {progress?.phase === "downloading" && <progress aria-label={"Загрузка " + song.title}
                    max={progress.total ?? undefined} value={progress.total ? progress.received : undefined} />}
                </div>
                <small>{[timeLabel(song.durationMs), song.variants.length === 1 ? variant?.format.toUpperCase() : "",
                  variant?.bytes != null ? sizeLabel(variant.bytes) : ""].filter(Boolean).join(" · ")}</small>
                {variant?.license && <button className="icon" aria-label={"Лицензия " + song.title} onClick={() => openSite(variant.license!)}>
                  <ExternalLink />
                </button>}
                {variant && song.variants.length > 1 && <select aria-label={"Формат " + song.title} disabled={working} value={audioKey(variant.id)}
                  onChange={event => changeVariant(song, albumPage.album, event.target.value)}>
                  {song.variants.map(file => {
                    const saved = originals.has(audioKey(file.id));
                    return <option key={audioKey(file.id)} value={audioKey(file.id)}>
                      {file.format.toUpperCase()}{file.bytes != null ? " · " + sizeLabel(file.bytes) : ""}
                      {saved ? " · в библиотеке" : file.restricted ? " · только на сайте" : ""}
                    </option>;
                  })}
                </select>}
              </li>;
            })}
          </ul>
          {songs.length > limit && <button className="secondary" onClick={() => setLimit(limit + 80)}>Показать ещё</button>}
        </>}
      </> : <>
        {prefs && !enabled && <p className="settings-hint">Включите провайдер в настройках музыки.</p>}
        {!loading && !error && enabled && search.query.trim().length >= 2 && !results.albums.length &&
          <p className="settings-hint">Саундтреки не найдены. Попробуйте название альбома или вариант написания.</p>}
        <div className="soundtrack-albums">
          {results.albums.map(album => <button className="soundtrack-album" data-material="frosted"
            key={album.source + album.id} data-pad-id={album.source + "-" + album.id} onClick={() => openAlbum(album)}>
            <Cover src={album.cover} />
            <span><strong>{album.title}</strong><small>{artistLine(album)}</small>
              <small className={album.source === "ostdb" ? "soundtrack-meta-only" : "soundtrack-audio-source"}>
                {album.source === "ostdb" ? "OSTDB · официальный релиз" : "Internet Archive · проверить файлы"}
              </small>
            </span>
          </button>)}
        </div>
        {results.more && <button className="secondary" disabled={loading}
          onClick={() => setSearch(current => ({ ...current, page: current.page + 1 }))}>Следующая страница</button>}
      </>}
    </div>
    {(albumPage?.album.source === "ostdb" || !albumPage && results.albums.some(album => album.source === "ostdb") && category !== "local") &&
      <button className="soundtrack-attribution" onClick={() => openSite("https://ostdb.net/")}>Data from OSTDB (ostdb.net) <ExternalLink /></button>}
    {playing && <section className="soundtrack-player" aria-label="Предпрослушивание" data-material="frosted">
      <div className="soundtrack-playing"><strong>{playing.choice.title}</strong>
        <small role="status">{preview?.error ?? (preview?.phase === "finished" ? "Прослушивание завершено" :
          preview?.phase === "paused" ? "Пауза" : preview?.phase === "playing" ? playing.choice.album :
            playing.file ? "Подготовка аудио…" : "Буферизация…")}</small>
      </div>
      <div className="soundtrack-controls">
        <button className="icon" disabled={index <= 0} aria-label="Предыдущая композиция" onClick={() => void listen(nearby[index - 1])}><SkipBack /></button>
        <button className="icon" data-material="liquid" data-glass-interactive disabled={!playing.file}
          aria-label={preview?.phase === "playing" ? "Пауза" : "Воспроизвести"} onClick={() => {
            if (preview?.phase === "playing" || preview?.phase === "paused") send({ type: preview.phase === "playing" ? "pause" : "resume" });
            else void listen(playing.choice);
          }}>{preview?.phase === "playing" ? <Pause /> : <Play />}</button>
        <button className="icon" disabled={index < 0 || index >= nearby.length - 1} aria-label="Следующая композиция"
          onClick={() => void listen(nearby[index + 1])}><SkipForward /></button>
        <button className="icon" aria-label="Остановить" onClick={() => void stop().catch(report)}><Square /></button>
        <button className="icon" disabled={!playing.file} aria-label="Повторять композицию" aria-pressed={repeat}
          onClick={() => { setRepeat(!repeat); send({ type: "repeat", enabled: !repeat }); }}><Repeat2 /></button>
      </div>
      <span>{timeLabel(position)}</span>
      <input aria-label="Позиция предпрослушивания" data-pad-step="5000" type="range" min="0" max={preview?.durationMs ?? 1} step="100"
        value={position} disabled={!preview?.seekable || preview.phase === "finished"}
        onChange={event => setSeek(event.currentTarget.valueAsNumber)}
        onPointerUp={event => commitSeek(event.currentTarget.valueAsNumber)}
        onKeyUp={event => { if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) commitSeek(event.currentTarget.valueAsNumber); }}
        onBlur={event => { if (seek !== undefined) commitSeek(event.currentTarget.valueAsNumber); }} />
      <span>{timeLabel(preview?.durationMs)}</span>
      <input aria-label="Громкость предпрослушивания" data-pad-step="5" type="range" min="0" max="100" value={volume}
        disabled={!playing.file} onChange={event => {
          const level = event.currentTarget.valueAsNumber;
          setVolume(level);
          send({ type: "volume", level });
        }} />
      <button className="secondary" disabled={!preview?.seekable || working} onClick={startHere}>Начинать отсюда</button>
    </section>}
    {downloading && <div className="soundtrack-message soundtrack-queue" role="status">
      <span>{queue.filter(file => !["waiting", "downloading"].includes(file.phase)).length} / {pendingIds.length} · {
        sizeLabel(queue.reduce((sum, file) => sum + file.received, 0))}</span>
      <button className="secondary" onClick={() => void music.cancel(downloading).catch(report)}>Отменить загрузку</button>
    </div>}
    <footer className="soundtrack-footer">
      {chosen.length > 0 && <details>
        <summary>Выбрано · {chosen.length}{remote.length > 0 && remote.every(choice => choice.bytes != null)
          ? " · " + sizeLabel(remote.reduce((sum, choice) => sum + (choice.bytes ?? 0), 0)) : ""}</summary>
        <ul className="soundtrack-picked">{chosen.map(choice => <li key={choice.key}>
          <span>{choice.title}{choice.start != null ? " · с " + timeLabel(choice.start * 1000) : ""}</span>
          {choice.variant && queueById.get(audioKey(choice.variant.id)) && <small>
            {phaseNames[queueById.get(audioKey(choice.variant.id))!.phase]}</small>}
          <button className="icon" disabled={working} aria-label={"Снять выбор " + choice.title} onClick={() => toggle(choice)}><Trash2 /></button>
        </li>)}</ul>
      </details>}
      <div className="soundtrack-destination">
        <select aria-label="Куда добавить композиции" disabled={working} value={destination} onChange={event => setDestination(event.target.value)}>
          <option value="">Общий плейлист Lumora</option>
          {Object.entries(local?.games ?? {}).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
          {gameId && !local?.games[gameId] && <option value={gameId}>{gameTitle ?? "Музыка игры"}</option>}
        </select>
        {remote.length > 0 && <button className="secondary" disabled={chosen.length > 32 || working}
          onClick={() => void assign(false)}><Download /> Скачать выбранные</button>}
        <button className="primary" data-material="tinted" data-glass-interactive disabled={!chosen.length || chosen.length > 32 || working}
          onClick={() => void assign(true)}>{remote.length ? <><Download /> Скачать и добавить</> : "Добавить выбранные"}</button>
      </div>
    </footer>
  </EditorDialog>;
}
