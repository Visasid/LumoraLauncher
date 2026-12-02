import { expect, test } from "@playwright/test";

test("achievements shelter spoilers, virtualize a large catalog, and filter completed games", async ({ page }) => {
  await page.addInitScript(() => {
    const settings = { startup: "off", reducedMotion: true, transitions: false, adaptiveColors: true, glass: true,
      showWidgets: true, startupSound: false, uiScale: 100, coverMotion: "off" };
    const preferences = { enabled: true, automatic: false, sessionMinutes: 10, cacheHours: 12, rarityDays: 7, rarity: true,
      spoilers: true, rareEffects: true, frames: true, cardProgress: true, hideEmpty: false, notifications: true,
      toastSeconds: 5, toastPosition: "bottomRight", sound: false, volume: 0,
      minimumRarity: 0, muteWhenPlaying: false, systemWhenHidden: false, retryOffline: true };
    const game = { id: "local", title: "Испытание", subtitle: "", description: "", genre: "Приключения",
      year: "", accent: "#c4b5fd", hero: "/art/rpg.webp", cover: "/art/rpg-cover.webp", favorite: false, wordmark: "local", chapter: "" };
    const other = { ...game, id: "other", title: "Финал" };
    const summary = { total: 1500, earned: 0, widget: true, officialTotal: 1500, officialEarned: 0, customized: false, completedAt: null };
    const done = { ...summary, total: 2, earned: 2, officialEarned: 2, officialTotal: 2 };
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
        invoke: async (command: string) => {
          if (command === "bootstrap") return { games: [game, other], selectedId: game.id, settings, artwork: {},
            library: { entries: {}, collections: [], sessions: [], totalSeconds: 0, sessionCount: 0, totals: {}, pinned: [], hidden: [] } };
          if (command === "achievement_overview") return { preferences, summaries: { local: summary, other: done } };
          if (command === "achievement_detail") return { binding, summary, entries,
            sync: { schemaAt: null, rarityAt: null, progressAt: null, attemptAt: null, error: null } };
          if (command === "achievement_preview") return [];
          if (command === "art_key_status") return false;
          return 1;
        },
      },
    });
  });
  await page.goto("/");
  await page.locator(".ach-widget").click();
  const panel = page.getByRole("dialog", { name: "Достижения игры" });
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
  await page.getByLabel("Фильтр игр по достижениям").selectOption("complete");
  await expect(page.locator(".poster")).toHaveCount(1);
  await expect(page.locator(".poster")).toContainText("Финал");
  await expect(page.locator(".poster")).toHaveAttribute("data-completed", "true");
  await page.getByRole("button", { name: "Коллекции", exact: true }).click();
  await page.getByLabel("Коллекция", { exact: true }).selectOption("__achievement_complete");
  await expect(page.locator(".poster")).toContainText("Финал");
});
