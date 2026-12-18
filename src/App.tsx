import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { CSSProperties, MouseEvent } from "react";
import {
  BarChart3,
  Check,
  CircleHelp,
  Clock3,
  Expand,
  Eye,
  EyeOff,
  FolderHeart,
  Gamepad2,
  Heart,
  House,
  Images,
  LibraryBig,
  Maximize2,
  Minus,
  Monitor,
  Pencil,
  Pin,
  Play,
  Plus,
  Trash2,
  Trophy,
  Search,
  Settings2,
  Square,
  X,
} from "lucide-react";
import { Boot } from "./components/Boot";
import { Home, HomeSlots } from "./components/Home";
import { GamepadEditor, GamepadHints, keyboardCommands } from "./components/GamepadUI";
import type { PadEdit } from "./components/GamepadUI";
import { canType, focusPad, movePad, padScope, setControlValue, usePadFocus, usePadInput } from "./lib/gamepad";
import type { PadCommand } from "./lib/gamepad";
import { GameBackdrop } from "./components/GameBackdrop";
import { GameAppearanceSettings } from "./components/GameAppearanceSettings";
import { paletteKey, usePalette } from "./lib/appearance";
import type { GameAppearance } from "./lib/appearance";
import { audio } from "./lib/audio";
import type { AudioConfig } from "./lib/audio";
import type { AssignCallback } from "./lib/soundtrack";
import { BasicSettings, searchShortcutLabels, SettingsView, useWindowsStartup } from "./components/SettingsView";
import type { SettingsCategory, SettingsScreen } from "./components/SettingsView";
import { AppearancePreview, LaunchPreview } from "./components/SettingsPreviews";
import { VisualSettings } from "./components/VisualSettings";
import { loadWallpaper } from "./lib/visual";
import type { LaunchPreviewMode } from "./components/SettingsPreviews";
import { settingsPreferences } from "./lib/settings";
import type { PreferenceDefaults } from "./lib/settings";
import { AboutLumora, UpdateInstalling, UpdateNotice } from "./components/UpdateView";
import { updateStartup, useLumoraUpdate } from "./lib/update";
import { Browse } from "./components/Browse";
import { attributes, styling, useScene } from "./atmosphere/Scene";
import { AtmosphereEntry, AtmosphereSettings } from "./atmosphere/Editor";
import { SteamImport, SteamImportSettings, useSteamImport } from "./components/SteamImport";
import { ArtworkStudio } from "./components/ArtworkStudio";
import { ArtworkSettings } from "./components/ArtworkSettings";
import { ArtImage } from "./components/ArtImage";
import { AchievementSettings, SteamSettings } from "./components/AchievementSettings";
import { AchievementPanel } from "./components/AchievementPanel";
import { AchievementToast, AchievementWidget } from "./components/AchievementWidgets";
import { LaunchSettings, LaunchView, SessionRecap } from "./components/LaunchView";
import { GlassRefraction, GlassSettings } from "./components/GlassSettings";
import { glassProperties, useGlassLight, useGlassPointer } from "./lib/glass";
import { gameLaunch, launchMillis } from "./lib/gameLaunch";
import { useGameLaunch } from "./lib/useGameLaunch";
import { achievements } from "./lib/achievements";
import type { Award, Overview } from "./lib/achievements";
import { artKeyStatus, artUrl, videoUrl } from "./lib/artwork";
import type { ArtworkIndex } from "./lib/artwork";
import {
  blankGame,
  CollectionEditor,
  EditorDialog,
  GameEditor,
  PlaytimeEditor,
} from "./components/LibraryEditor";
import {
  changeLibrary,
  defaults,
  demo,
  desktop,
  flushSettings,
  loadLibrary,
  onLibraryChange,
  pickPath,
  persist,
  readGameFile,
  transferLibrary,
  warmArt,
  windowHandle,
  withDeadline,
} from "./lib/platform";
import type { Collection, Game, GameInput, Settings } from "./lib/platform";

const pages = [
  ["home", "Главная", House],
  ["library", "Библиотека", LibraryBig],
  ["collections", "Коллекции", FolderHeart],
  ["stats", "Статистика", BarChart3],
  ["settings", "Настройки", Settings2],
] as const;
type Page = (typeof pages)[number][0];
type Overlay = "art" | "details" | null;
const motionPreference = "(prefers-reduced-motion: reduce)";
const compareTitles = new Intl.Collator("ru", { numeric: true, sensitivity: "base" }).compare;
const MusicSettings = lazy(() => import("./components/MusicSettings").then(module => ({ default: module.MusicSettings })));
const StatsView = lazy(() => import("./components/StatsView").then(module => ({ default: module.StatsView })));
const GameMusic = lazy(() => import("./components/MusicSettings").then(module => ({ default: module.GameMusic })));
function playStartup() {
  if (desktop) {
    void audio.cue("startup").catch(() => {});
    return;
  }
  const sound = new Audio("/sound/startup.wav");
  sound.volume = 0.42;
  void sound.play().catch(() => {});
}
export function App() {
  const [playtimeGame, setPlaytimeGame] = useState<Game | null>(null);
  const [data, setData] = useState(demo);
  const [ready, setReady] = useState(false);
  const [boot, setBoot] = useState(!sessionStorage.getItem("lumora.boot"));
  const [skip, setSkip] = useState(false);
  const [error, setError] = useState("");
  const [offline, setOffline] = useState(false);
  const [page, setPage] = useState<Page>("home");
  const [wallpaper, setWallpaper] = useState<string>();
  const scrollbar = useRef<{ target: HTMLElement; timer: number }>(undefined);
  useEffect(() => {
    let active = true;
    void loadWallpaper().then(image => {
      if (active) setWallpaper(current => current ?? image);
    }).catch(() => {});
    return () => {
      active = false;
      if (scrollbar.current) window.clearTimeout(scrollbar.current.timer);
    };
  }, []);
  const [tv, setTv] = useState(false);
  const [padEdit, setPadEdit] = useState<PadEdit>();
  const modeButton = useRef<HTMLButtonElement>(null);
  const modeChanging = useRef(false);
  const previousFullscreen = useRef(false);
  const [query, setQuery] = useState("");
  const [onlyFav, setOnlyFav] = useState(false);
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(
    null,
  );
  const [foreground, setForeground] = useState(() => !document.hidden);
  const [musicWindowCovered, setMusicWindowCovered] = useState(false);
  const [editor, setEditor] = useState<{ id?: string; game: GameInput } | null>(
    null,
  );
  const [collectionEditor, setCollectionEditor] = useState<{
    collection: Collection | null;
  } | null>(null);
  const [confirm, setConfirm] = useState<{
    title: string;
    message: string;
    run: () => Promise<void>;
  } | null>(null);
  const [feedback, setFeedback] = useState("");
  const [activityRevision, setActivityRevision] = useState(0);
  const [externalLaunch, setExternalLaunch] = useState(false);
  const [artId, setArtId] = useState<string | null>(null);
  const [hasArtKey, setHasArtKey] = useState(false);
  const [sound, setSound] = useState<AudioConfig>();
  const [achievementId, setAchievementId] = useState<string | null>(null);
  const [achievementOverview, setAchievementOverview] = useState<Overview>();
  const [achievementRevision, setAchievementRevision] = useState(0);
  const [awards, setAwards] = useState<Award[][]>([]);
  const dismissAward = useCallback(() => setAwards(queue => queue.slice(1)), []);
  const canManage = desktop && !offline && ready;
  const steamImport = useSteamImport(canManage, setData);
  const slot = useRef<HTMLSpanElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const settingsScreen = useRef<SettingsScreen>(null);
  const [preferenceDefaults, setPreferenceDefaults] = useState<PreferenceDefaults>();
  const [resetRevision, setResetRevision] = useState(0);
  const [launchPreview, setLaunchPreview] = useState<LaunchPreviewMode>();
  useEffect(() => {
    if (!canManage || page !== "settings" || preferenceDefaults) return;
    let active = true;
    void settingsPreferences.defaults().then(value => { if (active && value) setPreferenceDefaults(value); }).catch(() => {});
    return () => { active = false; };
  }, [canManage, page, preferenceDefaults]);
  const modal = useRef<HTMLDialogElement>(null);
  const [systemReduced, setSystemReduced] = useState(() => matchMedia(motionPreference).matches);
  useEffect(() => {
    const query = matchMedia(motionPreference);
    const change = (event: MediaQueryListEvent) => setSystemReduced(event.matches);
    setSystemReduced(query.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);
  const pinned = new Set(data.library.pinned);
  const hidden = new Set(data.library.hidden);
  const launchedAt = (id: string) => data.library.lastLaunched?.[id] ?? data.library.totals[id]?.lastPlayed ?? "";
  const homeGames = data.games
    .filter((g) => !hidden.has(g.id))
    .sort((a, b) => {
      const pinnedFirst = Number(pinned.has(b.id)) - Number(pinned.has(a.id));
      if (pinnedFirst) return pinnedFirst;
      if (data.settings.homeSort === "alphabetical") return compareTitles(a.title, b.title);
      if (data.settings.homeSort === "recent") return launchedAt(b.id).localeCompare(launchedAt(a.id));
      return 0;
    });
  const visibleGames = page === "home" ? homeGames : data.games;
  const game =
    visibleGames.find((g) => g.id === data.selectedId) ??
    visibleGames[0] ??
    demo().games[0];
  const artworkGame = data.games.find((g) => g.id === artId);
  const achievementGame = data.games.find((g) => g.id === achievementId);
  const shownAchievements = achievementOverview?.preferences.enabled ? achievementOverview : undefined;
  const gameAchievements = shownAchievements?.summaries[game.id];
  const openAchievements = (id: string) => {
    setOverlay(null);
    setAchievementId(id);
  };
  const media = data.artwork[game.id]?.assets;
  const appearance = data.appearance?.[game.id];
  const options = appearance?.options ?? {};
  const customHero = artUrl(media?.hero?.file);
  const hero = customHero ?? game.hero;
  const showHero = page === "home" && homeGames.length > 0;
  const active = new Set(
    data.library.sessions
      .filter((s) => s.status === "active")
      .map((s) => s.gameId),
  );
  const gameRunning = data.library.sessions.some(session =>
    session.gameId === game.id && session.status === "active" && session.seen !== false);
  const settings = data.settings;
  const latestSettings = useRef(settings);
  latestSettings.current = settings;
  const reduced = Boolean(systemReduced || settings.reducedMotion);
  const smooth = !reduced && settings.transitions;
  const refreshActivity = useCallback(async () => {
    setActivityRevision(value => value + 1);
    try {
      const updated = await loadLibrary();
      setData((previous) => ({
        ...previous,
        library: {
          ...previous.library,
          sessions: updated.library.sessions,
          sessionCount: updated.library.sessionCount,
          totalSeconds: updated.library.totalSeconds,
          totals: updated.library.totals,
          lastLaunched: updated.library.lastLaunched,
        },
      }));
    } catch (e) {
      setError(String(e));
    }
  }, []);
  const lifecycle = useGameLaunch({
    enabled: canManage, foreground, boot, page, selected: game.id, smooth,
    obstructed: Boolean(overlay || steamImport.open || editor || playtimeGame || collectionEditor || confirm || artId || achievementId || padEdit),
    preferences: settings.gameLaunch, activityRevision, achievementRevision,
    refresh: refreshActivity, setExternalLaunch, error: setError,
  });
  const launchId = lifecycle.waiting ? lifecycle.operation?.game.id : undefined;
  const gameInProgress = lifecycle.phase === "running" || lifecycle.phase === "returning";
  const holdLaunch = lifecycle.waiting || gameInProgress && !lifecycle.sceneDismissed && lifecycle.mode !== "off";
  const scene = lifecycle.exit?.stage ?? (holdLaunch && lifecycle.mode !== "off" ? "enter" : undefined);
  const sceneGame = scene === "enter" ? lifecycle.operation?.game : game;
  const sharedLogo = Boolean(sceneGame?.id === game.id && showHero);
  const sceneMedia = sceneGame ? data.artwork[sceneGame.id]?.assets : undefined;
  const recapGame = data.games.find(g => g.id === lifecycle.recap?.gameId);
  const recapMedia = recapGame ? data.artwork[recapGame.id]?.assets : undefined;
  const sceneMode = lifecycle.exit?.mode ?? lifecycle.mode;
  const coverMotion = reduced || scene ? "off" : settings.coverMotion;
  const audioGame = showHero ? game.id : null;
  const runningGame = Boolean(holdLaunch || gameInProgress || lifecycle.exit || active.size || externalLaunch);
  const update = useLumoraUpdate({ page, gamepad: tv }, runningGame, ready && !boot);
  const [focusUpdate, setFocusUpdate] = useState(false);
  const loadAudio = useCallback(() => {
    void audio.config().then(value => {
      if (value?.settings && value?.playlist) setSound(value);
    }).catch(() => {});
  }, []);
  useEffect(() => {
    if (canManage) loadAudio();
  }, [canManage, loadAudio]);
  const checkMusicWindow = Boolean(windowHandle && canManage && foreground && sound?.settings.pauseMinimized);
  useEffect(() => {
    if (!checkMusicWindow) return;
    let stopped = false;
    let timer = 0;
    async function check() {
      const covered = await audio.windowCovered().catch(() => false);
      if (stopped) return;
      setMusicWindowCovered(covered);
      timer = window.setTimeout(check, 500);
    }
    void check();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [checkMusicWindow]);
  const covered = checkMusicWindow && musicWindowCovered;
  useEffect(() => {
    if (!canManage || !sound) return;
    const timer = window.setTimeout(() => {
      void audio.scene(audioGame, !foreground, covered, runningGame, boot).catch(() => {});
    }, !foreground || covered || runningGame || boot ? 0 : 240);
    return () => window.clearTimeout(timer);
  }, [audioGame, appearance?.music, boot, canManage, covered, foreground, runningGame, sound]);
  useEffect(() => {
    if (!externalLaunch) return;
    let left = !document.hasFocus();
    const leave = () => { left = true; };
    const resume = () => { if (left) setExternalLaunch(false); };
    const visibility = () => {
      if (document.hidden) leave();
      else if (document.hasFocus()) resume();
    };
    const timeout = window.setTimeout(() => {
      if (!left && document.hasFocus()) setExternalLaunch(false);
    }, 4000);
    window.addEventListener("blur", leave);
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener("blur", leave);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [externalLaunch]);
  const glass = settings.glassMaterials;
  const glassForeground = foreground && !scene;
  const optics = settings.glass && glassForeground && glass.quality === "advanced" && glass.refraction > 0;
  const glassLight = useGlassLight(root, hero, settings.glass && glassForeground && showHero && (glass.contrast || glass.brightDimming),
    options.backgroundX ?? undefined, options.backgroundY ?? undefined, options.zoom ?? undefined);
  const glassStyle = glassProperties(glass, glassLight);
  const atmosphere = useScene(showHero && !artId && !boot ? game.id : "", appearance?.atmosphere,
    settings, smooth, foreground, runningGame || !!scene || lifecycle.waiting);
  useGlassPointer(root, settings.glass && glassForeground && smooth && glass.pointer && glass.quality !== "lite");
  const derivedAccent = usePalette(game.id, paletteKey(media),
    canManage && foreground && (showHero || page === "settings") && settings.adaptiveColors && !options.accent);
  const accent = showHero
    ? options.accent ?? (settings.adaptiveColors ? derivedAccent ?? game.accent : "#c4b5fd")
    : "#c4b5fd";
  useEffect(() => {
    let active = true;
    let request = 0;
    function update() {
      const version = ++request;
      if (document.hidden) {
        setForeground(false);
      } else if (windowHandle) {
        void windowHandle.isMinimized().then(minimized => {
          if (active && version === request) setForeground(!minimized && !document.hidden);
        }).catch(() => {
          if (active && version === request) setForeground(!document.hidden);
        });
      } else {
        setForeground(true);
      }
    }
    let check: number;
    function checkWindow() {
      window.clearTimeout(check);
      check = window.setTimeout(update, 100);
    }
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", update);
    window.addEventListener("blur", checkWindow);
    const stop = windowHandle?.onResized(checkWindow);
    const stopFocus = windowHandle?.onFocusChanged(event => {
      if (event.payload) update();
      checkWindow();
    });
    return () => {
      active = false;
      window.clearTimeout(check);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", checkWindow);
      void stop?.then(unlisten => unlisten()).catch(() => {});
      void stopFocus?.then(unlisten => unlisten()).catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (foreground || !windowHandle) return;
    const desktopWindow = windowHandle;
    let active = true;
    const check = window.setInterval(() => {
      if (document.hidden) return;
      void desktopWindow.isMinimized().then(minimized => {
        if (active && !minimized && !document.hidden) setForeground(true);
      }).catch(() => {});
    }, 650);
    return () => {
      active = false;
      window.clearInterval(check);
    };
  }, [foreground]);
  const changeArtwork = (artwork: ArtworkIndex) => {
    if (artId && artwork[artId]?.matchId !== data.artwork[artId]?.matchId) {
      void achievements.infer(artId).catch(() => {});
    }
    setData((current) => ({ ...current, artwork }));
  };
  const changeAppearance = (id: string, value: Partial<GameAppearance>) => {
    setData(current => ({
      ...current,
      appearance: { ...current.appearance, [id]: { ...(current.appearance[id] ?? { options: {} }), ...value } },
    }));
  };
  const musicAssigned: AssignCallback = (id, result) => {
    if (id && result.appearance) changeAppearance(id, { music: result.appearance.music });
    if (result.config) setSound(result.config);
  };
  const loadAchievements = useCallback(() => {
    void achievements.overview().then(setAchievementOverview).catch(() => {});
  }, []);
  useEffect(() => {
    if (!canManage) return;
    const stop = achievements.onChange(update => {
      loadAchievements();
      setAchievementRevision(value => value + 1);
      if (update.awards.length) setAwards(queue => [...queue.slice(0, 7), update.awards]);
    });
    loadAchievements();
    return () => { void stop.then(fn => fn()).catch(() => {}); };
  }, [canManage, loadAchievements]);
  useEffect(() => {
    if (!shownAchievements || !canManage || !data.selectedId) return;
    void achievements.infer(data.selectedId).catch(() => {});
  }, [Boolean(shownAchievements), canManage, data.selectedId]);
  useEffect(() => {
    if (!canManage) return;
    let active = true;
    void artKeyStatus()
      .then((hasKey) => {
        if (active) setHasArtKey(hasKey);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [canManage]);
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
        const updated = await updateStartup();
        const state = await withDeadline(loadLibrary(), 7000);
        if (!active) return;
        setData(state);
        if (updated) {
          setPage(updated.resume.page);
          if (updated.resume.gamepad) await toggleGamepad();
          await update.confirmStartup(updated);
        }
        const initial =
          state.games.find((g) => g.id === state.selectedId) ?? state.games[0];
        const recovering = desktop && state.settings.gameLaunch.showRecaps &&
          await withDeadline(gameLaunch.pending(), 900).then(ids => ids?.length > 0).catch(() => false);
        if (!active) return;
        if (recovering) endBoot();
        if (
          !recovering &&
          !sessionStorage.getItem("lumora.boot") &&
          state.settings.startupSound
        )
          playStartup();
        await withDeadline(
          warmArt(
            initial
              ? [
                  artUrl(state.artwork[initial.id]?.assets?.hero?.file) ??
                    initial.hero,
                  ...state.games
                    .slice(0, 12)
                    .map(
                      (g) =>
                        artUrl(state.artwork[g.id]?.assets?.wide?.thumbnail) ??
                        g.cover,
                    ),
                ]
              : [],
          ),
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
  }, [endBoot]);
  useEffect(() => {
    if (!canManage) return;
    const stop = onLibraryChange(() => void refreshActivity());
    return () => {
      void stop.then((fn) => fn()).catch(() => {});
    };
  }, [canManage, refreshActivity]);
  useEffect(() => {
    if (!canManage || !windowHandle) return;
    let disposed = false;
    const stop = windowHandle.onDragDropEvent(({ payload }) => {
      if (!disposed && payload.type === "drop") {
        const path = payload.paths.find((p) => /\.(exe|lnk|url)$/i.test(p));
        if (!path) {
          setError("Перетащите файл EXE, LNK или URL.");
          return;
        }
        void readGameFile(path)
          .then((game) => {
            if (!disposed) {
              setPage("library");
              setOverlay(null);
              setEditor({ game });
            }
          })
          .catch((e) => setError(String(e)));
      }
    });
    void stop.catch((e) => setError(String(e)));
    return () => {
      disposed = true;
      void stop.then((fn) => fn()).catch(() => {});
    };
  }, [canManage]);
  useEffect(() => {
    if (overlay && !modal.current?.open) modal.current?.showModal();
    if (!overlay && modal.current?.open) modal.current?.close();
  }, [overlay]);
  const warn = (e: unknown) =>
    setError("Не удалось сохранить изменение. " + String(e));
  const startup = useWindowsStartup(warn, page === "settings" && canManage);

  async function resetSettings(scope: SettingsCategory | "all") {
    if (scope === "about" || scope === "all") await update.resetPreferences();
    if (scope === "all" || scope === "general") {
      if (canManage && startup.startup !== false) await startup.set(false);
    }
    if (canManage && (scope === "all" || scope === "music" || scope === "achievements")) {
      await flushSettings();
      const config = await settingsPreferences.reset(scope);
      if (scope === "all") setData(current => ({ ...current, settings: defaults }));
      if (config) {
        setSound(config);
        setResetRevision(value => value + 1);
      }
      if (scope !== "music") loadAchievements();
      return;
    }
    const fields: Partial<Record<SettingsCategory, (keyof Settings)[]>> = {
      general: ["homeSort", "gamepadShortcut", "searchShortcut"],
      appearance: [
        "adaptiveColors", "liveBackgrounds", "parallax", "visual", "uiScale", "showWidgets",
        "glass", "glassMaterials", "startup", "startupSound", "coverMotion", "transitions", "reducedMotion", "atmosphere",
      ],
      launch: ["gameLaunch"],
    };
    const keys = scope === "all" ? Object.keys(defaults) : fields[scope] ?? [];
    if (!keys.length) return;
    const next = { ...settings, ...Object.fromEntries(keys.map(key => [key, defaults[key as keyof Settings]])) };
    if (!offline) await persist({ kind: "settings", settings: next });
    setData(current => ({ ...current, settings: next }));
  }

  function playLaunchCue(cue: LaunchPreviewMode) {
    if (!canManage) return;
    const launch = cue === "gameLaunch";
    const level = launch ? settings.gameLaunch.launchVolume : settings.gameLaunch.returnVolume;
    const timeline = launch ? launchMillis[settings.gameLaunch.mode] || launchMillis.fast : undefined;
    void audio.cue(cue, level, timeline).catch(() => {});
  }

  function previewLaunch(cue: LaunchPreviewMode) {
    setLaunchPreview(cue);
    if (cue === "gameLaunch" ? settings.gameLaunch.launchSound : settings.gameLaunch.returnSound) playLaunchCue(cue);
  }
  async function launch(g: Game) {
    if (!canManage || !data.library.entries[g.id]) {
      setOverlay("details");
      return;
    }
    if (lifecycle.waiting || active.has(g.id)) return;
    setOverlay(null);
    setMenu(null);
    setFeedback("");
    await lifecycle.begin(g, data.appearance[g.id]?.options.launchMode);
  }
  async function pickGame() {
    const path = await pickPath("game");
    return path ? readGameFile(path) : null;
  }
  async function transfer(restore: boolean) {
    const updated = await transferLibrary(restore);
    if (updated) {
      if (restore) {
        setData(updated);
        loadAudio();
        loadAchievements();
        setAchievementRevision(value => value + 1);
      }
      setFeedback(
        restore
          ? "Библиотека восстановлена из копии."
          : "Копия библиотеки сохранена.",
      );
    }
  }
  function save(edit: Parameters<typeof persist>[0]) {
    if (!offline) void persist(edit).catch(warn);
  }
  function select(id: string, sound = true) {
    if (id === data.selectedId) return;
    if (sound && canManage && foreground) void audio.cue("select").catch(() => {});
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
    latestSettings.current = next;
    setData((d) => ({ ...d, settings: next }));
    save({ kind: "settings", settings: next });
  }
  function navigate(next: Page) {
    setFocusUpdate(false);
    if (next !== page && canManage && foreground) void audio.cue("page").catch(() => {});
    setPage(next);
    setQuery("");
    setOnlyFav(false);
    setMenu(null);
  }
  function openContext(g: Game, x: number, y: number) {
    select(g.id, false);
    if (canManage && foreground) void audio.cue("menu").catch(() => {});
    setMenu({
      id: g.id,
      x: Math.max(6, Math.min(x, innerWidth - 248)),
      y: Math.max(
        6,
        Math.min(y, innerHeight - (canManage ? 380 : 150)),
      ),
    });
  }
  function context(g: Game, e: MouseEvent) {
    e.preventDefault();
    openContext(g, e.clientX, e.clientY);
  }

  async function toggleGamepad() {
    if (modeChanging.current) return;
    modeChanging.current = true;
    try {
      if (!tv) {
        previousFullscreen.current = Boolean(windowHandle ? await windowHandle.isFullscreen() : document.fullscreenElement);
        if (!previousFullscreen.current) {
          if (windowHandle) await windowHandle.setFullscreen(true);
          else await document.documentElement.requestFullscreen().catch(() => {});
        }
        setTv(true);
      } else {
        if (windowHandle && !previousFullscreen.current) await windowHandle.setFullscreen(false);
        else if (!windowHandle && !previousFullscreen.current && document.fullscreenElement) await document.exitFullscreen();
        setTv(false);
        setPadEdit(undefined);
        requestAnimationFrame(() => {
          if (!root.current?.querySelector("dialog[open]")) modeButton.current?.focus({ preventScroll: true });
        });
      }
    } catch (problem) {
      setError(String(problem));
    } finally {
      modeChanging.current = false;
    }
  }

  function returnToHome() {
    lifecycle.dismissScene();
    navigate("home");
  }

  function padCommand(command: PadCommand) {
    if (!ready) return;
    if (boot) {
      if (command === "accept" || command === "back") setSkip(true);
      return;
    }
    const host = root.current;
    if (!host) return;
    const scope = padScope(host);
    if (command === "mode" && !holdLaunch && (scope === host || host.querySelector(".soundtrack-browser[open]"))) {
      void toggleGamepad();
      return;
    }
    if (!tv) return;
    if (lifecycle.waiting && command === "back") {
      void lifecycle.cancel();
      return;
    }
    if (holdLaunch && !lifecycle.waiting) {
      if (lifecycle.phase === "running" && (command === "back" || command === "accept")) returnToHome();
      return;
    }
    const target = document.activeElement;
    if (command === "up" || command === "down" || command === "left" || command === "right") {
      movePad(host, command, smooth);
      return;
    }
    if (command === "back") {
      if (scope instanceof HTMLDialogElement) {
        if (typeof scope.requestClose === "function") scope.requestClose();
        else if (scope.dispatchEvent(new Event("cancel", { cancelable: true }))) scope.close();
      } else if (menu) setMenu(null);
      else if (lifecycle.recap) lifecycle.dismissRecap();
      else if (scope.matches(".launch-notice")) lifecycle.clearStatus();
      else if (query) setQuery("");
      else if (page === "settings" && settingsScreen.current?.back()) return;
      else if (page !== "home") navigate("home");
      else void toggleGamepad();
      return;
    }
    if (command === "accept") {
      if (!(target instanceof HTMLElement) || !scope.contains(target) || target.matches(":disabled")) return;
      if (target.matches("[data-pad-keyboard-draft]")) scope.querySelector<HTMLElement>("[data-pad-accept]")?.click();
      else if (target instanceof HTMLSelectElement || (canType(target) && !target.readOnly)) setPadEdit(target);
      else if (target.matches(".tile[data-pad-game]") && page === "home") {
        const chosen = data.games.find(g => g.id === target.dataset.padGame);
        if (chosen) void launch(chosen);
      } else target.click();
      return;
    }
    if (scope !== host) return;
    if (command === "search") {
      if (page === "settings") {
        const field = host.querySelector<HTMLInputElement>("#settings-search");
        if (field) { focusPad(field); setPadEdit(field); }
        return;
      }
      if (page !== "library") navigate("library");
      const input = search.current;
      if (input) requestAnimationFrame(() => { focusPad(input); setPadEdit(input); });
    } else if (command === "actions") {
      const id = target instanceof HTMLElement ? target.dataset.padGame : undefined;
      const subject = id ? data.games.find(g => g.id === id) : page === "home" && homeGames.length ? game : undefined;
      if (subject) openContext(subject, innerWidth / 2, innerHeight / 2);
    } else if (command === "previous" || command === "next") {
      const offset = command === "previous" ? -1 : 1;
      navigate(pages[(pages.findIndex(([id]) => id === page) + pages.length + offset) % pages.length][0]);
    }
  }

  const padStyle = usePadInput(foreground, padCommand);
  const padScopeOpen = usePadFocus(root, tv && !boot, page);

  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.key === settings.gamepadShortcut.toUpperCase() && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && ready && !e.repeat) {
        e.preventDefault();
        padCommand("mode");
        return;
      }
      if (tv) {
        const command = keyboardCommands[e.key];
        if (!command) return;
        if (e.target instanceof HTMLElement && e.target.hasAttribute("data-pad-keyboard-draft") && command !== "back") return;
        e.preventDefault();
        if (!e.repeat || command === "left" || command === "right" || command === "up" || command === "down") padCommand(command);
        return;
      }
      if (lifecycle.waiting && e.key === "Escape") {
        e.preventDefault();
        void lifecycle.cancel();
        return;
      }
      if (holdLaunch && lifecycle.phase === "running" && e.key === "Escape") {
        e.preventDefault();
        returnToHome();
        return;
      }
      if (scene) return;
      if (document.querySelector(".soundtrack-browser[open]")) return;
      if (steamImport.open || editor || playtimeGame || collectionEditor || confirm || artId || achievementId) return;
      if (boot) {
        if (ready && ["Escape", "Enter", " "].includes(e.key)) {
          e.preventDefault();
          setSkip(true);
        }
        return;
      }
      if (e.key === "Escape") {
        if ((menu || query || overlay) && canManage && foreground) void audio.cue("back").catch(() => {});
        setMenu(null);
        if (!overlay) {
          setQuery("");
          search.current?.blur();
        }
        return;
      }
      if (overlay || document.querySelector("dialog[open]")) return;
      const find = settings.searchShortcut === "f3" ? e.key === "F3" && !e.ctrlKey
        : e.ctrlKey && e.code === (settings.searchShortcut === "ctrlf" ? "KeyF" : "KeyK");
      if (find && !e.shiftKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        if (page === "settings") {
          root.current?.querySelector<HTMLInputElement>("#settings-search")?.focus();
          return;
        }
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
      if (delta && homeGames.length) {
        e.preventDefault();
        const i = homeGames.indexOf(game);
        select(homeGames[(i + delta + homeGames.length) % homeGames.length].id);
      }
      if (
        e.key === "Enter" &&
        homeGames.length &&
        !(e.target as HTMLElement)?.closest("button")
      )
        void launch(game);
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
      ref={root}
      className={
        "app " +
        (tv ? "gamepad-mode " : "") +
        (settings.glass ? "glass " : "") +
        (smooth ? "animated" : "still")
      }
      style={
        {
          "--accent": accent,
          "--scale": settings.uiScale / 100,
          "--launch-time": launchMillis[sceneMode] + "ms",
          ...glassStyle,
          ...styling(atmosphere, settings, accent, glassLight),
        } as CSSProperties
      }
      data-launch-scene={scene}
      {...attributes(atmosphere)}
      data-pad-screen={page}
      data-launch-shared={sharedLogo}
      data-launch-mode={sceneMode}
      data-launch-zoom={settings.gameLaunch.zoom}
      data-launch-dim={settings.gameLaunch.dim}
      data-launch-vignette={settings.gameLaunch.vignette}
      data-glass-style={glass.style}
      data-glass-quality={glass.quality}
      data-glass-active={foreground}
      data-glass-optics={optics}
      data-heading-font={settings.visual.headings}
      data-ambient={!showHero && !scene ? "" : undefined}
      onScrollCapture={event => {
        if (!tv || !(event.target instanceof HTMLElement)) return;
        const target = event.target;
        if (scrollbar.current) {
          window.clearTimeout(scrollbar.current.timer);
          if (scrollbar.current.target !== target) delete scrollbar.current.target.dataset.scrolling;
        }
        target.dataset.scrolling = "";
        scrollbar.current = { target, timer: window.setTimeout(() => delete target.dataset.scrolling, 850) };
      }}
    >
      {optics && <GlassRefraction amount={glass.refraction} thickness={glass.thickness} />}
      {!showHero && !scene && <div className="lumora-ambient" aria-hidden="true"
        data-mode={settings.visual.background}
        data-motion={foreground && !boot && !runningGame && !reduced && (settings.glass || settings.transitions || settings.liveBackgrounds)}>
        {settings.visual.background === "custom" && wallpaper && <img src={wallpaper} alt="" />}
      </div>}
      <GameBackdrop
        scene={atmosphere}
        hero={scene && sceneGame ? artUrl(sceneMedia?.hero?.file) ?? sceneGame.hero : hero}
        fallback={scene && sceneGame ? sceneGame.hero : game.hero}
        animation={artUrl(media?.hero?.animation)}
        video={videoUrl(appearance?.video)}
        active={showHero || Boolean(scene)}
        smooth={smooth}
        foreground={foreground}
        live={!scene && !lifecycle.waiting && !active.has(game.id) && !artId && !reduced && (options.liveBackground ?? settings.liveBackgrounds)}
        parallax={tv || scene || lifecycle.waiting || artId || reduced ? 0 : options.parallax ?? settings.parallax}
        options={options}
      />
      <div className="scrim" />
      <div className="launch-shade" aria-hidden="true" />
      <header className="top" data-tauri-drag-region data-pad-region="nav" inert={Boolean(scene)}>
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
        <nav aria-label="Разделы" data-tauri-drag-region>
          {pages.map(([id, label, Icon]) => (
            <button
              key={id}
              data-pad-id={"section-" + id}
              aria-label={label}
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
              data-pad-id="search-games"
              aria-label="Поиск игр"
              placeholder="Поиск игр"
              value={query}
              onFocus={() => setPage("library")}
              onChange={(e) => {
                setOnlyFav(false);
                setQuery(e.target.value);
              }}
            />
            <kbd>{searchShortcutLabels[settings.searchShortcut]}</kbd>
          </label>
          {!tv && <button
            className="icon"
            aria-label="Полный экран"
            onClick={() => void full()}
          >
            <Maximize2 />
          </button>}
          <button ref={modeButton} className="icon pad-mode-toggle" data-pad-id="mode"
            aria-label={tv ? "Выйти из режима геймпада" : "Режим геймпада"}
            title={(tv ? "Рабочий стол" : "Режим геймпада") + " · " + settings.gamepadShortcut.toUpperCase()} onClick={() => void toggleGamepad()}>
            <Gamepad2 />
          </button>
        </div>
        {desktop && !tv && (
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
        homeGames.length ? (
          <Home
            games={homeGames}
            library={data.library}
            display={settings.visual.home}
            carousel={settings.visual.carousel}
            carouselScale={settings.visual.carouselScale}
            artwork={data.artwork}
            coverMotion={coverMotion}
            appearance={options}
            game={game}
            widgets={settings.showWidgets && !tv}
            gamepad={tv}
            smooth={smooth}
            select={select}
            menu={context}
            panorama={() => setOverlay("art")}
            details={(target) => void launch(target)}
            playable={Boolean(data.library.entries[game.id] && canManage)}
            playing={gameRunning}
            launching={launchId === game.id || (!gameRunning && active.has(game.id))}
            launchScene={scene && sharedLogo ? scene : undefined}
            seconds={data.library.totals[game.id]?.seconds ?? 0}
            count={data.library.totals[game.id]?.count ?? 0}
            favorites={() => navigate("collections")}
            achievements={shownAchievements}
            achievementWidget={shownAchievements && gameAchievements?.widget !== false &&
              (!shownAchievements.preferences.hideEmpty || gameAchievements?.total)
              ? <AchievementWidget key={game.id} gameId={game.id} revision={achievementRevision} showRarity={shownAchievements.preferences.rarity}
                summary={gameAchievements} open={() => openAchievements(game.id)} /> : undefined}
            gamepadAchievements={shownAchievements ? () => openAchievements(game.id) : undefined}
          />
        ) : (
          <main className="home">
            <div className="rail" aria-hidden="true"><div className="strip"><HomeSlots games={0} /></div></div>
            <section className="home-empty empty">
              <h1>Библиотека пуста</h1>
              <button className="primary" onClick={() => navigate("library")}>
                <Plus /> Открыть библиотеку
              </button>
            </section>
          </main>
        )
      ) : page === "settings" ? (
        <SettingsView ref={settingsScreen} focusAbout={focusUpdate} reset={resetSettings} panels={{
          about: <AboutLumora update={update} runningGame={runningGame} focus={focusUpdate} />,
          general: <>
            <BasicSettings section="general" settings={settings} change={changeSettings} {...startup} />
            <BasicSettings section="controls" settings={settings} change={changeSettings}>
              <button className="secondary" onClick={() => void toggleGamepad()}>{tv ? "Перейти на рабочий стол" : "Включить Gamepad Mode"}</button>
            </BasicSettings>
            {canManage && <section className="settings-panel">
              <h2 data-setting-search="импорт экспорт восстановление резервная копия библиотеки">Данные и резервные копии</h2>
              <div className="backup-tools">
                <button className="secondary" onClick={() => void transfer(false).catch(warn)}>Экспортировать копию</button>
                <button className="secondary" onClick={() => setConfirm({
                  title: "Восстановить библиотеку?",
                  message: "Импорт копии заменит список игр, коллекции, статистику и настройки.",
                  run: () => transfer(true),
                })}>Импортировать копию</button>
              </div>
            </section>}
          </>,
          appearance: <>
            <BasicSettings section="appearance" settings={settings} change={changeSettings}>
              <AppearancePreview game={game} hero={hero} settings={settings}
                accent={settings.adaptiveColors ? options.accent ?? derivedAccent ?? game.accent : "#c4b5fd"} />
              <VisualSettings value={settings.visual} image={wallpaper}
                change={visual => changeSettings({ ...settings, visual })}
                setImage={image => {
                  setWallpaper(image);
                  const current = latestSettings.current;
                  changeSettings({ ...current, visual: { ...current.visual, background: "custom" } });
                }} />
            </BasicSettings>
            <AtmosphereSettings settings={settings} update={changeSettings} />
            <BasicSettings section="interface" settings={settings} change={changeSettings} />
            <BasicSettings section="animation" settings={settings} change={changeSettings} replay={() => {
              setSkip(false);
              setBoot(true);
              if (settings.startupSound) playStartup();
            }} />
            <GlassSettings settings={settings} change={changeSettings}
              images={{ current: hero, light: "/art/western.webp", dark: "/art/horror.webp" }}
              accent={options.accent ?? (settings.adaptiveColors ? derivedAccent ?? game.accent : "#c4b5fd")} />
          </>,
          launch: <LaunchSettings value={settings.gameLaunch} change={gameLaunch => changeSettings({ ...settings, gameLaunch })}
            preview={playLaunchCue} previewAnimation={previewLaunch} />,
          achievements: canManage && achievementOverview ? <AchievementSettings preferences={achievementOverview.preferences}
            standard={preferenceDefaults?.achievements} /> : undefined,
          music: canManage && sound ? <Suspense fallback={null}><MusicSettings key={resetRevision} value={sound}
            standard={preferenceDefaults} update={setSound} assigned={musicAssigned} /></Suspense> : undefined,
          integrations: canManage ? <>
            <ArtworkSettings hasKey={hasArtKey} changeKey={setHasArtKey} />
            <SteamSettings />
            <SteamImportSettings key={resetRevision} show={steamImport.show} />
          </> : undefined,
        }} />
      ) : page === "stats" ? (
        <Suspense fallback={<section className="page" role="status">Загружаем статистику…</section>}>
          <StatsView games={data.games} library={data.library} artwork={data.artwork} selected={game}
            accent={options.accent ?? (settings.adaptiveColors ? derivedAccent ?? game.accent : "#c4b5fd")}
            overview={shownAchievements} native={canManage} revision={activityRevision} achievementRevision={achievementRevision}
            smooth={smooth} inert={Boolean(scene)} recap={canManage ? lifecycle.showRecap : undefined} openAward={openAchievements}
            open={(g) => {
              select(g.id);
              if (hidden.has(g.id)) setOverlay("details");
              else navigate("home");
            }} />
        </Suspense>
      ) : (
        <Browse
          section={page}
          achievements={shownAchievements}
          artwork={data.artwork}
          coverMotion={coverMotion}
          selectedId={data.selectedId}
          games={data.games}
          query={query}
          setQuery={setQuery}
          display={settings.visual.library}
          favoritesOnly={onlyFav}
          setFavoritesOnly={setOnlyFav}
          open={(g) => {
            select(g.id);
            if (hidden.has(g.id)) {
              setOverlay("details");
            } else navigate("home");
          }}
          actions={context}
          favorite={favorite}
          library={data.library}
          inert={Boolean(scene)}
          smooth={smooth}
          manage={canManage}
          add={() => setEditor({ game: blankGame })}
          importGames={steamImport.show}
          editCollection={(collection) => setCollectionEditor({ collection })}
          removeCollection={(collection) =>
            setConfirm({
              title: "Удалить коллекцию?",
              message: collection.name + " будет удалена из списка коллекций.",
              run: async () =>
                setData(
                  await changeLibrary({
                    type: "removeCollection",
                    id: collection.id,
                  }),
                ),
            })
          }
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
            {shownAchievements && <button onClick={() => {
              setMenu(null);
              openAchievements(currentMenu.id);
            }}><Trophy /> Достижения</button>}
            {canManage && (
              <button
                onClick={() => {
                  setMenu(null);
                  setArtId(currentMenu.id);
                }}
              >
                <Images /> Оформление
              </button>
            )}
            <button autoFocus onClick={() => favorite(currentMenu)}>
              {currentMenu.favorite ? <Check /> : <Heart />}
              {currentMenu.favorite ? "Убрать из избранного" : "В избранное"}
            </button>
            {canManage && data.library.entries[currentMenu.id] && (
              <button
                onClick={() => {
                  setMenu(null);
                  setEditor({
                    id: currentMenu.id,
                    game: data.library.entries[currentMenu.id],
                  });
                }}
              >
                <Pencil /> Редактировать
              </button>
            )}
            {canManage && (
              <button onClick={() => { setMenu(null); setPlaytimeGame(currentMenu); }}>
                <Clock3 /> Наигранное время
              </button>
            )}
            {canManage && (
              <button
                onClick={() => {
                  setMenu(null);
                  void changeLibrary({
                    type: "gameFlags",
                    id: currentMenu.id,
                    pinned: !pinned.has(currentMenu.id),
                    hidden: hidden.has(currentMenu.id),
                  })
                    .then(setData)
                    .catch(warn);
                }}
              >
                <Pin />
                {pinned.has(currentMenu.id) ? "Открепить" : "Закрепить"}
              </button>
            )}
            {canManage && (
              <button
                onClick={() => {
                  setMenu(null);
                  void changeLibrary({
                    type: "gameFlags",
                    id: currentMenu.id,
                    pinned: pinned.has(currentMenu.id),
                    hidden: !hidden.has(currentMenu.id),
                  })
                    .then(setData)
                    .catch(warn);
                }}
              >
                {hidden.has(currentMenu.id) ? <Eye /> : <EyeOff />}
                {hidden.has(currentMenu.id)
                  ? "Снова показать"
                  : "Скрыть из библиотеки"}
              </button>
            )}
            {canManage && (
              <button
                disabled={active.has(currentMenu.id)}
                onClick={() => {
                  setMenu(null);
                  setConfirm({
                    title: "Убрать игру из библиотеки?",
                    message:
                      currentMenu.title +
                      " и её статистика будут удалены из Lumora. Файлы игры останутся на диске.",
                    run: async () =>
                      setData(
                        await changeLibrary({
                          type: "removeGame",
                          id: currentMenu.id,
                        }),
                      ),
                  });
                }}
              >
                <Trash2 /> Удалить запись
              </button>
            )}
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
                <ArtImage
                  still={customHero}
                  fallback={game.hero}
                  alt={game.subtitle}
                />
                <div className="art-caption">
                  <small>{game.title}</small>
                  <h2>{game.subtitle}</h2>
                </div>
              </>
            ) : (
              <>
                <p className="eyebrow">
                  <Monitor />{" "}
                  {data.library.entries[game.id]
                    ? "Игровая библиотека"
                    : "Демо-игра"}
                </p>
                <h2>{game.title}</h2>
                <p>{game.description}</p>
                {data.library.entries[game.id] ? (
                  <button
                    className="primary"
                    disabled={active.has(game.id) || launchId === game.id}
                    onClick={() => void launch(game)}
                  >
                    <Play /> Играть
                  </button>
                ) : (
                  <p>У этой демонстрационной игры нет исполняемого файла.</p>
                )}
                <button className="secondary" onClick={() => setOverlay("art")}>
                  <Expand /> Посмотреть панораму
                </button>
              </>
            )}
          </>
        )}
      </dialog>
      {editor && (
        <GameEditor
          key={editor.id ?? editor.game.target}
          initial={editor.game}
          editing={Boolean(editor.id)}
          close={() => setEditor(null)}
          load={pickGame}
          save={async (game) => {
            const updated = await changeLibrary({
              type: "saveGame",
              id: editor.id,
              game,
            });
            setData(updated);
            setEditor(null);
            navigate("library");
            void achievements.infer(updated.selectedId).catch(() => {});
            if (!editor.id && hasArtKey) setArtId(updated.selectedId);
          }}
        />
      )}
      {playtimeGame && (
        <PlaytimeEditor key={playtimeGame.id} game={playtimeGame}
          seconds={data.library.totals[playtimeGame.id]?.seconds ?? 0}
          close={() => setPlaytimeGame(null)}
          save={async seconds => {
            setData(await changeLibrary({ type: "setPlaytime", id: playtimeGame.id, seconds }));
            setPlaytimeGame(null);
          }} />
      )}
      {artworkGame && (
        <ArtworkStudio
          key={artworkGame.id}
          game={artworkGame}
          artwork={data.artwork}
          hasKey={hasArtKey}
          close={() => setArtId(null)}
          settings={() => {
            setArtId(null);
            navigate("settings");
          }}
          update={changeArtwork}
          appearance={<>
            <AtmosphereEntry game={artworkGame} value={data.appearance[artworkGame.id]}
              media={data.artwork[artworkGame.id]?.assets} app={data.library.steam?.[artworkGame.id]?.app}
              settings={settings} smooth={smooth} foreground={foreground} running={runningGame || !!scene}
              update={atmosphere=>changeAppearance(artworkGame.id,{ atmosphere })}/>
            <GameAppearanceSettings
              game={artworkGame}
              media={data.artwork[artworkGame.id]?.assets}
              value={data.appearance?.[artworkGame.id]}
              settings={settings}
              foreground={foreground}
              reduced={reduced}
              update={({ options, video }) => changeAppearance(artworkGame.id, { options, video })}
            />
            <Suspense fallback={null}>
              <GameMusic
                id={artworkGame.id}
                title={artworkGame.title}
                accent={data.appearance?.[artworkGame.id]?.options.accent ?? (settings.adaptiveColors
                  ? (artworkGame.id === game.id ? derivedAccent : null) ?? artworkGame.accent : undefined)}
                assigned={musicAssigned}
                value={data.appearance?.[artworkGame.id]?.music}
                update={({ music }) => changeAppearance(artworkGame.id, { music })}
              />
            </Suspense>
          </>}
        />
      )}
      {achievementGame && shownAchievements && <AchievementPanel key={achievementGame.id}
        game={achievementGame} prefs={shownAchievements.preferences} revision={achievementRevision} close={() => setAchievementId(null)} />}
      {awards[0] && shownAchievements?.preferences.notifications && <AchievementToast
        awards={awards[0]} preferences={shownAchievements.preferences} glass={settings.glass}
        glassStyle={{ ...glassStyle, "--accent": accent } as CSSProperties} foreground={glassForeground} dismiss={dismissAward} />}
      {collectionEditor && (
        <CollectionEditor
          collection={collectionEditor.collection}
          artwork={data.artwork}
          games={data.games}
          close={() => setCollectionEditor(null)}
          save={async (name, gameIds) => {
            setData(
              await changeLibrary({
                type: "saveCollection",
                id: collectionEditor.collection?.id,
                name,
                gameIds,
              }),
            );
            setCollectionEditor(null);
          }}
        />
      )}
      {confirm && (
        <EditorDialog name={confirm.title} close={() => setConfirm(null)}>
          <p>{confirm.message}</p>
          <div className="confirm-actions">
            <button className="secondary" onClick={() => setConfirm(null)}>
              Отмена
            </button>
            <button
              className="primary"
              onClick={() => {
                setConfirm(null);
                void confirm.run().then(() => {
                  if (canManage && foreground) void audio.cue("confirm").catch(() => {});
                }).catch(warn);
              }}
            >
              Подтвердить
            </button>
          </div>
        </EditorDialog>
      )}
      {steamImport.open && <SteamImport close={steamImport.close} update={setData} done={count => {
        steamImport.close();
        loadAchievements();
        setFeedback("Импортировано из Steam · " + count);
      }} />}
      {!!steamImport.ids.length && !boot && !scene && !error && !feedback && <div className="notice steam-notice">
        <span>Новые игры Steam · {steamImport.ids.length}</span>
        <button className="secondary" onClick={steamImport.show}>Просмотреть</button>
        <button onClick={steamImport.later}>Позже</button>
        <button onClick={() => void steamImport.ignore().catch(e => setError(String(e)))}>Игнорировать</button>
      </div>}
      {feedback && !error && !scene && (
        <div className="notice" role="status">
          <Check />
          <span>{feedback}{steamImport.progress && <small style={{ display: "block" }}>{steamImport.progress}</small>}</span>
          <button
            onClick={() => setFeedback("")}
            aria-label="Закрыть сообщение"
          >
            <X />
          </button>
        </div>
      )}
      {!boot && !scene && page !== "settings" && <UpdateNotice update={update} details={() => {
        navigate("settings");
        setFocusUpdate(true);
      }} />}
      <UpdateInstalling update={update} />
      {launchPreview && <LaunchPreview kind={launchPreview} game={game} hero={hero}
        logo={artUrl(data.artwork[game.id]?.assets.logo?.file)} settings={settings}
        close={() => setLaunchPreview(undefined)} sound={cue => {
          if (cue === "gameLaunch" ? settings.gameLaunch.launchSound : settings.gameLaunch.returnSound) playLaunchCue(cue);
        }} />}
      {lifecycle.operation && !lifecycle.sceneDismissed && (
        <LaunchView status={lifecycle.operation.status} game={lifecycle.operation.game}
          logo={artUrl(data.artwork[lifecycle.operation.game.id]?.assets.logo?.file)}
          mode={lifecycle.mode} centeredLogo={sharedLogo} indicator={settings.gameLaunch.indicator}
          cancel={() => void lifecycle.cancel()} close={lifecycle.clearStatus} home={returnToHome}
          retry={() => { if (lifecycle.operation) void launch(lifecycle.operation.game); }}
          edit={() => {
            const id = lifecycle.operation?.game.id;
            if (id && data.library.entries[id]) setEditor({ id, game: data.library.entries[id] });
            lifecycle.clearStatus();
          }} />
      )}
      {lifecycle.recap && recapGame && !scene && !boot && (
        <SessionRecap key={lifecycle.recap.id} recap={lifecycle.recap} title={recapGame.title}
          cover={artUrl((recapMedia?.wide ?? recapMedia?.grid)?.thumbnail)} fallback={recapGame.cover}
          accent={data.appearance[recapGame.id]?.options.accent ?? (recapGame.id === game.id ? derivedAccent : null) ?? recapGame.accent}
          smooth={smooth} automatic={lifecycle.autoRecap} achievementPreferences={shownAchievements?.preferences}
          close={lifecycle.dismissRecap} openAchievements={() => openAchievements(recapGame.id)} />
      )}
      {error && !scene && (
        <div className="notice" role="alert">
          <CircleHelp />
          <span>{error}</span>
          <button onClick={() => setError("")} aria-label="Закрыть сообщение">
            <X />
          </button>
        </div>
      )}
      {tv && !boot && (!scene || lifecycle.waiting) && <GamepadHints style={padStyle} scoped={padScopeOpen}
        settings={page === "settings"}
        gameActions={page === "home" && homeGames.length > 0 || page === "library" || page === "collections"}
        waiting={lifecycle.waiting} exit={() => void toggleGamepad()} />}
      {tv && padEdit && <GamepadEditor target={padEdit} close={() => setPadEdit(undefined)} commit={value => {
        setControlValue(padEdit, value);
        setPadEdit(undefined);
      }} />}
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
