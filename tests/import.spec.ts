import { expect, test } from "@playwright/test";

test("Steam import is opt-in, respects visible results and protects manual matches", async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 640 });
  await page.addInitScript(() => {
    sessionStorage.setItem("lumora.boot", "1");
    const data = { games: [], selectedId: "", artwork: {}, appearance: {}, settings: { startup: "off", uiScale: 100, glass: true },
      library: { entries: {}, collections: [], sessions: [], totals: {}, pinned: [], hidden: [] } };
    const rows = ["Aurora", "Borealis", "Blender", "Старый город", "Газета"].map((title, app) => ({
      app: app + 1, title, status: "installed", size: 500000000, library: "D:/SteamLibrary",
      kind: ["game", "game", "software", "game", "unknown"][app], matches: app === 3 ? { manual: title } : {},
    }));
    Object.assign(window, { isTauri: true, __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: "main" } }, transformCallback: () => 1,
      invoke: async (cmd: string, args?: unknown) => {
        if (cmd === "update_info") return { version: "0.5.0", releases: null };
        if (cmd === "bootstrap") return data;
        if (cmd === "import_preferences") return { startup: true, hidePrograms: true, hideSystem: true };
        if (cmd === "scan_steam") return { rows: rows.concat(Array.from({ length: 500 }, (_,i) =>
          ({ ...rows[0], title: "Игра " + i, app: i + 100, kind: "software" }))), links: {}, online: 1, new: [1,2] };
        if (cmd === "import_steam") { sessionStorage.setItem("selection", JSON.stringify(args)); return data; }
      },
    } });
  });
  await page.goto("/");
  await expect(page.getByText("Новые игры Steam · 2")).toBeVisible();
  await page.getByRole("button", { name: "Позже", exact: true }).click();
  await page.getByRole("button", { name: "Библиотека", exact: true }).click();
  const open = page.getByRole("button", { name: "Импорт игр", exact: true });
  await open.click();
  const dialog = page.getByRole("dialog", { name: "Импорт игр из Steam" });
  await expect(dialog.locator(".steam-row")).toHaveCount(3);
  const submit = dialog.getByRole("button", { name: /Импортировать выбранные/ });
  await expect(submit).toBeDisabled();
  await dialog.getByLabel("Показать неизвестные").check();
  await expect(dialog.locator(".steam-row")).toHaveCount(4);
  await dialog.getByLabel("Скрывать программы").uncheck();
  await expect(dialog.locator(".steam-row")).toHaveCount(505);
  await dialog.getByLabel("Поиск в Steam").fill("Игра 499");
  await expect(dialog.locator(".steam-row")).toHaveCount(1);
  await dialog.getByLabel("Поиск в Steam").fill("");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("selection"))).toBeNull();
  await page.keyboard.press("F10");
  await open.click();
  await expect(dialog.locator(".steam-row")).toHaveCount(3);
  await dialog.getByLabel("Aurora").focus();
  await page.keyboard.press("Enter");
  await expect(dialog.getByLabel("Aurora")).toBeChecked();
  await dialog.getByText("Снять выбор").click();
  await expect(submit).toBeDisabled();
  await dialog.getByLabel("Поиск в Steam").fill("Aurora");
  await dialog.getByText("Выбрать все видимые игры").click();
  await dialog.getByLabel("Поиск в Steam").fill("");
  await expect(dialog.getByLabel("Borealis")).not.toBeChecked();
  await dialog.getByRole("combobox").selectOption("manual");
  await expect(submit).toContainText("2");
  await submit.click();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem("selection")!))).toEqual({
    selected: [{ app: 1, separate: false, link: null }, { app: 4, separate: false, link: "manual" }],
  });
});
