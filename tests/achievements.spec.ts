import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const settings = { startup: "off", reducedMotion: true, transitions: false, adaptiveColors: true, glass: true,
      showWidgets: true, startupSound: false, uiScale: 100, coverMotion: "off" };
    const preferences = { enabled: true, automatic: false, sessionMinutes: 10, cacheHours: 12, rarityDays: 7, rarity: true,
      spoilers: true, rareEffects: true, frames: true, cardProgress: true, hideEmpty: false, notifications: true,
      toastSeconds: 5, toastPosition: "bottomRight", sound: false, volume: 0,
      minimumRarity: 0, muteWhenPlaying: false, systemWhenHidden: false, retryOffline: true };
    let music = {
      settings: { musicEnabled: true, builtinMusic: true, musicVolume: 30, normalizeVolume: true, uiEnabled: true, uiVolume: 22,
        startupVolume: 42, fadeMs: 1000, pauseMinimized: true, rememberPosition: true },
      playlist: { tracks: [], order: "sequence", repeat: true, volume: 100 },
    };
    let musicPaused = false;
    const game = { id: "local", title: "Испытание", subtitle: "", description: "", genre: "Приключения",
      year: "", accent: "#c4b5fd", hero: "/art/rpg.webp", cover: "/art/rpg-cover.webp", favorite: false, wordmark: "local", chapter: "" };
    const other = { ...game, id: "other", title: "Финал" };
    const summary = { total: 1500, earned: 1, widget: true, officialTotal: 1500, officialEarned: 1, customized: false, completedAt: null };
    const done = { ...summary, total: 3, earned: 3, officialEarned: 3, officialTotal: 3 };
    const binding = { appId: 123, mode: "manual", autoMinutes: null, widget: true, spoilers: null };
    const entries = Array.from({ length: summary.total }, (_, index) => ({
      id: index + 1, title: index === 0 ? "Имя спойлера" : "Задача " + index, description: index === 0 ? "Скрытый текст" : "",
      requirement: "", category: "", secret: index === 0, source: "steam", excluded: false,
      rarity: index === 0 ? 0.2 : null, position: index, earned: false, earnedAt: null, method: "manual", hasIcon: false,
    }));
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } }, transformCallback: () => 1,
        convertFileSrc: (path: string) => path,
        invoke: async (command: string, args?: { value?: unknown; game?: string; id?: number; running?: boolean }) => {
          if (command === "bootstrap") return { games: [game, other], selectedId: game.id, settings, artwork: {},
            library: { entries: { local: { kind: "uri" } }, collections: [], sessions: [], totalSeconds: 0, sessionCount: 0, totals: {}, pinned: [], hidden: [] } };
          if (command === "update_info") return { version: "0.3.0", releases: null };
          if (command === "update_resume") return null;
          if (command === "preference_defaults") return { audio: structuredClone(music.settings),
            achievements: { ...preferences }, archive: { archive: true, previewVolume: 55, preferredFormat: "mp3",
              parallelDownloads: 2, cacheMib: 48, autoCleanup: true } };
          if (command === "achievement_overview") return { preferences, summaries: { local: summary, other: done } };
          if (command === "achievement_detail") return { binding, summary, entries,
            sync: { schemaAt: null, rarityAt: null, progressAt: null, attemptAt: null, error: null } };
          if (command === "achievement_preview") return args?.game === other.id ? [
            { id: 1, title: "Первая иконка", hasIcon: true, rarity: 0.4 },
            { id: 2, title: "Вторая иконка", hasIcon: true, rarity: 4 },
            { id: 3, title: "Третья иконка", hasIcon: true, rarity: 13 },
          ] : [];
          if (command === "achievement_icon") return args?.id ? "/brand/symbol.svg" : null;
          if (command === "achievement_preferences" && args?.value) {
            Object.assign(preferences, args.value);
            return;
          }
          if (command === "audio_config") return structuredClone(music);
          if (command === "audio_save_settings" && args?.value) { music.settings = args.value as typeof music.settings; return; }
          if (command === "audio_save" && args?.value) { music = args.value as typeof music; return; }
          if (command === "audio_status") return { track: null, playing: false, error: null };
          if (command === "audio_scene") { musicPaused = Boolean(args?.running); return; }
          if (command === "test_music_paused") return musicPaused;
          if (command === "begin_game_launch") return { phase: "handedOff" };
          if (command === "audio_pick") return {
            tracks: [{ file: "a".repeat(32) + ".wav", title: "Тестовая композиция", start: 0 }],
            failures: [],
          };
          if (command === "open_steam_api_key_page") {
            sessionStorage.setItem("openedSteamKeyPage", "yes");
            return;
          }
          if (command === "achievement_connection") return {
            config: { enabled: false, account: "" },
            hasKey: false,
            localAccounts: [{ id: "76561198000000001", name: "Local Steam" }],
          };
          if (command === "art_key_status") return false;
          return 1;
        },
      },
    });
  });
});

test("music pauses for an untracked store action until the launcher regains focus", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Играть", exact: true }).click();
  await expect(page.getByText(/Ссылка отправлена магазину/)).toBeVisible();
  const paused = () => page.evaluate(() => window.__TAURI_INTERNALS__.invoke("test_music_paused"));
  await expect.poll(paused).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(paused).toBe(false);
});

test("music settings save a local playlist and separate sound levels", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Настройки", exact: true }).click();
  await page.getByRole("navigation", { name: "Категории настроек" }).getByRole("button", { name: "Музыка и звуки", exact: true }).click();
  const panel = page.getByRole("region", { name: "Музыка и звуки" });
  await expect(panel.getByText("При пустом плейлисте играет «Ночное свечение».")).toBeVisible();
  await panel.getByRole("checkbox", { name: "Встроенная тема при пустом плейлисте" }).uncheck();
  await panel.getByRole("button", { name: "Добавить из файла" }).click();
  await panel.getByRole("spinbutton", { name: "Начало, с — Тестовая композиция" }).fill("12");
  await panel.getByRole("combobox", { name: "Порядок воспроизведения" }).selectOption("shuffle");
  await panel.getByRole("checkbox", { name: "Выравнивать громкость треков" }).uncheck();
  await panel.getByRole("slider", { name: "Громкость интерфейса" }).press("Home");
  await panel.getByRole("button", { name: "Сохранить настройки звука" }).click();
  await expect(panel.getByRole("status")).toHaveText("Настройки звука сохранены.");
  const saved = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke("audio_config"));
  expect(saved).toMatchObject({
    settings: { builtinMusic: false, musicVolume: 30, normalizeVolume: false, uiVolume: 0, startupVolume: 42 },
    playlist: { order: "shuffle", tracks: [{ title: "Тестовая композиция", start: 12 }] },
  });
});

test("the home widget displays unlocked achievement artwork and progress at minimum window size", async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 640 });
  await page.goto("/");
  await page.locator(".tile").filter({ hasText: "Финал" }).click();
  const widget = page.locator(".ach-widget");
  await expect(widget).toHaveAttribute("data-completed", "true");
  const icons = widget.getByRole("img");
  await expect(icons).toHaveCount(3);
  await expect(widget.getByAltText("Первая иконка").locator("../..")).toHaveAttribute("data-rarity", "4");
  expect(await icons.evaluateAll(images => images.every(img => (img as HTMLImageElement).naturalWidth > 0))).toBe(true);
  const progress = widget.getByRole("progressbar", { name: "Прогресс достижений" });
  await expect(progress).toHaveAttribute("value", "3");
  await expect(progress).toHaveAttribute("max", "3");
  const layout = await widget.evaluate(node => ({
    clipped: node.scrollWidth > node.clientWidth,
    bottom: node.getBoundingClientRect().bottom,
  }));
  expect(layout.clipped).toBe(false);
  expect(layout.bottom).toBeLessThanOrEqual(640);
});

test("achievements shelter spoilers, virtualize a large catalog, and filter completed games", async ({ page }) => {
  await page.goto("/");
  await page.locator(".ach-widget").click();
  const panel = page.getByRole("dialog", { name: "Достижения игры" });
  const progress = panel.getByRole("progressbar", { name: "Прогресс достижений" });
  await expect(progress).toHaveAttribute("value", "1");
  await expect(progress).toHaveAttribute("max", "1500");
  await expect(progress).toHaveCSS("appearance", "none");
  await expect(panel).toHaveCSS("backdrop-filter", /blur\([1-9][\d.]*px\) saturate\(/);
  await expect(panel.getByRole("button", { name: /Секретное достижение/ })).toBeVisible();
  await expect(panel.getByText("Имя спойлера")).toHaveCount(0);
  const search = panel.getByRole("textbox", { name: "Поиск достижений" });
  await search.fill("Скрытый текст");
  await expect(panel.getByText("По этому фильтру ничего не найдено.")).toBeVisible();
  await search.clear();
  await panel.getByRole("button", { name: /Секретное достижение/ }).click();
  await panel.getByRole("button", { name: "Раскрыть" }).click();
  await expect(panel.getByText("Скрытый текст")).toBeVisible();
  const list = panel.locator(".ach-scroll");
  expect(await list.locator(".ach-row").count()).toBeLessThan(24);
  await list.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await expect(list.getByText("Задача 1499", { exact: true })).toBeVisible();
  expect(await list.locator(".ach-row").count()).toBeLessThan(24);
  await panel.getByRole("button", { name: "Закрыть достижения" }).click();
  await page.getByRole("button", { name: "Библиотека", exact: true }).click();
  await page.getByRole("button", { name: "Дополнительные фильтры" }).click();
  await page.getByLabel("Фильтр игр по достижениям").selectOption("complete");
  await page.getByRole("button", { name: "Готово", exact: true }).click();
  await expect(page.locator(".poster")).toHaveCount(1);
  await expect(page.locator(".poster")).toContainText("Финал");
  await expect(page.locator(".poster")).toHaveAttribute("data-completed", "true");
  const cardProgress = page.locator(".poster").getByRole("progressbar");
  await expect(cardProgress).toHaveAttribute("value", "3");
  await expect(cardProgress).toHaveAttribute("max", "3");
  await expect(cardProgress).toHaveCSS("appearance", "none");
  await page.getByRole("button", { name: "Коллекции", exact: true }).click();
  await page.getByLabel("Коллекция", { exact: true }).selectOption("__achievement_complete");
  await expect(page.locator(".poster")).toContainText("Финал");
});

test("achievement settings use shared controls and Steam stays in integrations", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Настройки", exact: true }).click();
  await page.getByRole("navigation", { name: "Категории настроек" }).getByRole("button", { name: "Достижения", exact: true }).click();
  const panel = page.getByRole("region", { name: "Достижения", exact: true });
  const toggle = panel.getByRole("checkbox", { name: "Система достижений" });
  await expect(toggle).toHaveClass("switch");
  await page.setViewportSize({ width: 960, height: 640 });
  expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);

  await toggle.uncheck();
  const volume = panel.getByRole("slider", { name: "Громкость уведомлений" });
  await volume.press("End");
  await expect(volume).toHaveValue("100");
  await panel.getByRole("button", { name: "Сохранить настройки достижений" }).click();
  await expect(panel.getByRole("status")).toHaveText("Настройки сохранены.");
  const saved = await page.evaluate(async () =>
    (await window.__TAURI_INTERNALS__.invoke("achievement_overview")).preferences,
  );
  expect(saved).toMatchObject({ enabled: false, volume: 100 });
  await page.getByRole("navigation", { name: "Категории настроек" }).getByRole("button", { name: "Интеграции", exact: true }).click();
  await page.getByLabel("Аккаунт на этом ПК").selectOption("76561198000000001");
  await expect(page.getByRole("textbox", { name: "SteamID64" })).toHaveValue("76561198000000001");
  await expect(page.getByLabel("Ключ Steam Web API")).toHaveAttribute("type", "password");
  await page.getByRole("button", { name: "Получить ключ Steam Web API" }).click();
  expect(await page.evaluate(() => sessionStorage.getItem("openedSteamKeyPage"))).toBe("yes");
  await page.getByRole("searchbox", { name: "Поиск настроек" }).fill("Данные и резервные копии");
  await page.getByRole("button", { name: /Данные и резервные копии.*Общие/ }).click();
  await expect(page.getByRole("button", { name: "Экспортировать копию" })).toBeVisible();
});
