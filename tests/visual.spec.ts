import { expect, test } from "@playwright/test";

test("preserves card proportions and independent presentation, search and custom wallpaper", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("lumora.boot", "1"));
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Разделы", exact: true });
  await nav.getByRole("button", { name: "Библиотека", exact: true }).click();
  const library = page.locator(".library-page");
  const background = page.locator(".lumora-ambient");
  await expect(background).toHaveAttribute("data-mode", "animated");
  const wavePosition = () => background.evaluate(node => getComputedStyle(node, "::before").transform);
  const start = await wavePosition();
  await expect.poll(wavePosition).not.toBe(start);
  const query = library.getByRole("textbox", { name: "Поиск по библиотеке", exact: true });
  await query.fill("xx-no-such-game-xx");
  await expect(library.getByText("Ничего не найдено")).toBeVisible();
  await library.getByRole("button", { name: "Сбросить фильтры" }).click();
  await expect(library.locator(".poster")).toHaveCount(8);

  await nav.getByRole("button", { name: "Настройки", exact: true }).click();
  const appearance = page.getByRole("navigation", { name: "Категории настроек" }).getByRole("button", { name: "Оформление", exact: true });
  await appearance.click();
  const visual = page.locator('[data-settings-category="appearance"]');
  const backdrop = visual.getByRole("combobox", { name: "Фон Lumora" });
  await backdrop.selectOption("static");
  await expect(background).toHaveAttribute("data-mode", "static");
  expect(await background.evaluate(node => getComputedStyle(node, "::before").animationName)).toBe("none");
  await visual.getByRole("combobox", { name: "Шрифт заголовков разделов" }).selectOption("golos");
  await expect(page.locator(".settings-page h1")).toHaveCSS("font-family", /Golos Text/);
  expect(await page.evaluate(async () => (await document.fonts.load('600 18px "Golos Text"', "Библиотека")).length)).toBeGreaterThan(0);
  const buffer = await page.screenshot();
  await visual.locator('input[type="file"]').setInputFiles({ name: "preview.png", mimeType: "image/png", buffer });
  await expect(background).toHaveAttribute("data-mode", "custom");
  await expect(background.locator("img")).toHaveAttribute("src", /^data:image\/webp/);

  const list = visual.locator("details").filter({ hasText: "Карточки библиотеки" });
  const home = visual.locator("details").filter({ hasText: "Карусель на главной" });
  await list.locator("summary").click();
  await list.getByRole("combobox", { name: "Названия игр" }).selectOption("hidden");
  await home.locator("summary").click();
  await home.getByRole("combobox", { name: "Названия игр" }).selectOption("below");

  await nav.getByRole("button", { name: "Главная", exact: true }).click();
  const tile = page.locator(".tile").first();
  await expect(tile).toHaveAttribute("data-titles", "below");
  await expect(page.locator(".home-tile-item > .card-caption").first()).toBeVisible();
  await expect(tile).toHaveCSS("aspect-ratio", "92 / 43");
  await page.keyboard.press("F10");
  await expect(page.locator(".gamepad-mode")).toBeVisible();
  await expect(tile).toHaveCSS("aspect-ratio", "92 / 43");
  await page.keyboard.press("F10");
  await page.reload();
  await nav.getByRole("button", { name: "Библиотека", exact: true }).click();
  await expect(background).toHaveAttribute("data-mode", "custom");
  await expect(background.locator("img")).toHaveAttribute("src", /^data:image\/webp/);
  await expect(library.locator(".poster").first()).toHaveAttribute("data-titles", "hidden");
  await expect(library.locator(".poster").first()).toHaveAccessibleName(/\S/);
});
