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
      const star = document.querySelector(".travelling-star")?.getBoundingClientRect();
      const target = document.querySelector(".logo-slot")?.getBoundingClientRect();
      if (star && target) distances.push(Math.hypot(star.x - target.x, star.y - target.y));
      if (star || distances.length === 0) requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  });
  await page.goto("/");
  await expect(page.locator(".travelling-star")).toBeVisible();
  await expect(page.locator(".boot")).toHaveCount(0);
  await expect(page.locator(".logo-slot img")).toBeVisible();
  const distances = await page.evaluate(() => (window as Window & {lumoraTravelSamples:number[]}).lumoraTravelSamples);
  expect(distances[0]).toBeGreaterThan(400);
  expect(distances.some(d => d > 100 && d < 350)).toBe(true);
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
  await page.screenshot({ path: shots + "/library.png" });
});
