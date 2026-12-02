// Run after "npm run tauri -- build --no-bundle". Exercises production IPC in WebView2.
import { chromium, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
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
let page, browser, initial;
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
  await expect(page.locator(".boot")).toHaveCount(0);
  await expect(page.locator(".tile")).toHaveCount(8);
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
          result.then(() => { window.lumoraChimeResult = "playing"; },
            error => { window.lumoraChimeResult = error.name; });
        }
        return result;
      };
    });
    await page.evaluate(() => sessionStorage.removeItem("lumora.boot"));
    await page.reload();
    await expect.poll(() => page.evaluate(() => window.lumoraChimeResult)).toBe("playing");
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
  console.log(
    "PASS: production WebView2 window, eight games, native SQLite selection/favorite, reload, restore, screenshot",
  );
} finally {
  try {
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
    await rm(profile, {
      recursive: true,
      force: true,
      maxRetries: 4,
      retryDelay: 250,
    }).catch(() => {});
  }
}
