import { mkdir } from "node:fs/promises";
import { expect, test } from "@playwright/test";

test.use({ timezoneId: "America/New_York" });

test("uses local days, filters the dashboard and keeps history navigable in Gamepad Mode", async ({ page }) => {
  const pageErrors: Error[] = [];
  page.on("pageerror", error => pageErrors.push(error));
  await page.clock.setFixedTime(new Date("2026-12-04T17:00:00Z"));
  await page.addInitScript(() => {
    const game = { id: "fixture", title: "Кристальный рубеж", subtitle: "", description: "", genre: "Приключения",
      year: "", accent: "#bc91ef", hero: "/art/rpg.webp", cover: "/art/rpg-cover.webp", favorite: false, wordmark: "", chapter: "" };
    const second = { ...game, id: "space", title: "Дальняя орбита", genre: "Симулятор", hero: "/art/space.webp", cover: "/art/space-cover.webp" };
    const artwork = { fixture: { matchId: null, assets: {
      icon: { thumbnail: "a".repeat(64) + "-thumb.webp" },
      wide: { thumbnail: "b".repeat(64) + "-thumb.webp" },
    } } };
    const preferences = { enabled: true, rarity: true, completedFrame: true };
    const overview = { preferences, summaries: { fixture: { total: 10, earned: 9 }, space: { total: 3, earned: 3 } } };
    const artifact = { id: 49, gameId: game.id, title: "Первый свет", rarity: 3.6, date: 1796396400, hasIcon: true };
    const history = Array.from({ length: 80 }, (_, i) => ({ id: 200 - i, gameId: i % 2 ? second.id : game.id,
      start: 1796396400 - i * 5400, seconds: 5400, status: "completed", awardCount: i === 0 ? 1 : 0,
      awardTitles: i === 0 ? ["Первый свет"] : [], canRecap: true }));
    let durationDays: number[] = [];
    sessionStorage.setItem("lumora.boot", "1");
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } },
        transformCallback: () => 1,
        convertFileSrc: (path: string) => path.includes("a".repeat(64)) ? "/brand/tray.svg" : "/art/rpg.webp",
        invoke: async (command: string, args?: {
          days: { start: number; bands: [number, number, number, number] }[];
          filter: { games?: string[]; before?: [number, number] };
        }) => {
          if (command === "plugin:path|resolve_directory") return "/fixture";
          if (command === "bootstrap") return { games: [game, second], selectedId: game.id, artwork, appearance: {},
            settings: { startup: "off", adaptiveColors: true, glass: true },
            library: { entries: {}, sessions: [], pinned: [], hidden: [],
              collections: [{ id: "a", name: "В поездку", gameIds: [game.id] }, { id: "b", name: "Избранное", gameIds: [game.id] }],
              totalSeconds: 108000, sessionCount: 80, lastLaunched: { fixture: "2026-12-04 14:00:00", space: "2026-12-02 14:00:00" },
              totals: { fixture: { seconds: 86400, count: 40, lastPlayed: "2026-12-04 14:00:00" },
                space: { seconds: 21600, count: 40, lastPlayed: "2026-12-02 14:00:00" } } } };
          if (command === "update_info") return { version: "0.2.1-beta.2", releases: null };
          if (command === "achievement_overview") return overview;
          if (command === "achievement_preview") return [];
          if (command === "achievement_icon") return "/brand/symbol.svg";
          if (command === "achievement_stats") return { totals: [{ method: "manual", earned: 4, unknownDate: 1 },
            { method: "automatic", earned: 8, unknownDate: 0 }], rarityCounts: [2, 4, 3, 2, 1], history: [] };
          if (command === "statistics_origin") return 1772863200;
          if (command === "statistics_activity" && args) {
            durationDays = args.days.map(day => day.bands[3] - day.start);
            const days = args.days.map((_, i) => ({
              seconds: i % 4 === 0 ? 0 : (i % 4) * 1600 + 600, starts: i % 4 > 0 ? 1 : 0, earned: i % 7 === 0 ? 1 : 0,
            }));
            const seconds = days.reduce((sum, day) => sum + day.seconds, 0);
            const sessions = days.reduce((sum, day) => sum + day.starts, 0);
            return { days, seconds, sessions, firstLaunches: 2, bands: [0, 250, 1100, Math.max(0, seconds - 1350)],
              longest: [{ ...history[0], start: args.days.at(-1)!.start + 3600 }],
              currentStreak: 3, longestStreak: 3,
              games: { fixture: { seconds: seconds * .7, sessions: Math.ceil(sessions * .7), lastStart: 1796396400 },
                space: { seconds: seconds * .3, sessions: Math.floor(sessions * .3), lastStart: 1796220000 } } };
          }
          if (command === "statistics_earned") return [artifact];
          if (command === "statistics_history") return { entries: history.filter(item => !args?.filter.games || args.filter.games.includes(item.gameId)),
            next: args?.filter.before ? null : [1796000000, 120] };
          if (command === "test_day_lengths") return durationDays;
          return null;
        },
      },
    });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Статистика", exact: true }).click();
  const stats = page.locator(".stats-page");
  await expect(stats.getByRole("heading", { name: "Статистика", exact: true })).toBeVisible();
  await expect(stats.getByRole("button", { name: /Кристальный рубеж/ }).first()).toBeVisible();
  const period = stats.getByRole("combobox", { name: "Период", exact: true });
  await mkdir("tmp/stats", { recursive: true });
  await page.screenshot({ path: "tmp/stats/overview.png", animations: "disabled" });
  await stats.getByRole("button", { name: "Линейный график" }).click();
  await expect(stats.locator(".stats-chart-line")).toBeVisible();
  await stats.getByRole("combobox", { name: "Группировка времени" }).selectOption("collections");
  const groups = stats.locator(".stats-donut-legend");
  await expect(groups.getByRole("button", { name: "В поездку 35%" })).toBeVisible();
  await expect(groups.getByRole("button", { name: "Избранное 35%" })).toBeVisible();
  await expect(groups.getByRole("button", { name: "Без коллекции 30%" })).toBeVisible();

  await period.selectOption("all");
  await expect(stats.locator(".stats-kpi").filter({ hasText: "Общее игровое время" })).toContainText("30 ч 0 мин");
  await period.selectOption("custom");
  await stats.getByRole("textbox", { name: "Начало периода" }).fill("2026-03-07");
  await stats.getByRole("textbox", { name: "Конец периода" }).fill("2026-03-09");
  await expect.poll(() => page.evaluate(() => window.__TAURI_INTERNALS__.invoke("test_day_lengths")))
    .toEqual([86400, 82800, 86400]);

  await stats.getByRole("button", { name: "Активность", exact: true }).click();
  await expect(stats.getByRole("heading", { name: "Календарь активности" })).toBeVisible();
  await page.keyboard.press("F10");
  await expect(page.locator(".gamepad-mode")).toBeVisible();
  const day = stats.locator(".stats-calendar-day[aria-label]").last();
  await day.focus();
  await page.keyboard.press("Enter");
  await expect(stats.getByRole("heading", { name: "Игровые сессии" })).toBeVisible();
  await expect(stats.getByRole("button", { name: /Первый свет/ })).toBeVisible();
  await stats.getByRole("heading", { name: "Календарь активности" }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: "tmp/stats/calendar-gamepad.png", animations: "disabled" });

  await stats.getByRole("button", { name: "История", exact: true }).click();
  await expect(stats.locator(".stats-history-row").first()).toBeVisible();
  const historyIcon = stats.locator(".stats-history-game img").first();
  await expect(historyIcon).toHaveAttribute("src", "/brand/tray.svg");
  await expect(historyIcon).toHaveCSS("aspect-ratio", "1 / 1");
  expect(await stats.locator(".stats-history-row").count()).toBeLessThan(25);
  await stats.getByRole("textbox", { name: "Поиск в истории" }).fill("Дальняя");
  await expect(stats.locator(".stats-history-row").first()).toContainText("Дальняя орбита");
  await expect(historyIcon).toHaveAttribute("src", "/brand/symbol.svg");
  await stats.getByRole("button", { name: "Достижения", exact: true }).click();
  await expect(stats.getByRole("heading", { name: "Близки к 100%" })).toBeVisible();
  await expect(stats.getByRole("heading", { name: "Завершённые игры", exact: true })).toBeVisible();
  expect(pageErrors).toEqual([]);
});
