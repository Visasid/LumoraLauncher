import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CloudDownload,
  FolderOpen,
  Image,
  ImageOff,
  LoaderCircle,
  Play,
  Search,
  Sparkles,
  Square,
  Trash2,
} from "lucide-react";
import { EditorDialog } from "./LibraryEditor";
import { ArtImage } from "./ArtImage";
import {
  artApply,
  artBind,
  artCancel,
  artGallery,
  artPickLocal,
  artRecommend,
  artRemove,
  artSearch,
  artSlots,
  artUrl,
} from "../lib/artwork";
import type {
  ArtFilter,
  ArtPage,
  ArtworkIndex,
  Match,
  Slot,
} from "../lib/artwork";
import type { Game } from "../lib/platform";
import type { ReactNode } from "react";

interface Props {
  game: Game;
  artwork: ArtworkIndex;
  hasKey: boolean;
  close: () => void;
  settings: () => void;
  update: (next: ArtworkIndex) => void;
  appearance?: ReactNode;
}

function GalleryImage({ source, applying }: { source: string; applying: boolean }) {
  const [state, setState] = useState<"loading" | "loaded" | "failed">("loading");
  const showStatus = applying || state !== "loaded";
  return <span className="art-result-preview" data-loaded={state === "loaded"}>
    {state !== "failed" && <img src={source} referrerPolicy="no-referrer" loading="lazy" alt=""
      onLoad={() => setState("loaded")} onError={() => setState("failed")} />}
    {showStatus && <span className="art-preview-status" aria-hidden="true">
      {state === "failed" && !applying ? <ImageOff /> : <LoaderCircle className="art-preview-spinner" />}
      {applying ? "Сохраняем…" : state === "failed" ? "Превью недоступно" : "Загрузка…"}
    </span>}
  </span>;
}

export function ArtworkStudio({
  game,
  artwork,
  hasKey,
  close,
  settings,
  update,
  appearance,
}: Props) {
  const existing = artwork[game.id];
  const [query, setQuery] = useState(game.title);
  const [slot, setSlot] = useState<Slot>("grid");
  const [mode, setMode] = useState<"search" | "gallery">(
    existing?.matchId ? "gallery" : "search",
  );
  const [matches, setMatches] = useState<Match[]>([]);
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState<ArtFilter>("all");
  const [results, setResults] = useState<ArtPage>();
  const [pending, setPending] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [animating, setAnimating] = useState<string>();
  const [applying, setApplying] = useState<string>();
  const batch = useRef<string>(undefined);
  const matchId = existing?.matchId;
  const current = existing?.assets[slot];
  const title = matches.find((result) => result.id === matchId)?.name;
  const isCover = slot === "grid" || slot === "wide";

  useEffect(() => {
    if (!hasKey) return;
    if (mode === "search" && query.trim().length < 2) {
      setMatches([]);
      setPending(false);
      return;
    }
    if (mode === "gallery" && !matchId) return;
    const ticket = crypto.randomUUID();
    let open = true;
    setError("");
    setPending(true);
    if (mode === "search") setMatches([]);
    else setResults(undefined);
    const timer = window.setTimeout(
      async () => {
        try {
          if (mode === "search") {
            const items = await artSearch(ticket, query);
            if (open) setMatches(items);
          } else if (matchId) {
            const items = await artGallery(
              ticket,
              matchId,
              slot,
              page,
              isCover ? filter : "static",
            );
            if (open) setResults(items);
          }
        } catch (e) {
          if (open) setError(String(e));
        } finally {
          if (open) setPending(false);
        }
      },
      mode === "search" ? 320 : 0,
    );
    return () => {
      open = false;
      clearTimeout(timer);
      void artCancel(ticket).catch(() => {});
    };
  }, [hasKey, mode, query, matchId, slot, page, isCover, filter]);

  useEffect(
    () => () => {
      if (batch.current) void artCancel(batch.current).catch(() => {});
    },
    [],
  );
  function chooseSlot(next: Slot) {
    setSlot(next);
    setPage(1);
    setFilter("all");
    setMessage("");
  }
  async function change(action: () => Promise<void>) {
    setWorking(true);
    setError("");
    setMessage("");
    try {
      await action();
    } catch (e) {
      setError(String(e));
    } finally {
      setWorking(false);
    }
  }
  return (
    <EditorDialog name="Оформление игры" close={close} className="art-studio">
      <p className="art-game-title">{game.title}</p>
      {appearance}
      <div className="art-slots" aria-label="Тип изображения">
        {artSlots.map(([key, label]) => (
          <button
            type="button"
            key={key}
            aria-pressed={key === slot}
            disabled={working}
            onClick={() => chooseSlot(key)}
          >
            <span className="art-slot-preview">
              {existing?.assets[key] ? (
                <ArtImage
                  still={artUrl(existing.assets[key].thumbnail)}
                  alt=""
                />
              ) : (
                <Image />
              )}
            </span>
            <span>{label}</span>
          </button>
        ))}
      </div>
      <div className="art-actions">
        <button
          className="secondary"
          disabled={working}
          onClick={() =>
            void change(async () => {
              const result = await artPickLocal(game.id, slot);
              if (result) {
                update(result);
                setMessage("Локальное изображение сохранено.");
              }
            })
          }
        >
          <FolderOpen /> Из файла
        </button>
        {current && (
          <button
            className="secondary"
            disabled={working}
            onClick={() =>
              void change(async () => {
                update(await artRemove(game.id, slot));
                setMessage("Оформление сброшено.");
              })
            }
          >
            <Trash2 /> Сбросить
          </button>
        )}
        {current?.credit && <small>Автор: {current.credit}</small>}
        {current?.provider === "steam" && <small>Оригинал Steam</small>}
      </div>
      <div className="art-catalog">
        <h3>SteamGridDB</h3>
        {!hasKey ? (
          <div className="art-empty">
            <p>Для поиска в каталоге укажите ваш ключ SteamGridDB.</p>
            <button className="secondary" onClick={settings}>
              Открыть настройки
            </button>
          </div>
        ) : mode === "search" ? (
          <>
            <label className="art-search">
              <Search />
              <input
                aria-label="Поиск игры в SteamGridDB"
                value={query}
                maxLength={160}
                disabled={working}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Название игры"
              />
            </label>
            {matchId && (
              <button
                className="secondary"
                disabled={working}
                onClick={() => {
                  setMode("gallery");
                  setPage(1);
                }}
              >
                К текущему совпадению
              </button>
            )}
            <div className="art-matches">
              {matches.map((item) => (
                <button
                  key={item.id}
                  className="art-match"
                  disabled={working}
                  onClick={() =>
                    void change(async () => {
                      update(await artBind(game.id, item.id));
                      setPage(1);
                      setMode("gallery");
                      setMessage(
                        "Совпадение выбрано. Загрузите комплект или выберите изображения по одному.",
                      );
                    })
                  }
                >
                  <span>
                    {item.name}
                    {item.verified && (
                      <Check aria-label="Проверено каталогом" />
                    )}
                  </span>
                  {item.releaseDate && (
                    <small>
                      {new Date(item.releaseDate * 1000).getUTCFullYear()}
                    </small>
                  )}
                  <ArrowRight />
                </button>
              ))}
            </div>
            {!pending &&
              !working &&
              !error &&
              query.trim().length >= 2 &&
              !matches.length && (
                <p className="art-empty quiet-empty"><Search aria-hidden="true" />
                  Совпадения не найдены. Попробуйте оригинальное название игры.
                </p>
              )}
          </>
        ) : (
          <>
            <div className="art-actions">
              <button
                className="secondary"
                disabled={working}
                onClick={() => {
                  setMode("search");
                  setMessage("");
                }}
              >
                <ArrowLeft /> Другое совпадение
              </button>
              {title && <strong>{title}</strong>}
              {matchId && (
                <button
                  className="secondary"
                  disabled={working || pending}
                  onClick={() =>
                    void change(async () => {
                      const ticket = crypto.randomUUID();
                      batch.current = ticket;
                      try {
                        const result = await artRecommend(
                          game.id,
                          matchId,
                          ticket,
                        );
                        update(result.index);
                        setMessage(
                          result.added
                            ? "Изображений в комплекте: " + result.added
                            : "Для свободных типов подходящие изображения не найдены.",
                        );
                        if (result.failures.length)
                          setError(result.failures.join(" "));
                      } finally {
                        batch.current = undefined;
                      }
                    })
                  }
                >
                  <Sparkles /> Заполнить пустые варианты
                </button>
              )}
            </div>
            {isCover && (
              <label className="art-filter">
                Движение
                <select
                  aria-label="Движение изображения"
                  disabled={working}
                  value={filter}
                  onChange={(e) => {
                    setFilter(e.target.value as ArtFilter);
                    setPage(1);
                  }}
                >
                  <option value="all">Все обложки</option>
                  <option value="static">Статичные</option>
                  <option value="animated">Анимированные</option>
                </select>
              </label>
            )}
            <div className={"art-results art-results-" + slot}>
              {results?.choices.map((choice) => {
                const playing = animating === choice.token;
                const source = playing && choice.motionPreview ? choice.motionPreview : choice.preview;
                return <div className="art-result-card" key={choice.token}>
                  <button
                    className="art-result"
                    disabled={working}
                    aria-pressed={
                      current?.provider === choice.provider &&
                      current?.providerId === choice.providerId
                    }
                    onClick={() =>
                      void change(async () => {
                        setApplying(choice.token);
                        try {
                          update(await artApply(game.id, choice.token));
                          setMessage("Изображение сохранено и доступно офлайн.");
                        } finally {
                          setApplying(undefined);
                        }
                      })
                    }
                  >
                    <GalleryImage key={source} source={source} applying={applying === choice.token} />
                    <span>
                      <CloudDownload />{" "}
                      {choice.width && choice.height
                        ? choice.width + " × " + choice.height
                        : "Применить"}
                    </span>
                    <small
                      className={
                        choice.provider === "steam"
                          ? "art-source-steam"
                          : undefined
                      }
                    >
                      {choice.provider === "steam"
                        ? "Оригинал Steam"
                        : choice.credit || "SteamGridDB"}
                    </small>
                  </button>
                  {choice.motionPreview && (
                    <button type="button" className="icon art-motion-preview" data-material="frosted" disabled={working}
                      aria-pressed={playing} aria-label={playing ? "Остановить анимацию" : "Предпросмотр анимации"}
                      title={playing ? "Остановить анимацию" : "Предпросмотр анимации"}
                      onClick={() => setAnimating(playing ? undefined : choice.token)}>
                      {playing ? <Square /> : <Play />}
                    </button>
                  )}
                </div>;
              })}
            </div>
            {results?.notice && (
              <p className="editor-error" role="alert">
                {results.notice}
              </p>
            )}
            {!pending &&
              !working &&
              !error &&
              results?.choices.length === 0 && (
                <p className="art-empty quiet-empty"><ImageOff aria-hidden="true" />
                  На этой странице нет подходящих изображений.
                </p>
              )}
            {(page > 1 || results?.hasMore) && (
              <div className="art-actions art-pages">
                <button
                  className="secondary"
                  disabled={page === 1 || pending || working}
                  onClick={() => setPage((p) => p - 1)}
                  aria-label="Предыдущая страница"
                >
                  <ArrowLeft />
                </button>
                <span>Страница {page}</span>
                <button
                  className="secondary"
                  disabled={!results?.hasMore || pending || working}
                  onClick={() => setPage((p) => p + 1)}
                  aria-label="Следующая страница"
                >
                  <ArrowRight />
                </button>
              </div>
            )}
          </>
        )}
      </div>
      {(pending || working) && (
        <p className="art-status" role="status">
          {working ? "Сохраняем оформление…" : "Загружаем каталог…"}
        </p>
      )}
      {message && (
        <p className="art-status" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="editor-error" role="alert">
          {error}
        </p>
      )}
    </EditorDialog>
  );
}
