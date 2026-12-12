import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const game = { id: "fixture", title: "Кристальный рубеж", subtitle: "", description: "",
      genre: "Приключения", year: "", accent: "#ad90f0", hero: "/art/rpg.webp",
      cover: "/art/rpg-cover.webp", favorite: false, wordmark: "", chapter: "" };
    const homeFixture = new URLSearchParams(location.search).has("home-fixture");
    const atmosphere = new URLSearchParams(location.search).has("atmosphere");
    const appearance: Record<string, unknown> = {};
    if (atmosphere && sessionStorage.profile) appearance.fixture = { options: {}, atmosphere: JSON.parse(sessionStorage.profile) };
    const games = homeFixture ? [game, { ...game, id: "amber", title: "Янтарь" }, { ...game, id: "arch", title: "Арка" }] : [game];
    const preferences = { enabled: true, automatic: true, rarity: true, sound: true, volume: 30 };
    const session = { id: 41, gameId: game.id, startedAt: "2026-01-01 12:00:00", seconds: 245,
      endedAt: null as string | null, status: "active", seen: false };
    type Phase = "waitingForProcess" | "running" | "returning" | "failed" | "cancelled";
    const ipcPhase = () => phase === "failed"
      ? { phase, message: "Lumora не обнаружила игровой процесс за отведённое время." }
      : { phase, sessionId: 41, counted: !shortRun };
    let phase: Phase = "waitingForProcess";
    let shortRun = false;
    let startup = false;
    let launched = 0;
    let awardsLoaded = false;
    const cues: { cue: string; level?: number; timelineMs?: number }[] = [];
    const callbacks = new Map<number, (event: object) => void>();
    const listeners = new Map<string, number>();
    const settings = { startup: "off", transitions: true, startupSound: false, gameLaunch: {} };
    const emit = (event: string, payload: object) => {
      const target = listeners.get(event);
      if (target) callbacks.get(target)?.({ id: target, event, payload });
    };
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } },
        transformCallback: (callback: (event: object) => void) => {
          const id = callbacks.size + 1;
          callbacks.set(id, callback);
          return id;
        },
        convertFileSrc: (path: string) => path,
        invoke: async (command: string, args: {
          handler: number; event: string; cue: string; level?: number; timelineMs?: number; settings: typeof settings;
          enabled?: boolean;
          profile?: unknown; content?: string; themes?: unknown[];
        }) => {
          if (command === "plugin:event|listen") {
            listeners.set(args.event, args.handler);
            return args.handler;
          }
          if (command === "update_info") return { version: "0.2.1-beta.1", commit: null, buildDate: null, releases: null };
          if (command === "update_resume") return null;
          if (command === "statistics_origin") return Date.parse(session.startedAt.replace(" ", "T") + "Z") / 1000;
          if (command === "statistics_history") return { entries: [{
            id: session.id, gameId: game.id, start: Date.parse(session.startedAt.replace(" ", "T") + "Z") / 1000,
            seconds: session.seconds, status: session.status, awardCount: awardsLoaded ? 1 : 0, canRecap: true,
          }], next: null };
          if (command === "atmosphere_save") { sessionStorage.profile = JSON.stringify(args.profile); return; }
          if (command === "atmosphere_export") { sessionStorage.theme = args.content; return true; }
          if (command === "atmosphere_library") {
            if (args.themes) sessionStorage.themes = JSON.stringify(args.themes);
            return JSON.parse(sessionStorage.themes ?? "[]");
          }
          if (command === "bootstrap") return { games, settings, selectedId: game.id, artwork: {}, appearance,
            library: { entries: { [game.id]: { kind: "exe", target: "fixture.exe", title: game.title, arguments: [],
              directory: "", trackingPath: "", genre: game.genre, description: "" } }, collections: [],
              sessions: launched && phase !== "failed" && phase !== "cancelled" && !(phase === "returning" && shortRun) ? [session] : [],
              totalSeconds: 0, sessionCount: 0, totals: {}, lastLaunched: homeFixture ? { amber: "2026-01-01 13:00:00" } : {},
              hidden: [], pinned: [] } };
          if (command === "windows_startup") {
            startup = args?.enabled ?? startup;
            return startup;
          }
          if (command === "save_settings") { Object.assign(settings, args.settings); return; }
          if (command === "achievement_overview") return { preferences, summaries: {} };
          if (command === "begin_game_launch") { launched++; phase = "waitingForProcess"; return ipcPhase(); }
          if (command === "game_launch_status") return ipcPhase();
          if (command === "cancel_game_wait") { phase = "cancelled"; return ipcPhase(); }
          if (command === "pending_recaps") return phase === "returning" && !shortRun ? [41] : [];
          if (command === "session_recap") return {
            id: 41, gameId: game.id, endedAt: "2026-01-01 12:04:05", seconds: 245, totalSeconds: 890,
            awards: awardsLoaded ? [{ id: 49, title: "Последний кристалл", hasIcon: true, rarity: 0.5 }] : [],
            earnedBefore: 3, earnedAfter: awardsLoaded ? 4 : 3, total: 4, manual: true,
            syncing: !awardsLoaded, syncError: null, completed: awardsLoaded,
          };
          if (command === "achievement_icon") return "/brand/symbol.svg";
          if (command === "audio_cue") {
            cues.push({ cue: args.cue, level: args.level, timelineMs: args.timelineMs });
            return;
          }
          if (command === "plugin:window|is_minimized") return false;
        },
      },
      launchFixture: {
        count: () => launched,
        cues: () => cues.map(sound => sound.cue),
        cueData: () => cues,
        change: (next: Phase, wasShort = false) => {
          phase = next;
          shortRun = wasShort;
          session.seen = phase === "running" || phase === "returning";
          session.status = phase === "returning" ? "completed" : "active";
          session.endedAt = phase === "returning" ? "2026-01-01 12:04:05" : null;
          emit("library-changed", {});
        },
        award: () => { awardsLoaded = true; emit("achievements-changed", { game: game.id, awards: [] }); },
      },
    });
  });
});

declare global {
  interface Window {
    launchFixture: {
      count: () => number; cues: () => string[]; award: () => void;
      cueData: () => { cue: string; level?: number; timelineMs?: number }[];
      change: (next: "running" | "returning" | "failed", short?: boolean) => void;
    };
  }
}

const play = (page: Page) => page.getByRole("button", { name: "Играть", exact: true });

test("home slots, settings and short launch return work together", async ({ page }) => {
  await page.goto("/?home-fixture=1");
  const tiles = page.locator(".strip .tile");
  const placeholders = page.locator(".strip .tile-slot");
  await expect(tiles.first()).toHaveText("Янтарь");
  await expect(placeholders).toHaveCount(5);
  expect((await tiles.first().boundingBox())?.width).toBe((await placeholders.first().boundingBox())?.width);
  await tiles.filter({ hasText: "Кристальный рубеж" }).click({ button: "right" });
  const menu = page.locator(".action-menu");
  await expect(menu.getByText(/Открыть панораму|Об игре и запуске/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Настройки", exact: true }).click();
  await page.getByRole("navigation", { name: "Категории настроек" }).getByRole("button", { name: "Общие", exact: true }).click();
  const sort = page.getByLabel("Сортировка игр на главной");
  await expect(sort).toHaveValue("recent");
  await sort.selectOption("alphabetical");
  await page.setViewportSize({ width: 960, height: 640 });
  const startup = page.getByRole("checkbox", { name: "Запускать Lumora при входе в Windows" });
  await startup.check();
  await expect(startup).toBeChecked();
  await startup.uncheck();
  await expect(startup).not.toBeChecked();
  expect(await page.evaluate(() => window.launchFixture.cues())).toEqual(expect.arrayContaining(["toggleOn", "toggleOff"]));
  await page.getByRole("button", { name: "Главная", exact: true }).click();
  await expect(tiles.first()).toHaveText("Арка");
  const home = page.locator(".home");
  await home.evaluate(node => {
    const overflow = document.createElement("div");
    overflow.style.flex = "0 0 1000px";
    node.append(overflow);
  });
  await expect(home).toHaveCSS("overflow-y", "auto");
  await play(page).click();
  await expect(home).toHaveCSS("scrollbar-width", "none");
  await page.evaluate(() => window.launchFixture.change("running"));
  await expect(page.locator(".hero-actions .primary")).toHaveText("В игре");
  await expect(home).toHaveCSS("overflow-y", "hidden");
  await page.evaluate(() => window.launchFixture.change("returning", true));
  await expect(play(page)).toBeEnabled();
  await expect(home).toHaveCSS("overflow-y", "auto");
  await expect(page.getByRole("complementary", { name: "Итоги игровой сессии" })).toHaveCount(0);
});

test("the original title flies to the center then returns after process exit", async ({ page }) => {
  await page.goto("/");
  const title = page.locator(".wordmark-content");
  const initial = (await title.boundingBox())!;
  await play(page).click();
  await expect.poll(() => page.evaluate(() => window.launchFixture.count())).toBe(1);
  await expect(page.getByText("Ожидаем игровой процесс")).toBeVisible();
  await expect.poll(async () => {
    const box = (await title.boundingBox())!;
    return Math.abs(box.x + box.width / 2 - 720);
  }).toBeLessThan(6);
  const settled = (await title.boundingBox())!;
  expect(settled.x).toBeGreaterThan(initial.x + 50);
  await page.evaluate(() => window.launchFixture.change("running"));
  await expect(page.locator(".hero-actions .primary")).toHaveText("В игре");
  await expect(page.locator(".app")).toHaveAttribute("data-launch-scene", "enter");
  await expect(page.locator(".launch-status")).toHaveCount(0);
  await expect(page.locator(".top")).toHaveCSS("opacity", "0");
  const held = (await title.boundingBox())!;
  expect(Math.abs(held.x + held.width / 2 - 720)).toBeLessThan(6);
  await page.evaluate(() => window.launchFixture.change("returning"));
  await expect(page.locator('.app[data-launch-scene="reveal"]')).toBeVisible();
  const recap = page.getByRole("complementary", { name: "Итоги игровой сессии" });
  await expect(recap.getByText("С возвращением!")).toBeVisible();
  await expect(recap.getByText(/уточняет достижения Steam/)).toBeVisible();
  await page.evaluate(() => window.launchFixture.award());
  await expect(recap.getByText("Последний кристалл")).toBeVisible();
  await expect(recap.getByText("Легендарное")).toBeVisible();
  await expect(recap.getByText("3 → 4 / 4")).toBeVisible();
  expect(await page.evaluate(() => window.launchFixture.cues())).toEqual(expect.arrayContaining([
    "gameLaunch", "gameReturn", "gameCompletion",
  ]));
  await recap.getByRole("button", { name: "Закрыть итоги" }).click();
  await page.getByRole("button", { name: "Статистика", exact: true }).click();
  await page.getByRole("combobox", { name: "Период", exact: true }).selectOption("all");
  await page.getByRole("button", { name: "История", exact: true }).click();
  await page.getByRole("button", { name: "Итоги сессии Кристальный рубеж", exact: true }).click();
  await expect(recap.getByText("Последний кристалл")).toBeVisible();
});

test("reduced motion retains cancellation and recoverable failure", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await play(page).click();
  await expect(page.locator(".launch-view")).toHaveAttribute("data-mode", "off");
  await expect(page.locator(".app")).not.toHaveAttribute("data-launch-scene");
  await page.keyboard.press("Escape");
  await expect(page.getByText("Ожидание игрового процесса отменено.")).toBeVisible();
  await play(page).click();
  await page.evaluate(() => window.launchFixture.change("failed"));
  await expect(page.getByRole("alert")).toContainText("не обнаружила игровой процесс");
  await page.getByRole("button", { name: "Повторить" }).click();
  await expect.poll(() => page.evaluate(() => window.launchFixture.count())).toBe(3);
});

test("return leaves the open tab and restores results when the user refocuses Lumora", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await play(page).click();
  await expect(page.getByText("Ожидаем игровой процесс")).toBeVisible();
  await page.evaluate(() => window.launchFixture.change("running"));
  await page.getByRole("button", { name: "Библиотека", exact: true }).click();
  await page.evaluate(() => {
    const focus = document.hasFocus.bind(document);
    document.hasFocus = () => false;
    window.addEventListener("lumora:test-focus", () => {
      document.hasFocus = focus;
      window.dispatchEvent(new Event("focus"));
    }, { once: true });
    window.dispatchEvent(new Event("blur"));
    window.launchFixture.change("returning");
  });
  const recap = page.getByRole("complementary", { name: "Итоги игровой сессии" });
  await expect(recap).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event("lumora:test-focus")));
  await expect(recap.getByText("С возвращением!")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Библиотека", exact: true })).toBeVisible();
  await expect(page.locator(".app")).not.toHaveAttribute("data-launch-scene");
});

test("fast mode uses the same short timeline for the title and launch sound", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Настройки", exact: true }).click();
  await page.getByRole("navigation", { name: "Категории настроек" }).getByRole("button", { name: "Запуск игр", exact: true }).click();
  await page.getByRole("button", { name: "Ускоренная", exact: true }).click();
  await page.getByRole("slider", { name: "Громкость запуска игры" }).press("End");
  await page.getByRole("slider", { name: "Громкость возвращения" }).press("Home");
  await page.getByRole("button", { name: "Прослушать возвращение", exact: true }).click();
  await page.getByRole("button", { name: "Главная", exact: true }).click();
  await play(page).click();
  await expect(page.locator(".launch-view")).toHaveAttribute("data-mode", "fast");
  await expect(page.locator(".app")).toHaveCSS("--launch-time", "300ms");
  expect(await page.evaluate(() => window.launchFixture.cueData())).toEqual(expect.arrayContaining([
    { cue: "gameLaunch", level: 100, timelineMs: 300 }, { cue: "gameReturn", level: 0 },
  ]));
});

test("atmosphere preview, local themes, gamepad and launch lifecycle", async ({page}) => {
  await page.goto("/?atmosphere");
  const canvas = page.locator(".air canvas");
  const editor = page.locator(".air-editor");
  async function open() {
    await page.locator(".tile").first().click({button:"right"});
    await page.locator(".action-menu").getByText("Оформление").click();
    await page.locator(".air-entry").click();
  }
  await open();
  await editor.getByRole("button",{name:"Зима",exact:true}).click();
  await expect(canvas).toHaveCount(1);
  await editor.getByText("Без эффектов").first().click();
  await expect(canvas).toHaveCount(0);
  await editor.getByText("К эффектам").click();
  await editor.getByText("Мои стили").click();
  await editor.getByText("Сохранить стиль").click();
  await editor.getByText("Создать копию").click();
  await expect(editor.locator("option")).toHaveCount(3);
  await editor.getByText("Экспорт",{exact:true}).click();
  await expect(editor.getByRole("status")).toHaveText("Стиль экспортирован.");
  const theme = await page.evaluate(()=>sessionStorage.theme);
  const file = editor.locator("input[type=file]");
  const upload = (value:string) => file.setInputFiles({name:"test.lumoratheme",mimeType:"application/json",buffer:Buffer.from(value)});
  await upload("invalid");
  await expect(editor.getByRole("status")).toContainText("повреждён");
  await upload(theme);
  await expect(editor.getByRole("status")).toContainText("просмотра");
  await editor.getByText("Отмена").click();
  expect(await page.evaluate(()=>sessionStorage.profile)).toBeUndefined();
  await page.keyboard.press("Escape");
  await page.keyboard.press("F10");
  await expect(page.locator(".gamepad-mode")).toHaveCount(1);
  await open();
  await editor.getByText("Мои стили").click();
  await editor.getByLabel("Сохранённые стили").selectOption("0");
  const range = editor.getByLabel("Интенсивность стиля");
  await range.focus();
  await page.keyboard.press("ArrowRight");
  await expect(range).toHaveValue("46");
  await editor.getByText("Применить",{exact:true}).click();
  await expect(editor).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(canvas).toHaveCount(1);
  await page.reload();
  await expect(canvas).toHaveAttribute("data-fps","30");
  await play(page).click();
  await page.evaluate(() => window.launchFixture.change("running"));
  await expect(canvas).toHaveCount(0);
  await page.evaluate(() => window.launchFixture.change("returning", true));
  await expect(canvas).toHaveCount(1);
  await page.getByRole("button",{name:"Настройки",exact:true}).click();
  await expect(canvas).toHaveCount(0);
  await page.getByRole("navigation",{name:"Категории настроек"}).getByText("Оформление",{exact:true}).click();
  await page.getByLabel("Включить атмосферу игр").uncheck();
  await page.getByRole("button",{name:"Главная",exact:true}).click();
  await expect(play(page)).toBeVisible();
  await page.waitForTimeout(500);
  await expect(canvas).toHaveCount(0);
});
