import { test, expect } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";
import type { Game } from "../src/lib/platform";
const shots = "docs/screenshots";

test("the carousel frame clears both edges when scrolling to the first or last game", async ({ page }) => {
  const catalog = JSON.parse(readFileSync(new URL("../src/lib/demo-library.json", import.meta.url), "utf8")) as Game[];
  const games = [...catalog, ...catalog.slice(0, 2).map(game => ({
    ...game, id: game.id + "-extra", title: game.title + " 2",
  }))];
  await page.addInitScript(games => {
    sessionStorage.setItem("lumora.boot", "1");
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } },
        transformCallback: () => 1,
        invoke: async (command: string) => command === "bootstrap" ? {
          games, selectedId: games[0].id, settings: { startupSound: false },
          library: { entries: {}, collections: [], sessions: [], totals: {},
            totalSeconds: 0, sessionCount: 0, pinned: [], hidden: [] },
        } : undefined,
      },
    });
  }, games);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 960, height: 640 });
  await page.goto("/");
  const strip = page.locator(".strip");
  const edge = (side: "left" | "right") => strip.evaluate((node, side) => {
    const frame = node.getBoundingClientRect();
    const card = node.querySelector('[aria-pressed="true"]')!.getBoundingClientRect();
    return side === "left" ? card.left - frame.left : frame.right - card.right;
  }, side);
  await expect(strip.locator(".tile").first()).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => edge("left")).toBeGreaterThanOrEqual(13);
  await page.keyboard.press("ArrowLeft");
  await expect(strip.locator(".tile").last()).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => edge("right")).toBeGreaterThanOrEqual(13);
  await page.keyboard.press("ArrowRight");
  await expect(strip.locator(".tile").first()).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => edge("left")).toBeGreaterThanOrEqual(13);
});

test("header follows the game accent and fades to the default on another tab", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".boot")).toHaveCount(0);
  const header = page.locator(".top");
  const standard = await header.evaluate(node => getComputedStyle(node).borderBottomColor);
  await page.locator(".tile").filter({ hasText: "WesternGame" }).click();
  await expect(header).not.toHaveCSS("border-bottom-color", standard);
  const samples = await header.evaluate(async node => {
    const read = () => getComputedStyle(node).borderBottomColor;
    await new Promise(resolve => setTimeout(resolve, 380));
    const game = read();
    const library = Array.from(node.querySelectorAll("button")).find(button => button.textContent === "Библиотека");
    library?.click();
    const frames = new Set<string>();
    const start = performance.now();
    while (performance.now() - start < 460) {
      await new Promise(requestAnimationFrame);
      frames.add(read());
    }
    return { game, frames: [...frames], final: read() };
  });
  expect(samples.game).not.toBe(standard);
  expect(samples.frames.some(frame => frame !== samples.game && frame !== standard)).toBeTruthy();
  expect(samples.final).toBe(standard);
});
test("quality presets update only visual settings and persist across reload", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Настройки", exact: true }).click();
  await expect(page.locator(".top")).toHaveCSS("backdrop-filter", /blur\([1-9][\d.]*px\) saturate/);
  await page.getByRole("navigation", { name: "Категории настроек" }).getByRole("button", { name: "Интерфейс", exact: true }).click();
  await page.getByRole("button", { name: "Минимальный", exact: true }).click();
  await expect(page.getByLabel("Живые фоны игр", { exact: true })).not.toBeChecked();
  await expect(page.getByLabel("Стеклянные панели", { exact: true })).not.toBeChecked();
  await expect(page.locator(".top")).toHaveCSS("backdrop-filter", "none");
  await page.getByRole("navigation", { name: "Категории настроек" }).getByRole("button", { name: "Анимации", exact: true }).click();
  await expect(page.getByLabel("Звук заставки Lumora", { exact: true })).toBeChecked();
  await page.getByRole("navigation", { name: "Категории настроек" }).getByRole("button", { name: "Оформление", exact: true }).click();
  await expect(page.getByRole("slider", { name: "Интенсивность параллакса" })).toHaveValue("0");
  await page.reload();
  await page.getByRole("button", { name: "Настройки", exact: true }).click();
  await page.getByRole("navigation", { name: "Категории настроек" }).getByRole("button", { name: "Интерфейс", exact: true }).click();
  await expect(page.getByRole("button", { name: "Минимальный" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Максимальный", exact: true }).click();
  await page.getByRole("navigation", { name: "Категории настроек" }).getByRole("button", { name: "Оформление", exact: true }).click();
  await expect(page.getByRole("slider", { name: "Интенсивность параллакса" })).toHaveValue("50");
  await expect(page.getByLabel("Живые фоны игр", { exact: true })).toBeChecked();
});
test("parallax follows the pointer and respects the saved intensity and reduced motion", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".boot")).toHaveCount(0);
  await page.getByRole("button", { name: "Настройки", exact: true }).click();
  await page.getByRole("navigation", { name: "Категории настроек" }).getByRole("button", { name: "Оформление", exact: true }).click();
  await page.getByRole("slider", { name: "Интенсивность параллакса" }).press("End");
  await page.getByRole("button", { name: "Главная", exact: true }).click();
  const backdrop = page.locator(".backdrop-position");
  await page.mouse.move(1250, 700);
  await expect.poll(() => backdrop.evaluate(node => new DOMMatrix(getComputedStyle(node).transform).m41)).toBeGreaterThan(7);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(() => backdrop.evaluate(node => new DOMMatrix(getComputedStyle(node).transform).m41)).toBeCloseTo(0);
  await page.reload();
  await page.getByRole("button", { name: "Настройки", exact: true }).click();
  await page.getByRole("navigation", { name: "Категории настроек" }).getByRole("button", { name: "Оформление", exact: true }).click();
  await expect(page.getByRole("slider", { name: "Интенсивность параллакса" })).toHaveValue("100");
});
test("eight complete games, selection, favorites and search survive reload", async ({
  page,
}) => {
  const faults: string[] = [];
  page.on("pageerror", (e) => faults.push(e.message));
  await page.goto("/");
  await expect(page.locator(".boot")).toHaveCount(0);
  const cards = page.locator(".tile");
  await expect(cards).toHaveCount(8);
  for (const card of await cards.all()) {
    await card.click();
    await expect(page.locator(".hero-copy h1")).toHaveText(
      await card.innerText(),
    );
    await expect
      .poll(() =>
        page
          .locator(".backdrop img")
          .last()
          .evaluate((img) => (img as HTMLImageElement).naturalWidth),
      )
      .toBeGreaterThan(0);
  }
  await cards.nth(2).click({ button: "right" });
  await page.getByRole("button", { name: "В избранное", exact: true }).click();
  await page.reload();
  await expect(page.locator(".hero-copy h1")).toHaveText("SpaceGame");
  await expect(page.locator(".tile[aria-pressed='true'] .tile-heart")).toHaveCSS("filter", /drop-shadow/);
  await page.getByRole("button", { name: "Коллекции", exact: true }).click();
  await expect(page.locator(".poster")).toHaveCount(1);
  await expect(page.locator(".poster")).toContainText("SpaceGame");
  await page.keyboard.press("Control+f");
  await page.getByRole("textbox", { name: "Поиск игр" }).fill("horror");
  await expect(page.locator(".poster")).toHaveCount(1);
  await page.locator(".poster").click();
  await expect(page.locator(".hero-copy h1")).toHaveText("HorrorGame");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".hero-copy h1")).toHaveText("RPGGame");
  expect(faults).toEqual([]);
});
test("panorama, appearance preferences and minimum window", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page
    .getByRole("button", { name: "Открыть панораму", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await page.getByRole("button", { name: "Настройки", exact: true }).click();
  await page.getByRole("navigation", { name: "Категории настроек" }).getByRole("button", { name: "Интерфейс", exact: true }).click();
  await page.getByLabel("Виджеты на главной", { exact: true }).uncheck();
  await page.getByRole("navigation", { name: "Категории настроек" }).getByRole("button", { name: "Анимации", exact: true }).click();
  await page.getByRole("button", { name: "Быстрая", exact: true }).click();
  await page.reload();
  await expect(page.locator(".widget")).toHaveCount(0);
  await page.getByRole("button", { name: "Настройки", exact: true }).click();
  await page.getByRole("navigation", { name: "Категории настроек" }).getByRole("button", { name: "Анимации", exact: true }).click();
  await expect(page.getByRole("button", { name: "Быстрая" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("navigation", { name: "Категории настроек" }).getByRole("button", { name: "Интерфейс", exact: true }).click();
  await page.getByLabel("Виджеты на главной", { exact: true }).check();
  await page.getByRole("button", { name: "Главная", exact: true }).click();
  await page.setViewportSize({ width: 960, height: 640 });
  const last = await page.locator(".widget").last().boundingBox();
  expect(last!.y + last!.height).toBeLessThanOrEqual(640);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    960,
  );
  await expect(
    page.getByRole("button", { name: "Открыть панораму", exact: true }),
  ).toBeInViewport();
});
test("failed media still reaches home; stored settings failure reports degraded mode", async ({
  page,
}) => {
  await page.route("**/art/*.webp", (route) => route.abort());
  await page.goto("/");
  await expect(page.locator(".boot")).toHaveCount(0);
  await expect(page.locator(".hero-copy h1")).toHaveText("RPGGame");
  await page.evaluate(() => localStorage.setItem("lumora.preview.v1", "{"));
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("без сохранения");
  await page.getByRole("button", { name: "Следующая игра" }).click();
  await expect(page.locator(".hero-copy h1")).toHaveText("WesternGame");
});
test("startup arrives at the header; capture desktop and library", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const distances: number[] = [];
    Object.assign(window, { lumoraTravelSamples: distances });
    function sample() {
      const star = document
        .querySelector(".travelling-star")
        ?.getBoundingClientRect();
      const target = document
        .querySelector(".logo-slot")
        ?.getBoundingClientRect();
      if (star && target)
        distances.push(Math.hypot(star.x - target.x, star.y - target.y));
      if (star || distances.length === 0) requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  });
  await page.goto("/");
  await expect(page.locator(".travelling-star")).toBeVisible();
  await expect(page.locator(".boot")).toHaveCount(0);
  await expect(page.locator(".logo-slot img")).toBeVisible();
  const distances = await page.evaluate(
    () =>
      (window as Window & { lumoraTravelSamples: number[] })
        .lumoraTravelSamples,
  );
  expect(distances[0]).toBeGreaterThan(400);
  expect(distances.some((d) => d > 100 && d < 350)).toBe(true);
  expect(Math.min(...distances)).toBeLessThan(15);
  await expect(page.locator(".backdrop img")).toHaveJSProperty(
    "complete",
    true,
  );
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: shots + "/desktop-preview.png" });
  await page.getByRole("button", { name: "Библиотека", exact: true }).click();
  await page
    .locator(".poster img")
    .evaluateAll((nodes) =>
      Promise.all(nodes.map((n) => (n as HTMLImageElement).decode())),
    );
  await expect(page.locator(".library-grid article").last()).toHaveCSS(
    "opacity",
    "1",
  );
  await page.screenshot({ path: shots + "/library.png" });
});

test("library animates cards and respects reduced motion", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".boot")).toHaveCount(0);
  await page.evaluate(() => {
    const samples: number[] = [];
    Object.assign(window, { libraryOpacity: samples });
    const started = performance.now();
    function sample() {
      const card = document.querySelector(".library-grid article:last-child");
      if (card) samples.push(Number(getComputedStyle(card).opacity));
      if (performance.now() - started < 1000) requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  });
  await page.getByRole("button", { name: "Библиотека", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as Window & { libraryOpacity: number[] }).libraryOpacity.some(
          (v) => v > 0 && v < 1,
        ),
      ),
    )
    .toBe(true);
  await page.getByLabel("Вид", { exact: true }).selectOption("list");
  await expect(page.locator(".grid-list .poster")).toHaveCount(8);
  await page.getByLabel("Сортировка", { exact: true }).selectOption("title");
  await expect(page.locator(".poster").first()).toContainText("CyberGame");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("button", { name: "Главная", exact: true }).click();
  await page.getByRole("button", { name: "Библиотека", exact: true }).click();
  await expect(page.locator(".library-grid article").last()).toHaveCSS(
    "opacity",
    "1",
  );
});

test("large library keeps only visible cards mounted", async ({ page }) => {
  await page.addInitScript(() => {
    const games = Array.from({ length: 1200 }, (_, i) => ({
      id: String(i),
      title: "Игра " + i,
      subtitle: "",
      description: "",
      genre: "Тест",
      year: "",
      accent: "#c4b5fd",
      hero: "/art/local-game.svg",
      cover: "/art/local-game.svg",
      favorite: false,
      wordmark: "local",
      chapter: "",
    }));
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } },
        transformCallback: () => 1,
        invoke: async (command: string) =>
          command === "bootstrap"
            ? {
                games,
                selectedId: "0",
                settings: {
                  startup: "off",
                  reducedMotion: false,
                  transitions: true,
                  adaptiveColors: true,
                  glass: true,
                  showWidgets: true,
                  startupSound: false,
                  uiScale: 100,
                },
                library: {
                  entries: {},
                  collections: [],
                  sessions: [],
                  totalSeconds: 0,
                  sessionCount: 0,
                  totals: {},
                  pinned: [],
                  hidden: [],
                },
              }
            : command === "achievement_overview" ? undefined : 1,
      },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Библиотека", exact: true }).click();
  await expect(page.locator(".poster").first()).toContainText("Игра 0");
  expect(await page.locator(".poster").count()).toBeLessThan(90);
  await page.locator(".page").evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await expect(page.locator(".poster").last()).toContainText("Игра 1199");
  expect(await page.locator(".poster").count()).toBeLessThan(90);
});

test("artwork studio disambiguates SteamGridDB matches and saves without exposing a key", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const settings = {
      startup: "off",
      reducedMotion: false,
      transitions: true,
      adaptiveColors: true,
      glass: true,
      showWidgets: false,
      startupSound: false,
      uiScale: 100,
      coverMotion: "selected",
    };
    let artwork: Record<
      string,
      { matchId: number; assets: Record<string, unknown> }
    > = {};
    let searchFor = "";
    let keySaved = false;
    const cancelled: string[] = [];
    Object.assign(window, {
      isTauri: true,
      artCalls: {
        get searchFor() {
          return searchFor;
        },
        get keySaved() {
          return keySaved;
        },
        cancelled,
      },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } },
        transformCallback: () => 1,
        convertFileSrc: () => "/art/rpg-cover.webp",
        invoke: async (command: string, args: Record<string, unknown> = {}) => {
          if (command === "bootstrap")
            return {
              games: [
                {
                  id: "local",
                  title: "Half-Life",
                  subtitle: "",
                  description: "",
                  genre: "",
                  year: "",
                  accent: "#c4b5fd",
                  hero: "/art/rpg.webp",
                  cover: "/art/rpg-cover.webp",
                  favorite: false,
                  wordmark: "local",
                  chapter: "",
                },
              ],
              settings,
              selectedId: "local",
              artwork,
              library: {
                entries: {},
                collections: [],
                sessions: [],
                totals: {},
                pinned: [],
                hidden: [],
                totalSeconds: 0,
                sessionCount: 0,
              },
            };
          if (command === "plugin:path|resolve_directory")
            return "C:\\fixture-data";
          if (command === "art_key_status") return false;
          if (command === "achievement_overview") return undefined;
          if (command === "art_set_key") {
            keySaved = typeof args.key === "string";
            return;
          }
          if (command === "art_search") {
            searchFor = String(args.query);
            return [
              { id: 14, name: "Half-Life: Source", verified: true },
              { id: 22, name: "Half-Life 2", verified: true },
            ];
          }
          if (command === "art_cancel") {
            cancelled.push(String(args.ticket));
            return;
          }
          if (command === "art_bind") {
            artwork = { local: { assets: {}, matchId: Number(args.game) } };
            return artwork;
          }
          if (command === "art_gallery")
            return {
              hasMore: false,
              choices: [
                {
                  token: "steam-original",
                  provider: "steam",
                  providerId: "220:1x",
                  preview: "/art/rpg-cover.webp",
                  width: 600,
                  height: 900,
                  mime: "image/webp",
                  credit: null,
                },
                {
                  token: "asset-ticket",
                  provider: "steamgriddb",
                  providerId: "42",
                  preview: "/art/space-cover.webp",
                  width: 600,
                  height: 900,
                  mime: "image/webp",
                  credit: "Авторы теста",
                },
              ],
            };
          if (command === "art_apply") {
            if (args.token !== "asset-ticket") throw Error("Wrong token");
            const hash = "a".repeat(64);
            artwork = {
              local: {
                ...artwork.local,
                assets: {
                  grid: {
                    provider: "steamgriddb",
                    providerId: "42",
                    file: hash + "-full.webp",
                    thumbnail: hash + "-thumb.webp",
                    animation: null,
                    credit: "Авторы теста",
                  },
                },
              },
            };
            return artwork;
          }
          return 1;
        },
      },
    });
  });
  await page.goto("/");
  await expect(page.locator(".boot")).toHaveCount(0);
  await page.getByRole("button", { name: "Действия с игрой" }).click();
  await page.getByRole("button", { name: "Оформление", exact: true }).click();
  await expect(
    page.getByText("Для поиска в каталоге укажите ваш ключ SteamGridDB."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Открыть настройки" }).click();
  await page
    .getByLabel("Ключ API SteamGridDB")
    .fill("fixture-not-an-actual-key-value");
  await page.getByRole("button", { name: "Сохранить ключ" }).click();
  await expect(page.getByLabel("Ключ API SteamGridDB")).toHaveValue("");
  await page.getByRole("button", { name: "Главная", exact: true }).click();
  await page.getByRole("button", { name: "Действия с игрой" }).click();
  await page.getByRole("button", { name: "Оформление", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Оформление игры" });
  const visual = editor.getByText("Оформление главного экрана", { exact: true });
  await visual.click();
  const preview = editor.getByRole("figure", { name: "Предпросмотр оформления" });
  await expect(preview).toBeVisible();
  await editor.getByRole("slider", { name: "Масштаб фона" }).press("End");
  await expect(preview.locator(".backdrop-media")).toHaveAttribute("style", /scale\(1\.5/);
  await editor.getByRole("checkbox", { name: "Логотип по центру блока" }).check();
  await expect(preview).toHaveAttribute("data-centered", "true");
  await visual.click();
  await expect(preview).toHaveCount(0);
  await editor.getByLabel("Поиск игры в SteamGridDB").fill("Half-Life 2");
  await expect(
    editor.getByRole("button", { name: /Half-Life: Source/ }),
  ).toBeVisible();
  await editor.getByRole("button", { name: /Half-Life 2/ }).click();
  await expect(editor.locator(".art-result").first()).toContainText(
    "Оригинал Steam",
  );
  await editor.getByRole("button", { name: /Авторы теста/ }).click();
  await expect(
    editor.getByText("Изображение сохранено и доступно офлайн."),
  ).toBeVisible();
  await expect(editor.getByText("Автор: Авторы теста")).toBeVisible();
  const calls = await page.evaluate(
    () =>
      (
        window as Window & {
          artCalls: {
            searchFor: string;
            keySaved: boolean;
            cancelled: string[];
          };
        }
      ).artCalls,
  );
  expect(calls.searchFor).toBe("Half-Life 2");
  expect(calls.keySaved).toBe(true);
  expect(calls.cancelled.length).toBeGreaterThan(0);
});
