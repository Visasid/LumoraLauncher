import { expect, test } from "@playwright/test";

test("the soundtrack browser combines albums, previews an imported track and saves its starting point", async ({ page }) => {
  await page.addInitScript(() => {
    const settings = { startup: "off", reducedMotion: true, transitions: false, adaptiveColors: true,
      glass: true, glassQuality: "balanced", showWidgets: true, startupSound: false, uiScale: 100, coverMotion: "off" };
    const config = { settings: { musicEnabled: true, builtinMusic: true, musicVolume: 30, normalizeVolume: true, uiEnabled: true,
      uiVolume: 22, startupVolume: 42, fadeMs: 1000, pauseMinimized: true, rememberPosition: true },
      playlist: { tracks: [], order: "sequence", repeat: true, volume: 100 } };
    const base = "https://downloads.khinsider.com/game-soundtracks/album/";
    const albums = [
      { id: "dusk", title: "Долина в сумерках", cover: "/art/rpg-cover.webp" },
      { id: "stars", title: "Далёкие звёзды", cover: "/art/space-cover.webp" },
    ].map(item => ({ ...item, url: base + item.id, year: 2026, kind: "Soundtrack", count: 3, durationMs: 570000, formats: ["MP3", "FLAC"] }));
    const pages = [
      ["Первый свет", "Тропа в тумане", "Огни на горизонте"],
      ["Дальний сигнал", "Голубая орбита", "Тихий меридиан"],
    ].map((titles, index) => {
      const album = albums[index];
      return { album, tracks: titles.map((title, i) => ({
        id: "track-" + i, title, url: album.url + "/track-" + i + ".mp3",
        durationMs: 181000 + i * 9000, formats: ["MP3", "FLAC"], sizes: ["3.2 MB", "19.1 MB"],
      })) };
    });
    const files = pages.flatMap(({ album, tracks }) => tracks.slice(0, 2).map((track, i) => ({
      file: (album.id === "dusk" ? "a" : "b").repeat(31) + i + ".mp3", title: track.title, format: "mp3",
      bytes: 3200000, durationMs: track.durationMs, provider: "khinsider", album: album.title,
      sourceUrl: track.url, artist: null, addedAt: "2026-12-03", usedBy: [], global: i === 1,
    })));
    let preview: { owner: string; file: string; phase: string; positionMs: number; durationMs: number; seekable: boolean } | null = null;
    let saved: unknown;
    let failSearch = false;
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } }, transformCallback: () => 1,
        invoke: async (command: string, args: {
          id?: string; value?: unknown; owner?: string; action?: { type: string; file: string; startMs?: number; positionMs?: number };
        } = {}) => {
          if (command === "bootstrap") return { games: [], selectedId: null, settings, artwork: {},
            library: { entries: {}, collections: [], sessions: [], totalSeconds: 0, sessionCount: 0, totals: {}, pinned: [], hidden: [] } };
          if (command === "audio_config") return structuredClone(config);
          if (command === "audio_save") { saved = args.value; return; }
          if (command === "audio_status") return { playing: true, track: null, error: null, preview };
          if (command === "music_provider_settings") return { khinsider: true, previewVolume: 55 };
          if (command === "soundtrack_find") {
            if (failSearch) throw new Error("KHInsider показал проверку Cloudflare. Откройте поиск в обычном браузере.");
            return albums;
          }
          if (command === "soundtrack_album") return pages.find(value => value.album.id === args.id);
          if (command === "soundtrack_saved_album") return pages[0];
          if (command === "music_library") return { files, games: { game: "Звёздный маршрут" }, bytes: 12800000, folder: "fixture" };
          if (command === "music_preview") {
            if (args.action?.type === "play") preview = {
              owner: args.owner!, file: args.action.file, phase: "playing", positionMs: args.action.startMs ?? 0,
              durationMs: 181000, seekable: true,
            };
            if (preview && args.action?.type === "seek") preview.positionMs = args.action.positionMs ?? 0;
            if (args.action?.type === "stop") preview = null;
            return;
          }
          if (command === "test_saved") return saved;
          if (command === "test_block_search") { failSearch = true; return; }
          return null;
        },
      },
    });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Настройки", exact: true }).click();
  await page.getByRole("button", { name: "Найти в KHInsider" }).click();
  const dialog = page.getByRole("dialog", { name: "Браузер саундтреков" });
  await dialog.getByRole("textbox", { name: "Поиск саундтреков" }).fill("Долина");
  await dialog.getByRole("button", { name: "Найти", exact: true }).click();
  await dialog.getByRole("button", { name: /Долина в сумерках/ }).click();
  await dialog.getByRole("checkbox", { name: "Выбрать Первый свет" }).check();
  await dialog.getByRole("button", { name: "К альбомам" }).click();
  await dialog.getByRole("button", { name: /Далёкие звёзды/ }).click();
  await dialog.getByRole("checkbox", { name: "Выбрать Дальний сигнал" }).check();
  await expect(dialog.getByText(/Выбрано · 2/)).toBeVisible();
  if (process.env.LUMORA_CAPTURE === "soundtrack") {
    await dialog.screenshot({ path: "docs/screenshots/soundtrack-catalog.jpg", quality: 90 });
  }

  await dialog.getByRole("combobox", { name: "Музыкальный провайдер" }).selectOption("local");
  await dialog.getByRole("button", { name: "Прослушать Первый свет" }).click();
  const seek = dialog.getByRole("slider", { name: "Позиция предпрослушивания" });
  await expect(seek).toBeEnabled();
  await seek.evaluate((input: HTMLInputElement) => {
    input.value = "12200";
    input.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", bubbles: true }));
  });
  await expect(dialog.getByText("0:12", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Начинать отсюда" }).click();
  await expect(dialog.getByText(/Выбрано · 2/)).toBeVisible();
  if (process.env.LUMORA_CAPTURE === "soundtrack") {
    await dialog.screenshot({ path: "docs/screenshots/soundtrack-library.jpg", quality: 90 });
  }
  await dialog.getByRole("button", { name: "Добавить выбранные" }).click();
  await expect(dialog.getByText("Композиции добавлены в плейлист.")).toBeVisible();
  const saved = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke("test_saved"));
  expect(saved).toMatchObject({ playlist: { tracks: [
    { title: "Первый свет", start: 12 }, { title: "Дальний сигнал", start: 0 },
  ] } });
  await dialog.getByRole("button", { name: "Закрыть", exact: true }).click();
  await expect.poll(() => page.evaluate(async () => {
    const result = await window.__TAURI_INTERNALS__.invoke("audio_status") as { preview: unknown };
    return result.preview;
  })).toBeNull();

  await page.evaluate(() => window.__TAURI_INTERNALS__.invoke("test_block_search"));
  await page.getByRole("button", { name: "Найти в KHInsider" }).click();
  await dialog.getByRole("textbox", { name: "Поиск саундтреков" }).fill("Долина");
  await dialog.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(dialog.getByRole("alert")).toHaveText(/проверку Cloudflare/);
  await expect(dialog.getByRole("button", { name: "Открыть на KHInsider" })).toBeEnabled();
  await dialog.getByRole("button", { name: "Открыть сохранённую страницу альбома" }).click();
  await dialog.getByRole("textbox", { name: "Ссылка на альбом KHInsider" }).fill(
    "https://downloads.khinsider.com/game-soundtracks/album/dusk");
  await dialog.getByRole("button", { name: "Выбрать HTML" }).click();
  await expect(dialog.getByRole("heading", { name: "Долина в сумерках" })).toBeVisible();
});
