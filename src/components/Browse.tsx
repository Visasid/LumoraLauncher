import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, MouseEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowUpRight,
  Download,
  FolderHeart,
  Heart,
  LibraryBig,
  ListFilter,
  Search,
  X,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import type { Collection, Game, Library } from "../lib/platform";
import type { Settings } from "../lib/platform";
import { artUrl } from "../lib/artwork";
import type { ArtworkIndex } from "../lib/artwork";
import { ArtImage } from "./ArtImage";
import { CardCaption } from "./CardCaption";
import { EditorDialog } from "./LibraryEditor";
import type { CardDisplay } from "../lib/visual";
import { complete, percent } from "../lib/achievements";
import type { Overview } from "../lib/achievements";

interface Props {
  section: "library" | "collections";
  artwork: ArtworkIndex;
  selectedId: string;
  coverMotion: Settings["coverMotion"];
  games: Game[];
  library: Library;
  query: string;
  setQuery: (query: string) => void;
  display: CardDisplay;
  favoritesOnly: boolean;
  setFavoritesOnly: (v: boolean) => void;
  open: (g: Game) => void;
  favorite: (g: Game) => void;
  smooth: boolean;
  manage: boolean;
  add: () => void;
  importGames: () => void;
  editCollection: (c: Collection | null) => void;
  removeCollection: (c: Collection) => void;
  actions: (g: Game, e: MouseEvent) => void;
  achievements?: Overview;
  inert?: boolean;
}

export function Browse({
  section,
  artwork,
  selectedId,
  coverMotion,
  games,
  library,
  query,
  setQuery,
  display,
  favoritesOnly,
  setFavoritesOnly,
  open,
  favorite,
  smooth,
  manage,
  add,
  importGames,
  editCollection,
  removeCollection,
  actions,
  achievements,
  inert,
}: Props) {
  const [collectionId, setCollectionId] = useState("");
  const [source, setSource] = useState("all");
  const [sort, setSort] = useState("default");
  const [visibility, setVisibility] = useState("visible");
  const [activity, setActivity] = useState("any");
  const [achievementFilter, setAchievementFilter] = useState("any");
  const [layout, setLayout] = useState("poster");
  const [scale, setScale] = useState(100);
  const [advanced, setAdvanced] = useState(false);
  const page = useRef<HTMLElement>(null);
  const collection = section === "collections";
  const selected = library.collections.find((c) => c.id === collectionId);
  const completed = collectionId === "__achievement_complete" && Boolean(achievements);
  const favs = games.filter((g) => g.favorite);
  const filtered = useMemo(() => {
    const members = new Set(selected?.gameIds);
    const base = collection
      ? completed
        ? games.filter(g => complete(achievements?.summaries[g.id]))
        : selected
        ? games.filter((g) => members.has(g.id))
        : games.filter((g) => g.favorite)
      : favoritesOnly
        ? games.filter((g) => g.favorite)
        : games;
    const needle = query.trim().toLocaleLowerCase();
    const hidden = new Set(library.hidden);
    const pinned = new Set(library.pinned);
    const month = Date.now() - 30 * 86400000;
    const subset = base.filter((g) => {
      const entry = library.entries[g.id];
      const group = entry?.kind ?? "demo";
      const played = library.totals[g.id];
      const award = achievements?.summaries[g.id];
      const achieved = percent(award);
      const achievementsMatch = !achievements || achievementFilter === "any" ||
        (achievementFilter === "with" && Boolean(award?.total || award?.officialTotal)) ||
        (achievementFilter === "without" && !award?.total && !award?.officialTotal) ||
        (achievementFilter === "zero" && Boolean(award?.total) && !award?.earned) ||
        (achievementFilter === "partial" && Boolean(award?.earned) && !complete(award)) ||
        (achievementFilter === "half" && achieved > 50) ||
        (achievementFilter === "near" && achieved > 90) ||
        (achievementFilter === "complete" && complete(award));
      const visibilityMatches =
        visibility === "hidden" ? hidden.has(g.id) : !hidden.has(g.id);
      const activityMatches =
        activity === "any" ||
        (activity === "never" && !played) ||
        (activity === "hour" && (played?.seconds ?? 0) >= 3600) ||
        (activity === "month" &&
          Boolean(
            played &&
            Date.parse(played.lastPlayed.replace(" ", "T") + "Z") >= month,
          ));
      return (
        (collection ||
          (visibilityMatches &&
            activityMatches &&
            achievementsMatch &&
            (source === "all" || source === group || (source === "steam" && library.steam?.[g.id])))) &&
        (g.title + " " + g.genre + " " + g.subtitle)
          .toLocaleLowerCase()
          .includes(needle)
      );
    });
    if (achievements && sort === "achievementPercent")
      return subset.sort((a, b) => percent(achievements.summaries[b.id]) - percent(achievements.summaries[a.id]) || a.title.localeCompare(b.title, "ru"));
    if (achievements && sort === "achievementCount")
      return subset.sort((a, b) => (achievements.summaries[b.id]?.earned ?? 0) - (achievements.summaries[a.id]?.earned ?? 0) || a.title.localeCompare(b.title, "ru"));
    if (sort === "title")
      return subset.sort((a, b) => a.title.localeCompare(b.title, "ru"));
    if (sort === "time")
      return subset.sort(
        (a, b) =>
          (library.totals[b.id]?.seconds ?? 0) -
          (library.totals[a.id]?.seconds ?? 0),
      );
    if (sort === "recent")
      return subset.sort((a, b) =>
        (library.totals[b.id]?.lastPlayed ?? "").localeCompare(
          library.totals[a.id]?.lastPlayed ?? "",
        ),
      );
    return subset.sort(
      (a, b) => Number(pinned.has(b.id)) - Number(pinned.has(a.id)),
    );
  }, [
    games,
    library,
    collection,
    selected,
    favoritesOnly,
    source,
    query,
    sort,
    visibility,
    activity,
    achievements,
    achievementFilter,
    completed,
  ]);
  useLayoutEffect(() => {
    if (page.current) page.current.scrollTop = 0;
  }, [
    section,
    source,
    sort,
    query,
    collectionId,
    favoritesOnly,
    visibility,
    activity,
    achievementFilter,
    scale,
    layout,
  ]);

  function clearFilters() {
    setQuery("");
    setFavoritesOnly(false);
    setSource("all");
    setVisibility("visible");
    setActivity("any");
    setAchievementFilter("any");
  }
  const activeFilters: [string, () => void][] = [];
  if (query.trim()) activeFilters.push([query.trim(), () => setQuery("")]);
  if (!collection) {
    if (favoritesOnly) activeFilters.push(["Избранное", () => setFavoritesOnly(false)]);
    if (source !== "all") activeFilters.push([{ exe: "Локальные EXE", uri: "Магазины", steam: "Steam", demo: "Демо" }[source] ?? source, () => setSource("all")]);
    if (visibility === "hidden") activeFilters.push(["Скрытые игры", () => setVisibility("visible")]);
    if (activity !== "any") activeFilters.push([{ never: "Без запусков", hour: "От 1 часа", month: "Играли за 30 дней" }[activity] ?? activity, () => setActivity("any")]);
    if (achievementFilter !== "any") activeFilters.push([{ with: "С достижениями", without: "Без достижений", zero: "0%", partial: "Частичный прогресс", half: "Более 50%", near: "Более 90%", complete: "Завершены" }[achievementFilter] ?? achievementFilter, () => setAchievementFilter("any")]);
  }
  return (
    <section className="page library-page" key={section} ref={page} inert={inert}>
      <p className="eyebrow">
        {collection ? <FolderHeart /> : <LibraryBig />} Личная библиотека
      </p>
      <div className="library-title">
        <h1>{collection ? "Коллекции" : "Библиотека"}</h1>
        {manage && !collection && <button className="secondary" style={{ marginLeft: "auto" }} onClick={importGames}>
          <Download /> Импорт игр
        </button>}
        {manage && (
          <button
            className="primary"
            onClick={collection ? () => editCollection(null) : add}
          >
            <Plus />
            {collection ? "Новая коллекция" : "Добавить игру"}
          </button>
        )}
      </div>
      <div className="library-tools library-toolbar">
        {collection ? (
          <>
            <label className="library-filter">
              Коллекция
              <select
                aria-label="Коллекция"
                value={completed ? "__achievement_complete" : selected?.id ?? ""}
                onChange={(e) => setCollectionId(e.target.value)}
              >
                <option value="">Избранное · {favs.length}</option>
                {achievements && <option value="__achievement_complete">Завершённые игры · {Object.values(achievements.summaries).filter(complete).length}</option>}
                {library.collections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} · {c.gameIds.length}
                  </option>
                ))}
              </select>
            </label>
            {manage && selected && (
              <>
                <button
                  className="secondary"
                  aria-label="Редактировать коллекцию"
                  onClick={() => editCollection(selected)}
                >
                  <Pencil />
                </button>
                <button
                  className="secondary"
                  aria-label="Удалить коллекцию"
                  onClick={() => removeCollection(selected)}
                >
                  <Trash2 />
                </button>
              </>
            )}
          </>
        ) : (
          <>
            <div className="filters segmented">
              <button
                aria-pressed={!favoritesOnly}
                onClick={() => setFavoritesOnly(false)}
              >
                Все игры · {games.length}
              </button>
              <button
                aria-pressed={favoritesOnly}
                onClick={() => setFavoritesOnly(true)}
              >
                Избранное · {favs.length}
              </button>
            </div>

          </>
        )}
        <label className="library-inline-search"><Search aria-hidden="true" />
          <input aria-label={collection ? "Поиск по коллекции" : "Поиск по библиотеке"} placeholder="Название или жанр"
            value={query} onChange={event => setQuery(event.target.value)} />
        </label>
        <label className="library-filter">
          Сортировка
          <select
            aria-label="Сортировка"
            value={sort}
            onChange={(e) => setSort(e.target.value)}
          >
            <option value="default">По добавлению</option>
            <option value="title">По названию</option>
            <option value="recent">Последний запуск</option>
            <option value="time">По времени в игре</option>
            {achievements && <><option value="achievementPercent">По прогрессу достижений</option><option value="achievementCount">По числу достижений</option></>}
          </select>
        </label>
      </div>
      {!collection && (
        <div className="library-tools library-views">
          <label className="library-filter">
            Вид
            <select
              aria-label="Вид"
              value={layout}
              onChange={(e) => setLayout(e.target.value)}
            >
              <option value="poster">Обложки</option>
              <option value="wide">Карточки</option>
              <option value="list">Список</option>
            </select>
          </label>
          {layout !== "list" && (
            <label className="library-filter">
              Размер
              <input
                type="range"
                min={80}
                max={130}
                step={10}
                value={scale}
                onChange={(e) => setScale(Number(e.target.value))}
              />
            </label>
          )}

          {(manage || achievements) && <button className="secondary" type="button" onClick={() => setAdvanced(true)}>
            <ListFilter /> Дополнительные фильтры
          </button>}
        </div>
      )}
      {activeFilters.length > 0 && <div className="active-library-filters" aria-label="Активные фильтры">
        {activeFilters.map(([label, clear]) => <button className="filter-chip" type="button" key={label}
          onClick={clear} aria-label={"Убрать фильтр: " + label}>{label} <X /></button>)}
        <button className="secondary" type="button" onClick={clearFilters}>Сбросить фильтры</button>
      </div>}
      {advanced && !collection && <EditorDialog name="Фильтры библиотеки" close={() => setAdvanced(false)}>
        <div className="library-advanced-controls">
            {manage && (
              <label className="library-filter">
                Источник
                <select
                  aria-label="Источник"
                  value={source}
                  onChange={(e) => setSource(e.target.value)}
                >
                  <option value="all">Все</option>
                  <option value="exe">Локальные EXE</option>
                  <option value="uri">Магазины</option>
                  <option value="steam">Steam</option>
                  <option value="demo">Демо</option>
                </select>
              </label>
            )}
          {achievements && <label className="library-filter">Достижения <select aria-label="Фильтр игр по достижениям" value={achievementFilter} onChange={e => setAchievementFilter(e.target.value)}>
            <option value="any">Любой прогресс</option><option value="with">С достижениями</option><option value="without">Без достижений</option>
            <option value="zero">0%</option><option value="partial">Частичный</option><option value="half">Более 50%</option><option value="near">Более 90%</option><option value="complete">Завершены</option>
          </select></label>}

          {manage && (
            <>
              <label className="library-filter">
                Показывать
                <select
                  aria-label="Показывать"
                  value={visibility}
                  onChange={(e) => setVisibility(e.target.value)}
                >
                  <option value="visible">Обычные</option>
                  <option value="hidden">Скрытые</option>
                </select>
              </label>
              <label className="library-filter">
                Активность
                <select
                  aria-label="Активность"
                  value={activity}
                  onChange={(e) => setActivity(e.target.value)}
                >
                  <option value="any">Любая</option>
                  <option value="never">Без запусков</option>
                  <option value="hour">От 1 часа</option>
                  <option value="month">Играли за 30 дней</option>
                </select>
              </label>
            </>
          )}
        </div>
        <div className="dialog-controls"><button className="secondary" type="button" onClick={clearFilters}>Сбросить фильтры</button>
          <button className="primary" type="button" onClick={() => setAdvanced(false)}>Готово</button></div>
      </EditorDialog>}
      {!collection && manage && !query && (
        <p className="drop-hint">
          Перетащите EXE или ярлык в окно Lumora, чтобы добавить игру.
        </p>
      )}
      <GameGrid
        games={filtered}
        library={library}
        display={display}
        artwork={artwork}
        selectedId={selectedId}
        coverMotion={coverMotion}
        smooth={smooth}
        open={open}
        favorite={favorite}
        actions={actions}
        layout={collection ? "poster" : layout}
        scale={scale}
        achievements={achievements}
      />
      {!filtered.length && (
        <div className="empty">
          <FolderHeart />
          <h3>
            {query
              ? "Ничего не найдено"
              : collection
                ? "В этой коллекции пока нет игр"
                : games.length ? "Нет игр для выбранного фильтра" : "Библиотека пока пуста"}
          </h3>
          {activeFilters.length > 0 && <button className="secondary" onClick={clearFilters}>Очистить фильтры</button>}
          {!games.length && manage && !collection && <button className="secondary" onClick={add}><Plus /> Добавить первую игру</button>}
        </div>
      )}
    </section>
  );
}

function GameGrid({
  games,
  library,
  display,
  artwork,
  selectedId,
  coverMotion,
  smooth,
  open,
  favorite,
  actions,
  layout,
  scale,
  achievements,
}: {
  games: Game[];
  artwork: ArtworkIndex;
  selectedId: string;
  coverMotion: Settings["coverMotion"];
  smooth: boolean;
  open: (g: Game) => void;
  favorite: (g: Game) => void;
  actions: (g: Game, e: MouseEvent) => void;
  layout: string;
  scale: number;
  library: Library;
  display: CardDisplay;
  achievements?: Overview;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const [window, setWindow] = useState({
    cols: 1,
    start: 0,
    end: 40,
    row: 228,
  });
  const virtual = games.length > 60;
  const cardWidth = ((layout === "wide" ? 220 : 168) * scale) / 100;
  const cardHeight =
    layout === "list"
      ? 56
      : ((layout === "wide"
          ? 134
          : Math.max(190, Math.min(320, innerHeight * 0.27))) *
          scale) /
        100;
  useLayoutEffect(() => {
    const node = grid.current;
    const root = node?.closest<HTMLElement>(".page");
    if (!virtual || !node || !root) return;
    const scroller = root;
    const content = node;
    function update() {
      const cols =
        layout === "list"
          ? 1
          : Math.max(
              1,
              Math.floor((content.clientWidth + 18) / (cardWidth + 18)),
            );
      const row =
        (content.querySelector<HTMLElement>("article")?.offsetHeight ||
          cardHeight) + 18;
      const top =
        scroller.getBoundingClientRect().top -
        content.getBoundingClientRect().top;
      const start = Math.max(0, Math.floor(top / row) - 3) * cols;
      const end =
        Math.max(1, Math.ceil((top + scroller.clientHeight) / row) + 3) * cols;
      setWindow((old) =>
        old.cols === cols &&
        old.start === start &&
        old.end === end &&
        old.row === row
          ? old
          : { cols, start, end, row },
      );
    }
    const observer = new ResizeObserver(update);
    observer.observe(scroller);
    scroller.addEventListener("scroll", update, { passive: true });
    update();
    return () => {
      scroller.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [virtual, games.length, cardWidth, cardHeight, layout, display]);
  const animated = smooth && !virtual;
  const first = virtual
    ? Math.min(
        window.start,
        Math.floor(Math.max(0, games.length - 1) / window.cols) * window.cols,
      )
    : 0;
  const last = virtual
    ? Math.max(window.end, first + window.cols)
    : games.length;
  return (
    <div
      className={"library-grid grid-" + layout}
      ref={grid}
      style={
        {
          "--card-width": cardWidth + "px",
          "--card-height":
            layout === "poster"
              ? `clamp(${(190 * scale) / 100}px,${(27 * scale) / 100}vh,${(320 * scale) / 100}px)`
              : cardHeight + "px",
          ...(virtual
            ? {
                gridTemplateColumns: `repeat(${window.cols},minmax(0,1fr))`,
                paddingTop: Math.floor(first / window.cols) * window.row,
                paddingBottom:
                  Math.max(
                    0,
                    Math.ceil(games.length / window.cols) -
                      Math.ceil(last / window.cols),
                  ) * window.row,
              }
            : {}),
        } as CSSProperties
      }
    >
      <AnimatePresence mode="popLayout">
        {games.slice(first, last).map((g, i) => {
          const art = artwork[g.id]?.assets;
          const finished = display.completed && achievements?.preferences.frames && complete(achievements.summaries[g.id]);
          const separate = display.titles === "below" && layout !== "list";
          const caption = <CardCaption game={g} library={library} display={display} achievements={achievements} />;
          const cover =
            layout === "poster"
              ? (art?.grid ?? art?.wide)
              : (art?.wide ?? art?.grid);
          return (
            <motion.article
              key={g.id}
              layout={animated ? "position" : false}
              initial={animated ? { opacity: 0, y: 10, scale: 0.985 } : false}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={animated ? { opacity: 0, scale: 0.98 } : undefined}
              transition={
                animated
                  ? {
                      duration: 0.21,
                      delay: Math.min(i, 7) * 0.022,
                      layout: { duration: 0.24 },
                    }
                  : { duration: 0 }
              }
            >
              <button
                className="poster"
                data-titles={display.titles}
                aria-label={g.title}
                data-pad-game={g.id}
                data-pad-id={"library-" + g.id}
                data-completed={finished}
                onClick={() => open(g)}
                onContextMenu={(e) => actions(g, e)}
              >
                <ArtImage
                  loading="lazy"
                  still={artUrl(cover?.thumbnail)}
                  motion={artUrl(cover?.animation)}
                  fallback={g.hero}
                  animateCover={
                    coverMotion === "visible" ||
                    (coverMotion === "selected" && g.id === selectedId)
                  }
                  alt=""
                />
                {art?.icon && (
                  <img
                    className="art-card-icon"
                    src={artUrl(art.icon.thumbnail)}
                    alt=""
                    onError={(e) => (e.currentTarget.hidden = true)}
                  />
                )}
                {!separate && caption}
                {finished && <img className="ach-cover-mark" src="/brand/symbol.svg" alt="Завершено на 100%" />}
                <ArrowUpRight />
              </button>
              {separate && caption}
              {display.favorite && <button
                className="fav"
                aria-label={"Избранное: " + g.title}
                aria-pressed={g.favorite}
                onClick={() => favorite(g)}
              >
                <Heart fill={g.favorite ? "currentColor" : "none"} />
              </button>}
            </motion.article>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
