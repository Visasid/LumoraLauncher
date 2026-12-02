// Run after "npm run tauri -- build --no-bundle". Exercises production IPC in WebView2.
import { chromium, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const socket = createServer();
socket.listen(0, "127.0.0.1");
await once(socket, "listening");
const port = socket.address().port;
await new Promise((done) => socket.close(done));
const profile = await mkdtemp(join(tmpdir(), "lumora-webview-smoke-"));
const child = spawn(resolve("src-tauri/target/release/lumora.exe"), [], {
  env: {
    ...process.env,
    WEBVIEW2_USER_DATA_FOLDER: profile,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + port,
  },
});
const exited = once(child, "exit");
let page, browser, initial, fixtureId, fixtureCollection;
const artworkFiles = [];
const token = Date.now().toString(36);
const testTitle = "Проверка Lumora " + token;
const collectionName = "Тестовая коллекция " + token;
const snapshot = () =>
  page.evaluate(() => window.__TAURI_INTERNALS__.invoke("bootstrap"));
async function restore() {
  if (!page || page.isClosed() || !initial) return;
  await page.evaluate(async ({ selectedId, gameId, favorite }) => {
    const ipc = window.__TAURI_INTERNALS__.invoke;
    await ipc("set_favorite", { id: gameId, favorite });
    await ipc("select_game", { id: selectedId });
  }, initial);
}
try {
  const endpoint = "http://127.0.0.1:" + port;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null)
      throw Error("Lumora exited before WebView2 was ready");
    try {
      if ((await fetch(endpoint + "/json/version")).ok) break;
    } catch {}
    await delay(150);
  }
  browser = await chromium.connectOverCDP(endpoint, { timeout: 5000 });
  const context = browser.contexts()[0];
  page =
    context.pages()[0] ??
    (await context.waitForEvent("page", { timeout: 5000 }));
  await page.waitForURL(/tauri\.localhost/, { timeout: 10000 });
  const expectedScript = (await readFile("dist/index.html", "utf8")).match(
    /src="(\/assets\/[^"]+\.js)"/,
  )?.[1];
  expect(
    await page
      .locator('script[type="module"][src]')
      .first()
      .getAttribute("src"),
  ).toBe(expectedScript);
  await expect(page.locator(".boot")).toHaveCount(0);
  await expect(page.locator(".tile").first()).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Закрыть Lumora" }),
  ).toBeVisible();
  const state = await page.evaluate(() =>
    window.__TAURI_INTERNALS__.invoke("bootstrap"),
  );
  // Exercise a cold renderer without a preceding user gesture.
  if (state.settings.startupSound) {
    await page.addInitScript(() => {
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        const result = play.call(this);
        if (this.src.endsWith("/sound/startup.wav")) {
          result.then(
            () => {
              window.lumoraChimeResult = "playing";
            },
            (error) => {
              window.lumoraChimeResult = error.name;
            },
          );
        }
        return result;
      };
    });
    await page.evaluate(() => sessionStorage.removeItem("lumora.boot"));
    await page.reload();
    await expect
      .poll(() => page.evaluate(() => window.lumoraChimeResult))
      .toBe("playing");
    await expect(page.locator(".boot")).toHaveCount(0);
  }
  const next = state.games.find((g) => g.id !== state.selectedId);
  initial = {
    selectedId: state.selectedId,
    gameId: next.id,
    favorite: next.favorite,
  };
  await page
    .locator(".tile")
    .filter({ hasText: next.title })
    .click({ button: "right" });
  await page
    .getByRole("button", {
      name: next.favorite ? "Убрать из избранного" : "В избранное",
      exact: true,
    })
    .click();
  await expect
    .poll(() =>
      page
        .evaluate(() => window.__TAURI_INTERNALS__.invoke("bootstrap"))
        .then((s) => s.games.find((g) => g.id === next.id).favorite),
    )
    .toBe(!next.favorite);
  await page.reload();
  await expect(page.locator(".hero-copy h1")).toHaveText(next.title);
  await restore();
  await page.reload();
  await expect(page.locator(".hero-copy h1")).toHaveText(
    state.games.find((g) => g.id === state.selectedId).title,
  );
  await page
    .locator(".backdrop img")
    .last()
    .evaluate((img) => img.decode());
  await page.waitForTimeout(550);
  await mkdir("docs/screenshots", { recursive: true });
  await page.screenshot({ path: "docs/screenshots/windows.png" });
  await page.getByRole("button", { name: "Библиотека", exact: true }).click();
  await expect(page.locator(".library-grid article").last()).toHaveCSS(
    "opacity",
    "1",
  );
  await page.screenshot({
    path: "docs/screenshots/windows-library.png",
    animations: "disabled",
  });
  await page
    .getByRole("button", { name: "Добавить игру", exact: true })
    .click();
  let editor = page.getByRole("dialog", { name: "Добавить игру" });
  await editor.getByLabel("Название", { exact: true }).fill(testTitle);
  await editor.getByLabel("Жанр").fill("Проверка процессов");
  await editor
    .getByLabel("Исполняемый файл")
    .fill(join(process.env.SystemRoot, "System32", "PING.EXE"));
  await editor.getByLabel("Аргументы запуска").fill("-n\n5\n127.0.0.1");
  await editor.getByRole("button", { name: "Сохранить игру" }).click();
  const poster = page.locator(".poster").filter({ hasText: testTitle });
  await expect(poster).toBeVisible();
  fixtureId = (await snapshot()).games.find((g) => g.title === testTitle).id;
  await poster.click();
  await page.getByRole("button", { name: "Играть", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "В игре", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Статистика", exact: true }).click();
  const session = page
    .locator(".session-row")
    .filter({ hasText: testTitle })
    .first();
  await expect(session).toContainText("Завершена", { timeout: 16000 });
  expect(
    (await snapshot()).library.totals[fixtureId].seconds,
  ).toBeGreaterThanOrEqual(2);
  await page.getByRole("button", { name: "Коллекции", exact: true }).click();
  await page
    .getByRole("button", { name: "Новая коллекция", exact: true })
    .click();
  editor = page.getByRole("dialog", { name: "Новая коллекция" });
  await editor.getByLabel("Название коллекции").fill(collectionName);
  await editor.getByRole("checkbox", { name: testTitle }).check();
  await editor.getByRole("button", { name: "Сохранить коллекцию" }).click();
  const select = page.getByLabel("Коллекция", { exact: true });
  await expect(
    select.locator("option").filter({ hasText: collectionName }),
  ).toHaveCount(1);
  fixtureCollection = (await snapshot()).library.collections.find(
    (c) => c.name === collectionName,
  ).id;
  await select.selectOption(fixtureCollection);
  await expect(poster).toBeVisible();
  await poster.click({ button: "right" });
  await page
    .getByRole("button", { name: "Редактировать", exact: true })
    .click();
  editor = page.getByRole("dialog", { name: "Редактировать игру" });
  await editor
    .getByLabel("Название", { exact: true })
    .fill(testTitle + " — обновлена");
  await editor.getByRole("button", { name: "Сохранить игру" }).click();
  await expect(poster).toContainText("обновлена");
  const appData = join(process.env.APPDATA, "com.lumora.launcher");
  const cache = join(appData, "artwork");
  const artworkHash = createHash("sha256").update(fixtureId).digest("hex");
  const full = artworkHash + "-full.webp";
  const thumb = artworkHash + "-thumb.webp";
  await mkdir(cache, { recursive: true });
  for (const name of [full, thumb]) {
    const file = join(cache, name);
    await copyFile("public/art/rpg-cover.webp", file);
    artworkFiles.push(file);
  }
  const sqlite = new DatabaseSync(join(appData, "lumora.sqlite3"));
  try {
    sqlite.exec("PRAGMA busy_timeout=5000");
    sqlite
      .prepare(
        "INSERT INTO media(game_id,kind,path,provider,owned_cache,artwork_slot,thumbnail_path) VALUES(?, 'cover', ?, 'local', 1, 'grid', ?)",
      )
      .run(fixtureId, full, thumb);
  } finally {
    sqlite.close();
  }
  await context.route("https://**/*", (route) => route.abort());
  await page.reload();
  await expect(
    page.locator(".tile").filter({ hasText: testTitle }).locator("img"),
  ).toHaveJSProperty("naturalWidth", 400);
  await page.getByRole("button", { name: "Библиотека", exact: true }).click();
  await expect(poster.locator("img")).toHaveJSProperty("naturalWidth", 400);
  await poster.click({ button: "right" });
  await page.getByRole("button", { name: "Оформление", exact: true }).click();
  const studio = page.getByRole("dialog", { name: "Оформление игры" });
  await expect(studio.getByRole("button", { name: "Сбросить" })).toBeVisible();
  await studio.screenshot({
    path: "docs/screenshots/windows-artwork.png",
    animations: "disabled",
  });
  await studio.getByRole("button", { name: "Закрыть", exact: true }).click();
  await rm(join(cache, thumb));
  await page.reload();
  await page.getByRole("button", { name: "Библиотека", exact: true }).click();
  await expect(poster.locator("img")).toHaveAttribute("src", "/art/local-game.svg");
  await poster.click({ button: "right" });
  await page.getByRole("button", { name: "Оформление", exact: true }).click();
  await studio.getByRole("button", { name: "Сбросить" }).click();
  await expect(studio.getByText("Оформление сброшено.")).toBeVisible();
  await studio.getByRole("button", { name: "Закрыть", exact: true }).click();
  await poster.click({ button: "right" });
  await page.getByRole("button", { name: "Закрепить", exact: true }).click();
  await expect
    .poll(async () => (await snapshot()).library.pinned)
    .toContain(fixtureId);
  await poster.click({ button: "right" });
  await page
    .getByRole("button", { name: "Скрыть из библиотеки", exact: true })
    .click();
  await expect(poster).toHaveCount(0);
  await page.getByLabel("Показывать").selectOption("hidden");
  await expect(poster).toBeVisible();
  await poster.click({ button: "right" });
  await page
    .getByRole("button", { name: "Удалить запись", exact: true })
    .click();
  await page.getByRole("button", { name: "Подтвердить", exact: true }).click();
  await expect(poster).toHaveCount(0);
  expect((await snapshot()).library.entries[fixtureId]).toBeUndefined();
  console.log(
    "PASS: production WebView2, library CRUD, real EXE session, collection, SQLite, offline artwork across reload and reset",
  );
} finally {
  try {
    if (page && !page.isClosed()) {
      const current = await snapshot().catch(() => null);
      const game =
        fixtureId ??
        current?.games.find((g) => g.title.startsWith(testTitle))?.id;
      const collection =
        fixtureCollection ??
        current?.library.collections.find((c) => c.name === collectionName)?.id;
      if (collection || game)
        await page
          .evaluate(
            async ({ game, collection }) => {
              const ipc = window.__TAURI_INTERNALS__.invoke;
              if (collection)
                await ipc("change_library", {
                  change: { type: "removeCollection", id: collection },
                }).catch(() => {});
              if (game)
                await ipc("change_library", {
                  change: { type: "removeGame", id: game },
                }).catch(() => {});
            },
            { game, collection },
          )
          .catch(() => {});
    }
    await restore();
  } finally {
    if (page && !page.isClosed())
      await page
        .getByRole("button", { name: "Закрыть Lumora" })
        .click({ timeout: 2000 })
        .catch(() => {});
    if (child.exitCode === null) await Promise.race([exited, delay(2000)]);
    if (child.exitCode === null) child.kill();
    await browser?.close().catch(() => {});
    for (const file of artworkFiles)
      await rm(file, { force: true }).catch(() => {});
    await rm(profile, {
      recursive: true,
      force: true,
      maxRetries: 4,
      retryDelay: 250,
    }).catch(() => {});
  }
}
