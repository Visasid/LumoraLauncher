import { chromium, expect } from "@playwright/test";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const profile = await mkdtemp(join(tmpdir(), "lumora-atmosphere-"));
const dataRoot = join(process.env.APPDATA, "com.lumora.launcher");
const positionsPath = join(dataRoot, "music-positions.json");
const originalPositions = await readFile(positionsPath).catch(error => {
  if (error.code === "ENOENT") return null;
  throw error;
});
const marker = Date.now().toString(36);
const fixtureTitle = "Атмосфера " + marker;
const musicFiles = [];
const artworkFiles = [];
const videoFiles = [];
let app, exited;
let browser, page, db, configRow, initialId, initialSettings, game, changedConfig, minimized;
let windowHandle;
const invoke = (command, args) => page.evaluate(({ command, args }) =>
  window.__TAURI_INTERNALS__.invoke(command, args), { command, args });
const nativeWindow = promisify(execFile);
const profilePerformance = process.argv.includes("--profile");

async function measure(label) {
  if (!profilePerformance) return;
  const { stdout } = await nativeWindow("powershell.exe", ["-NoProfile", "-NonInteractive", "-File",
    resolve("scripts/measure-lumora.ps1"), "-AppProcess", String(app.pid)], { windowsHide: true });
  console.log(label + "\t" + JSON.stringify(JSON.parse(stdout)));
}

async function open() {
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise(done => socket.close(done));
  app = spawn(resolve("src-tauri/target/release/lumora.exe"), [], {
    env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + port },
  });
  exited = once(app, "exit");
  windowHandle = undefined;
  const endpoint = "http://127.0.0.1:" + port;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (app.exitCode !== null) throw new Error("Lumora closed before WebView2 was ready.");
    try { if ((await fetch(endpoint + "/json/version")).ok) break; } catch {}
    await delay(150);
  }
  browser = await chromium.connectOverCDP(endpoint, { timeout: 7000 });
  page = browser.contexts()[0].pages()[0] ?? await browser.contexts()[0].waitForEvent("page");
  await page.waitForURL(/tauri\.localhost/);
  const expectedScript = (await readFile("dist/index.html", "utf8")).match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  expect(await page.locator('script[type="module"][src]').first().getAttribute("src")).toBe(expectedScript);
  await expect(page.locator(".boot")).toHaveCount(0);
  await windowMode(9);
  await page.bringToFront();
  await expect.poll(() => invoke("plugin:window|is_minimized", { label: "main" })).toBe(false);
  await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe("visible");
}

async function stop() {
  if (page && !page.isClosed() && app?.exitCode === null) {
    await page.getByRole("button", { name: "Закрыть Lumora" }).click({ timeout: 2000 }).catch(() => app.kill());
  }
  if (app?.exitCode === null) await Promise.race([exited, delay(3500)]);
  if (app?.exitCode === null) { app.kill(); await exited; }
  await browser?.close().catch(() => {});
  browser = page = undefined;
}

async function windowMode(mode) {
  const { stdout } = await nativeWindow("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "Add-Type -Name Window -Namespace LumoraVerify -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool ShowWindowAsync(IntPtr window, int action); [DllImport(\"user32.dll\")] public static extern bool IsIconic(IntPtr window);'; " +
    "$handle = " + (windowHandle ? "[IntPtr]" + windowHandle : "(Get-Process -Id " + app.pid + ").MainWindowHandle") +
    "; if ($handle -eq 0) { throw 'No native window' }; " +
    "[void][LumoraVerify.Window]::ShowWindowAsync($handle," + mode + "); " +
    "Start-Sleep -Milliseconds 250; if ([LumoraVerify.Window]::IsIconic($handle) -ne $" + (mode === 6) + ") { throw 'Window did not change mode' }; $handle.ToInt64()"],
    { windowsHide: true });
  const handle = stdout.trim();
  if (!/^\d+$/.test(handle)) throw new Error("Invalid native window handle");
  windowHandle = handle;
}

async function wav(title, frequency, amplitude) {
  const file = randomUUID().replaceAll("-", "") + ".wav";
  const root = join(dataRoot, "music");
  await mkdir(root, { recursive: true });
  const path = join(root, file);
  musicFiles.push(path);
  const rate = 24000;
  const count = rate * 60;
  const buffer = Buffer.alloc(44 + count * 2);
  buffer.write("RIFF");
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write("WAVEfmt ", 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(count * 2, 40);
  for (let i = 0; i < count; i++) buffer.writeInt16LE(Math.sin(i * frequency * Math.PI * 2 / rate) * amplitude, 44 + i * 2);
  await writeFile(path, buffer, { flag: "wx" });
  return { file, title, start: 2 };
}

async function video(extension) {
  const bytes = await page.evaluate(async extension => {
    const formats = extension === "mp4" ? ["video/mp4;codecs=avc1.42001e", "video/mp4"] : ["video/webm;codecs=vp8"];
    const mimeType = formats.find(format => MediaRecorder.isTypeSupported(format));
    if (!mimeType) return null;
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 72;
    const context = canvas.getContext("2d");
    const stream = canvas.captureStream(12);
    const recorder = new MediaRecorder(stream, { mimeType });
    const chunks = [];
    const ready = new Promise(resolve => { recorder.onstop = resolve; });
    recorder.ondataavailable = event => chunks.push(event.data);
    let frame = 0;
    const draw = () => {
      context.fillStyle = "#211c43";
      context.fillRect(0, 0, 128, 72);
      context.fillStyle = "#af97f1";
      context.fillRect(frame++ * 4 % 120, 21, 8, 29);
    };
    draw();
    recorder.start();
    const timer = setInterval(draw, 50);
    await new Promise(resolve => setTimeout(resolve, 900));
    clearInterval(timer);
    recorder.stop();
    await ready;
    for (const track of stream.getTracks()) track.stop();
    return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()));
  }, extension);
  if (!bytes) return null;
  const root = join(dataRoot, "backgrounds");
  expect(bytes.length).toBeGreaterThan(512);
  await mkdir(root, { recursive: true });
  const name = randomUUID().replaceAll("-", "") + "." + extension;
  const path = join(root, name);
  videoFiles.push(path);
  await writeFile(path, Buffer.from(bytes), { flag: "wx" });
  return name;
}

async function art(slot, color) {
  const bytes = await page.evaluate(async color => {
    const canvas = document.createElement("canvas");
    canvas.width = 96;
    canvas.height = 50;
    const context = canvas.getContext("2d");
    context.fillStyle = color;
    context.fillRect(0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/webp", 1));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  }, color);
  const name = randomUUID().replaceAll("-", "").repeat(2) + "-thumb.webp";
  const root = join(dataRoot, "artwork");
  await mkdir(root, { recursive: true });
  const path = join(root, name);
  artworkFiles.push(path);
  await writeFile(path, Buffer.from(bytes), { flag: "wx" });
  db.prepare("INSERT INTO media(game_id,kind,path,provider,owned_cache,artwork_slot,thumbnail_path) VALUES (?, ?, ?, 'local', 1, ?, ?)")
    .run(game, slot === "hero" ? "hero" : "cover", name, slot, name);
}

try {
  await open();
  const initial = await invoke("bootstrap");
  initialId = initial.selectedId;
  initialSettings = initial.settings;
  await invoke("save_settings", { settings: { ...initialSettings, adaptiveColors: true, glass: true, reducedMotion: false, liveBackgrounds: true } });
  await page.emulateMedia({ reducedMotion: "no-preference" });

  db = new DatabaseSync(join(dataRoot, "lumora.sqlite3"), { timeout: 5000 });
  configRow = db.prepare("SELECT value FROM settings WHERE key = 'soundscape'").get();
  db.prepare("DELETE FROM settings WHERE key = 'soundscape'").run();
  changedConfig = true;
  await page.reload();
  await page.getByRole("button", { name: "Настройки", exact: true }).click();
  await expect(page.locator(".top")).toHaveCSS("backdrop-filter", "blur(12px) saturate(1.2)");
  const builtinTheme = () => invoke("audio_status");
  await expect.poll(async () => (await builtinTheme()).track).toBe("Ночное свечение");
  await expect.poll(async () => (await builtinTheme()).positionMs).toBeGreaterThan(250);
  console.log("Built-in theme: played with default settings and no imported audio.");
  const config = await invoke("audio_config");
  const global = await wav("Общая тема " + marker, 440, 26000);
  const local = await wav("Тема игры " + marker, 523, 650);
  await invoke("audio_save", { value: {
    settings: { ...config.settings, musicEnabled: true, musicVolume: 2, normalizeVolume: true, uiEnabled: false,
      startupVolume: 0, fadeMs: 300, pauseMinimized: true, rememberPosition: true },
    playlist: { tracks: [global], order: "sequence", repeat: true, volume: 100 },
  } });
  changedConfig = true;
  game = (await invoke("change_library", { change: { type: "saveGame", game: {
    title: fixtureTitle, description: "", genre: "Проверка", kind: "uri",
    target: "com.epicgames.launcher://apps/LumoraCheck?action=launch&silent=true",
    directory: "", arguments: [], trackingPath: "",
  } } })).selectedId;
  await invoke("audio_save_game", { id: game, playlist: { tracks: [local], order: "sequence", repeat: true, volume: 100 } });
  const appearance = await invoke("appearance_save", { id: game, options: { liveBackground: true, zoom: 110 } });
  await art("hero", "#e78f2d");
  await art("wide", "#2176e6");
  appearance.video = await video("webm");
  expect(appearance.video).toBeTruthy();
  db.prepare("UPDATE game_appearance SET overrides = ? WHERE game_id = ?").run(JSON.stringify(appearance), game);

  await page.reload();
  await expect(page.locator(".hero-copy h1")).toHaveText(fixtureTitle);
  await expect.poll(() => page.locator(".app").evaluate(el => el.style.getPropertyValue("--accent")))
    .toMatch(/^hsl\(21\d /);
  const content = page.locator("video.live-backdrop");
  await expect(content).toHaveClass(/live-backdrop-visible/, { timeout: 12000 });
  expect(await content.evaluate(video => video.muted && !video.paused)).toBe(true);
  const status = () => invoke("audio_status");
  await expect.poll(async () => (await status()).track).toBe(local.title);
  await expect.poll(async () => (await status()).musicGain).toBeGreaterThan(1.5);
  await measure("webm");
  await expect.poll(async () => (await status()).positionMs).toBeGreaterThan(3000);
  const localPosition = (await status()).positionMs;
  await page.getByRole("button", { name: "Настройки", exact: true }).click();
  await expect(content).toHaveCount(0);
  await expect.poll(async () => (await status()).track).toBe(global.title);
  await expect.poll(async () => (await status()).musicGain).toBeLessThan(0.65);
  const music = page.getByRole("region", { name: "Музыка и звуки" });
  await expect(music).toContainText(global.title);
  await measure("settings");
  await page.getByRole("button", { name: "Главная", exact: true }).click();
  await expect(content).toHaveClass(/live-backdrop-visible/);
  await expect.poll(async () => (await status()).track).toBe(local.title);
  await expect.poll(async () => (await status()).positionMs).toBeGreaterThanOrEqual(localPosition);

  await windowMode(6);
  minimized = true;
  await expect.poll(() => invoke("plugin:window|is_minimized", { label: "main" })).toBe(true);
  await expect(content).toHaveCount(0);
  await expect.poll(async () => (await status()).playing).toBe(false);
  await measure("minimized");
  const pausedAt = (await status()).positionMs;
  await windowMode(9);
  minimized = false;
  await expect.poll(() => invoke("plugin:window|is_minimized", { label: "main" })).toBe(false);
  await page.bringToFront();
  await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe("visible");
  await expect.poll(async () => (await status()).playing).toBe(true);
  await expect.poll(async () => (await status()).positionMs).toBeGreaterThan(pausedAt);
  await expect(content).toHaveClass(/live-backdrop-visible/);
  const beforeRestart = (await status()).positionMs;
  await stop();
  const positions = JSON.parse(await readFile(positionsPath, "utf8"));
  expect(positions[game].file).toBe(local.file);
  expect(positions[game].milliseconds).toBeGreaterThanOrEqual(beforeRestart);
  await open();
  await expect.poll(async () => (await status()).track).toBe(local.title);
  await expect.poll(async () => (await status()).positionMs).toBeGreaterThanOrEqual(beforeRestart);
  const mp4 = await video("mp4");
  if (mp4) {
    appearance.video = mp4;
    db.prepare("UPDATE game_appearance SET overrides = ? WHERE game_id = ?").run(JSON.stringify(appearance), game);
    await page.addInitScript(() => {
      window.lumoraMediaErrors = [];
      document.addEventListener("error", event => {
        if (event.target instanceof HTMLVideoElement && event.target.error) {
          window.lumoraMediaErrors.push({ code: event.target.error.code, message: event.target.error.message });
        }
      }, true);
    });
    await page.reload();
    const mp4Backdrop = page.locator("video.live-backdrop");
    try {
      await expect(mp4Backdrop).toHaveClass(/live-backdrop-visible/, { timeout: 12000 });
    } catch (error) {
      const failure = await page.evaluate(() => window.lumoraMediaErrors);
      throw new Error("MP4 playback failure: " + JSON.stringify(failure), { cause: error });
    }
    expect(await mp4Backdrop.evaluate(item => item.muted && !item.paused && item.src.endsWith(".mp4"))).toBe(true);
    console.log("MP4: decoded and rendered as a muted live background in WebView2.");
  } else {
    console.log("MP4: this WebView2 environment could not create the test fixture.");
  }
  console.log("Windows WebView2 and Rodio: banner accent, WebM, gain adjustment, playlist switching, minimize/restore and WAV position across restart verified.");
} finally {
  if (page && !page.isClosed() && app.exitCode === null) {
    if (minimized) await windowMode(9).catch(() => {});
    if (game) await invoke("change_library", { change: { type: "removeGame", id: game } }).catch(() => {});
    if (initialId) await invoke("select_game", { id: initialId }).catch(() => {});
    if (initialSettings) await invoke("save_settings", { settings: initialSettings }).catch(() => {});
  }
  await stop();
  if (changedConfig && db) {
    if (configRow) db.prepare("INSERT OR REPLACE INTO settings VALUES ('soundscape', ?)").run(configRow.value);
    else db.prepare("DELETE FROM settings WHERE key = 'soundscape'").run();
  }
  db?.close();
  if (changedConfig) {
    if (originalPositions) await writeFile(positionsPath, originalPositions);
    else await rm(positionsPath, { force: true });
  }
  for (const path of [...videoFiles, ...musicFiles, ...artworkFiles]) await rm(path, { force: true });
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
}
