import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { CSSProperties, MouseEvent } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  BarChart3,
  BookOpen,
  Check,
  CircleHelp,
  Expand,
  FolderHeart,
  Heart,
  House,
  LibraryBig,
  Maximize2,
  Minus,
  Monitor,
  Search,
  Settings2,
  Square,
  X,
} from "lucide-react";
import { Boot } from "./components/Boot";
import { Home } from "./components/Home";
import { SettingsView } from "./components/SettingsView";
import { Browse } from "./components/Browse";
import {
  demo,
  desktop,
  loadLibrary,
  persist,
  warmArt,
  windowHandle,
  withDeadline,
} from "./lib/platform";
import type { Game, Settings } from "./lib/platform";

const pages = [
  ["home", "Главная", House],
  ["library", "Библиотека", LibraryBig],
  ["collections", "Коллекции", FolderHeart],
  ["stats", "Статистика", BarChart3],
  ["settings", "Настройки", Settings2],
] as const;
type Page = (typeof pages)[number][0];
type Overlay = "art" | "details" | null;
function playStartup() {
  const sound = new Audio("/sound/startup.wav");
  sound.volume = 0.42;
  void sound.play().catch(() => {});
}
export function App() {
  const [data, setData] = useState(demo);
  const [ready, setReady] = useState(false);
  const [boot, setBoot] = useState(!sessionStorage.getItem("lumora.boot"));
  const [skip, setSkip] = useState(false);
  const [error, setError] = useState("");
  const [offline, setOffline] = useState(false);
  const [page, setPage] = useState<Page>("home");
  const [query, setQuery] = useState("");
  const [onlyFav, setOnlyFav] = useState(false);
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(
    null,
  );
  const [badHero, setBadHero] = useState("");
  const slot = useRef<HTMLSpanElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const modal = useRef<HTMLDialogElement>(null);
  const systemReduced = useReducedMotion();
  const game =
    data.games.find((g) => g.id === data.selectedId) ?? data.games[0];
  const settings = data.settings;
  const reduced = Boolean(systemReduced || settings.reducedMotion);
  const smooth = !reduced && settings.transitions;
  const endBoot = useCallback(() => {
    setBoot(false);
    sessionStorage.setItem("lumora.boot", "1");
  }, []);
  useLayoutEffect(() => {
    void windowHandle?.show().catch((e) => setError(String(e)));
  }, []);
  useEffect(() => {
    let active = true;
    async function initialize() {
      try {
        const state = await withDeadline(loadLibrary(), 7000);
        if (!state.games.length) throw new Error("Библиотека пуста");
        if (!active) return;
        setData(state);
        const initial =
          state.games.find((g) => g.id === state.selectedId) ?? state.games[0];
        if (
          !sessionStorage.getItem("lumora.boot") &&
          state.settings.startupSound
        )
          playStartup();
        await withDeadline(
          warmArt([initial.hero, ...state.games.map((g) => g.cover)]),
          2200,
        ).catch(() => {});
      } catch (e) {
        if (active) {
          setOffline(true);
          setError(
            "Не удалось загрузить библиотеку. Доступен просмотр демо без сохранения. " +
              String(e),
          );
        }
      } finally {
        if (active) setReady(true);
      }
    }
    void initialize();
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (overlay && !modal.current?.open) modal.current?.showModal();
    if (!overlay && modal.current?.open) modal.current?.close();
  }, [overlay]);
  const warn = (e: unknown) =>
    setError("Не удалось сохранить изменение. " + String(e));
  function save(edit: Parameters<typeof persist>[0]) {
    if (!offline) void persist(edit).catch(warn);
  }
  function select(id: string) {
    if (id === data.selectedId) return;
    setData((d) => ({ ...d, selectedId: id }));
    save({ kind: "select", id });
  }
  function favorite(g: Game) {
    const value = !g.favorite;
    setData((d) => ({
      ...d,
      games: d.games.map((x) =>
        x.id === g.id ? { ...x, favorite: value } : x,
      ),
    }));
    save({ kind: "favorite", id: g.id, favorite: value });
    setMenu(null);
  }
  function changeSettings(next: Settings) {
    setData((d) => ({ ...d, settings: next }));
    save({ kind: "settings", settings: next });
  }
  function navigate(next: Page) {
    setPage(next);
    setQuery("");
    setOnlyFav(false);
    setMenu(null);
  }
  function context(g: Game, e: MouseEvent) {
    e.preventDefault();
    select(g.id);
    setMenu({
      id: g.id,
      x: Math.max(6, Math.min(e.clientX, innerWidth - 248)),
      y: Math.max(6, Math.min(e.clientY, innerHeight - 150)),
    });
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (boot) {
        if (ready && ["Escape", "Enter", " "].includes(e.key)) {
          e.preventDefault();
          setSkip(true);
        }
        return;
      }
      if (e.key === "Escape") {
        setMenu(null);
        if (!overlay) {
          setQuery("");
          search.current?.blur();
        }
        return;
      }
      if (overlay) return;
      if (e.ctrlKey && e.code === "KeyF") {
        e.preventDefault();
        setPage("library");
        search.current?.focus();
        return;
      }
      if (
        (e.target as HTMLElement)?.matches("input,textarea,select") ||
        menu ||
        page !== "home"
      )
        return;
      const delta = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
      if (delta) {
        e.preventDefault();
        const i = data.games.indexOf(game);
        select(
          data.games[(i + delta + data.games.length) % data.games.length].id,
        );
      }
      if (e.key === "Enter" && !(e.target as HTMLElement)?.closest("button"))
        setOverlay("details");
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const full = async () => {
    try {
      if (windowHandle)
        await windowHandle.setFullscreen(!(await windowHandle.isFullscreen()));
      else if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch (e) {
      setError(String(e));
    }
  };
  const currentMenu = data.games.find((g) => g.id === menu?.id);
  return (
    <div
      className={
        "app " +
        (settings.glass ? "glass " : "") +
        (smooth ? "animated" : "still")
      }
      style={
        {
          "--accent": settings.adaptiveColors ? game.accent : "#c4b5fd",
          "--scale": settings.uiScale / 100,
        } as CSSProperties
      }
    >
      <div className="backdrop" aria-hidden="true">
        <AnimatePresence initial={false}>
          {page === "home" && badHero !== game.hero && (
            <motion.img
              key={game.hero}
              src={game.hero}
              alt=""
              onError={() => setBadHero(game.hero)}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: smooth ? 0.42 : 0 }}
            />
          )}
        </AnimatePresence>
      </div>
      <div className="scrim" />
      <header className="top" data-tauri-drag-region>
        <button
          className="brand"
          aria-label="Lumora — главная"
          onClick={() => navigate("home")}
        >
          <span ref={slot} className="logo-slot">
            {!boot && <img src="/brand/symbol.svg" alt="" />}
          </span>
          <img className="brand-word" src="/brand/wordmark.svg" alt="Lumora" />
        </button>
        <nav aria-label="Разделы">
          {pages.map(([id, label, Icon]) => (
            <button
              key={id}
              className={id === page ? "active" : ""}
              aria-current={id === page ? "page" : undefined}
              onClick={() => navigate(id)}
              title={label}
            >
              <Icon />
              <span>{label}</span>
            </button>
          ))}
        </nav>
        <div className="toolbar">
          <label className="search">
            <Search />
            <input
              ref={search}
              aria-label="Поиск игр"
              placeholder="Поиск игр"
              value={query}
              onFocus={() => setPage("library")}
              onChange={(e) => {
                setOnlyFav(false);
                setQuery(e.target.value);
              }}
            />
            <kbd>Ctrl F</kbd>
          </label>
          <button
            className="icon"
            aria-label="Полный экран"
            onClick={() => void full()}
          >
            <Maximize2 />
          </button>
        </div>
        {desktop && (
          <div className="window-controls">
            <button
              aria-label="Свернуть"
              onClick={() => void windowHandle?.minimize()}
            >
              <Minus />
            </button>
            <button
              aria-label="Развернуть"
              onClick={() => void windowHandle?.toggleMaximize()}
            >
              <Square />
            </button>
            <button
              aria-label="Закрыть Lumora"
              onClick={() => void windowHandle?.close()}
            >
              <X />
            </button>
          </div>
        )}
      </header>
      {page === "home" ? (
        <Home
          games={data.games}
          game={game}
          widgets={settings.showWidgets}
          smooth={smooth}
          select={select}
          menu={context}
          panorama={() => setOverlay("art")}
          details={() => setOverlay("details")}
          favorites={() => navigate("collections")}
        />
      ) : page === "settings" ? (
        <SettingsView
          settings={settings}
          change={changeSettings}
          replay={() => {
            setSkip(false);
            setBoot(true);
            if (settings.startupSound) playStartup();
          }}
        />
      ) : (
        <Browse
          section={page}
          games={data.games}
          query={query}
          favoritesOnly={onlyFav}
          setFavoritesOnly={setOnlyFav}
          open={(g) => {
            select(g.id);
            navigate("home");
          }}
          favorite={favorite}
        />
      )}
      {menu && currentMenu && (
        <>
          <button
            className="menu-dismiss"
            aria-label="Закрыть меню"
            onClick={() => setMenu(null)}
          />
          <div className="action-menu" style={{ left: menu.x, top: menu.y }}>
            <button autoFocus onClick={() => favorite(currentMenu)}>
              {currentMenu.favorite ? <Check /> : <Heart />}
              {currentMenu.favorite ? "Убрать из избранного" : "В избранное"}
            </button>
            <button
              onClick={() => {
                setMenu(null);
                setOverlay("art");
              }}
            >
              <Expand /> Открыть панораму
            </button>
            <button
              onClick={() => {
                setMenu(null);
                setOverlay("details");
              }}
            >
              <BookOpen /> Об игре и запуске
            </button>
          </div>
        </>
      )}
      <dialog
        ref={modal}
        className={overlay === "art" ? "panorama" : "info-dialog"}
        onCancel={() => setOverlay(null)}
        onClose={() => setOverlay(null)}
      >
        {overlay && (
          <>
            <button
              className="dialog-close icon"
              aria-label="Закрыть просмотр"
              onClick={() => setOverlay(null)}
            >
              <X />
            </button>
            {overlay === "art" ? (
              <>
                <img src={game.hero} alt={game.subtitle} />
                <div className="art-caption">
                  <small>{game.title}</small>
                  <h2>{game.subtitle}</h2>
                </div>
              </>
            ) : (
              <>
                <p className="eyebrow">
                  <Monitor /> Демо-игра
                </p>
                <h2>{game.title}</h2>
                <p>{game.description}</p>
                <p>У этой демонстрационной игры нет исполняемого файла.</p>
                <button className="secondary" onClick={() => setOverlay("art")}>
                  <Expand /> Посмотреть панораму
                </button>
              </>
            )}
          </>
        )}
      </dialog>
      {error && (
        <div className="notice" role="alert">
          <CircleHelp />
          <span>{error}</span>
          <button onClick={() => setError("")} aria-label="Закрыть сообщение">
            <X />
          </button>
        </div>
      )}
      {boot && (
        <>
          <Boot
            slot={slot}
            mode={reduced ? "off" : settings.startup}
            ready={ready}
            skip={skip}
            onDone={endBoot}
          />
          {ready && (
            <button className="skip" onClick={() => setSkip(true)}>
              Пропустить <kbd>Esc</kbd>
            </button>
          )}
        </>
      )}
    </div>
  );
}
