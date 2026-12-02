import { test, expect } from "@playwright/test";
import { mkdirSync } from "node:fs";
const shots = "docs/screenshots";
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
  await page.getByLabel("Виджеты на главной").uncheck();
  await page.getByRole("button", { name: "Быстрая", exact: true }).click();
  await page.reload();
  await expect(page.locator(".widget")).toHaveCount(0);
  await page.getByRole("button", { name: "Настройки", exact: true }).click();
  await expect(page.getByRole("button", { name: "Быстрая" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByLabel("Виджеты на главной").check();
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
            : 1,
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
