import { chromium, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const socket = createServer();
socket.listen(0, "127.0.0.1");
await once(socket, "listening");
const port = socket.address().port;
await new Promise(done => socket.close(done));
const endpoint = "http://127.0.0.1:" + port;
const profile = await mkdtemp(join(tmpdir(), "lumora-achievements-"));
const title = "Проверка достижений " + Date.now().toString(36);
const unlock = "Секретная вершина";
let app, exit, browser, page, initial, fixture, originalPreferences;

async function open() {
  app = spawn(resolve("src-tauri/target/release/lumora.exe"), [], {
    env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + port },
  });
  exit = once(app, "exit");
  for (let attempt = 0; attempt < 100; attempt++) {
    if (app.exitCode !== null) throw new Error("Lumora exited before WebView2 was ready");
    try { if ((await fetch(endpoint + "/json/version")).ok) break; } catch {}
    await delay(150);
  }
  browser = await chromium.connectOverCDP(endpoint, { timeout: 7000 });
  const context = browser.contexts()[0];
  page = context.pages()[0] ?? await context.waitForEvent("page", { timeout: 5000 });
  await page.waitForURL(/tauri\.localhost/);
  await expect(page.locator(".boot")).toHaveCount(0);
}
async function stop() {
  if (page && !page.isClosed() && app.exitCode === null) {
    await page.getByRole("button", { name: "Закрыть Lumora" }).click({ timeout: 2000 }).catch(() => app.kill());
  }
  if (app?.exitCode === null) await Promise.race([exit, delay(3500)]);
  if (app?.exitCode === null) { app.kill(); await exit; }
  await browser?.close().catch(() => {});
  browser = page = undefined;
}
const command = (name, args) => page.evaluate(({ name, args }) => window.__TAURI_INTERNALS__.invoke(name, args), { name, args });
async function cleanup() {
  if (!page && (fixture || originalPreferences)) await open();
  if (!page) return;
  if (fixture) {
    await command("change_library", { change: { type: "removeGame", id: fixture } });
    fixture = undefined;
  }
  if (initial?.selectedId) {
    await command("select_game", { id: initial.selectedId });
  }
  if (originalPreferences) {
    await command("achievement_preferences", { value: originalPreferences });
    originalPreferences = undefined;
  }
}

try {
  await open();
  const expectedScript = (await readFile("dist/index.html", "utf8")).match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  expect(await page.locator('script[type="module"][src]').first().getAttribute("src")).toBe(expectedScript);
  initial = await command("bootstrap");
  const connection = await command("achievement_connection");
  expect(typeof connection.hasKey).toBe("boolean");
  if (!connection.hasKey) console.log("No Steam Web API key is configured in this Windows account.");
  const overview = await command("achievement_overview");
  originalPreferences = overview.preferences;
  await command("achievement_preferences", { value: {
    ...originalPreferences, enabled: true, hideEmpty: false, automatic: false,
    notifications: true, minimumRarity: 0, muteWhenPlaying: false, sound: false, toastSeconds: 3,
  } });
  const updated = await command("change_library", { change: { type: "saveGame", game: {
    title, description: "", genre: "Проверка", kind: "uri", target: "steam://rungameid/1233570",
    arguments: [], directory: "", trackingPath: "",
  } } });
  fixture = updated.selectedId;
  await page.reload();
  await expect(page.locator(".hero-copy").getByRole("heading", { name: title })).toBeVisible();
  await page.getByRole("button", { name: "Действия с игрой" }).click();
  await page.getByRole("button", { name: "Достижения", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Достижения игры" });
  await expect(dialog.getByText("Достижений пока нет.", { exact: false })).toBeVisible();
  await expect.poll(async () => (await command("achievement_detail", { game: fixture })).binding.appId).toBe(1233570);
  await dialog.getByRole("button", { name: "Своё достижение" }).click();
  await dialog.getByLabel("Название", { exact: true }).fill(unlock);
  await dialog.getByLabel("Описание", { exact: true }).fill("Найден скрытый маршрут.");
  await dialog.getByLabel("Секретное достижение", { exact: true }).check();
  await dialog.getByRole("button", { name: "Сохранить достижение" }).click();
  await expect(dialog.getByRole("button", { name: /Секретное достижение/ })).toBeVisible();
  await expect(dialog.getByText(unlock, { exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Раскрыть" }).click();
  await expect(dialog.getByRole("heading", { name: unlock })).toBeVisible();
  await dialog.getByRole("button", { name: "Отметить полученным" }).click();
  await expect(dialog.getByText("Полностью завершена", { exact: false })).toBeVisible();
  await expect(dialog.getByText("Игра завершена на 100%", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Закрыть достижения" }).click();
  await page.getByRole("button", { name: "Коллекции", exact: true }).click();
  await page.getByLabel("Коллекция", { exact: true }).selectOption("__achievement_complete");
  await expect(page.locator(".poster").filter({ hasText: title })).toBeVisible();
  await page.getByRole("button", { name: "Статистика", exact: true }).click();
  await expect(page.getByText("История 100% прогресса")).toBeVisible();
  await expect(page.locator(".ach-completion-list").getByText(title)).toBeVisible();
  await stop();
  await open();
  const detail = await command("achievement_detail", { game: fixture });
  expect(detail.summary.earned).toBe(1);
  expect(detail.summary.total).toBe(1);
  expect(detail.entries[0].title).toBe(unlock);
  expect(detail.entries[0].earnedAt).toBeGreaterThan(0);
  console.log("Windows WebView2: AppID, custom achievement, spoiler protection, progress alert, completed collection, statistics, and persistence verified.");
} finally {
  try { await cleanup(); } finally {
    await stop();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
}
