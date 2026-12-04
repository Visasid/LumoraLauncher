import { expect, test } from "@playwright/test";
import type { Album, Song, Variant } from "../src/lib/soundtrack";

test("combines catalogs, previews and saves only the selected format across display modes", async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("lumora.boot", "1");
    const settings = { startup: "off", reducedMotion: true, transitions: false, adaptiveColors: true,
      glass: true, showWidgets: true, startupSound: false, uiScale: 100, coverMotion: "off" };
    const config = { settings: { musicEnabled: true, builtinMusic: true, musicVolume: 30,
      normalizeVolume: true, uiEnabled: true, uiVolume: 22, startupVolume: 42, fadeMs: 1000,
      pauseMinimized: true, rememberPosition: true }, playlist: { tracks: [], order: "sequence", repeat: true, volume: 100 } };
    const license = "https://creativecommons.org/licenses/by/4.0/";
    const archive: Album = { id: "dusk", source: "archive", title: "Долина в сумерках", cover: "/art/rpg-cover.webp",
      url: "https://archive.org/details/dusk", artist: "Lumora", game: null, igdbId: null,
      year: 2026, count: 2, available: 1, license, links: [] };
    const official: Album = { ...archive, id: "official", source: "ostdb", title: "Далёкие звёзды",
      game: "Маршрут", igdbId: 42, cover: null, url: "https://ostdb.net/games/route",
      license: null, count: null, available: null, links: [{ label: "Spotify", url: "https://open.spotify.com/album/example" }] };
    const mp3: Variant = { id: { item: "dusk", file: "First.mp3" }, format: "mp3", bytes: 3000000, license, restricted: false };
    const tracks: Song[] = [{ id: "First", title: "Первый свет", number: 1, artist: "Lumora", durationMs: 181000,
      variants: [mp3, { ...mp3, id: { ...mp3.id, file: "First.flac" }, format: "flac", bytes: 19000000, license: null }] },
    { id: "Second", title: "Тихая орбита", number: 2, artist: null, durationMs: 173000,
      variants: [{ ...mp3, id: { ...mp3.id, file: "Second.mp3" }, license: null, restricted: true }] }];
    let fullscreen = false;
    let preview: { owner: string; file: string; phase: string; positionMs: number; durationMs: number; seekable: boolean } | null = null;
    let release: ((cancelled: boolean) => void) | undefined;
    let chosen: { item: string; file: string }[] = [];
    let saved: unknown;
    let opened = "";
    let imported = false;
    const localFile = "b".repeat(32) + ".mp3";
    let failArchive = false;
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } }, transformCallback: () => 1,
        invoke: async (command: string, args: {
          id?: string; source?: string; owner?: string; value?: unknown; url?: string;
          files?: typeof chosen; action?: { type: string; positionMs?: number; file?: string }; request?: { owner: string; category: string };
        } = {}) => {
          if (command === "bootstrap") return { games: [], selectedId: "", settings, artwork: {}, appearance: {},
            library: { entries: {}, collections: [], sessions: [], totalSeconds: 0, sessionCount: 0, totals: {}, pinned: [], hidden: [] } };
          if (command === "update_info") return { version: "0.2.1-beta.2", releases: null };
          if (command === "audio_config") return structuredClone(config);
          if (command === "audio_save") { saved = args.value; return; }
          if (command === "plugin:window|is_fullscreen") return fullscreen;
          if (command === "plugin:window|set_fullscreen") { fullscreen = args.value === true; return; }
          if (command === "plugin:window|is_minimized") return false;
          if (command === "music_provider_settings") return { archive: true, ostdb: true, previewVolume: 55, preferredFormat: "mp3",
            parallelDownloads: 2, cacheMib: 48, autoCleanup: true };
          if (command === "soundtrack_find") {
            const categories = args.request?.category;
            return { albums: categories === "ostdb" || failArchive ? [official] : categories === "archive" ? [archive] : [archive, official],
              errors: failArchive ? ["Не удалось подключиться к Internet Archive."] : [], more: false };
          }
          if (command === "soundtrack_album") return args.source === "ostdb" ? { album: official, tracks: [] } : { album: archive, tracks };
          if (command === "soundtrack_open") { opened = args.url ?? ""; return; }
          if (command === "test_opened") return opened;
          if (command === "audio_pick") {
            imported = true;
            return { tracks: [{ file: localFile, title: "Локальная орбита", start: 0 }], failures: [] };
          }
          if (command === "music_library") return { files: imported ? [{
            file: localFile, title: "Локальная орбита", bytes: 2800000, format: "mp3", durationMs: 173000,
            provider: "local", usedBy: [], global: false, album: null, artist: null,
          }] : [], games: { route: "Маршрут" }, bytes: imported ? 2800000 : 0, folder: "fixture" };
          if (command === "audio_status") return { playing: true, track: null, error: null, preview };
          if (command === "soundtrack_stop_preview") { preview = null; return; }
          if (command === "soundtrack_preview") {
            preview = { owner: args.request!.owner, file: "temporary", phase: "playing", positionMs: 0, durationMs: 181000, seekable: true };
            return preview.file;
          }
          if (command === "music_preview" && preview && args.action?.type === "seek") preview.positionMs = args.action.positionMs ?? 0;
          if (command === "music_preview" && args.action?.type === "play") {
            preview = { owner: args.owner!, file: args.action.file!, phase: "playing", positionMs: 0, durationMs: 173000, seekable: true };
          }
          if (command === "soundtrack_download") {
            chosen = args.files ?? [];
            const cancelled = await new Promise<boolean>(resolve => { release = resolve; });
            release = undefined;
            return chosen.map(id => ({ id, track: cancelled ? null : { file: "a".repeat(32) + ".flac", title: "Первый свет", provider: "archive", start: 0 },
              error: cancelled ? "Операция отменена." : null }));
          }
          if (command === "soundtrack_progress") return chosen.map(id => ({ id, phase: "downloading", received: 9500000, total: 19000000 }));
          if (command === "soundtrack_cancel") { release?.(true); return; }
          if (command === "test_download") { release?.(false); return; }
          if (command === "test_chosen") return chosen;
          if (command === "test_saved") return saved;
          if (command === "test_fail_archive") { failArchive = true; return; }
          return null;
        },
      },
    });
  });

  await page.goto("/");
  const invoke = (command: string) => page.evaluate(command => window.__TAURI_INTERNALS__.invoke(command), command);
  await page.getByRole("button", { name: "Настройки", exact: true }).click();
  await page.getByRole("button", { name: "Найти саундтрек" }).click();
  const dialog = page.getByRole("dialog", { name: "Браузер саундтреков" });
  await dialog.getByRole("textbox", { name: "Поиск саундтреков" }).fill("Маршрут");
  await dialog.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(dialog.getByText("Data from OSTDB (ostdb.net)")).toBeVisible();
  if (process.env.LUMORA_CAPTURE === "providers") {
    await dialog.screenshot({ path: "docs/screenshots/providers-desktop.jpg", quality: 90 });
  }
  await dialog.getByRole("button", { name: /Далёкие звёзды/ }).click();
  await expect(dialog.getByRole("button", { name: "Найти аудиофайлы" })).toBeEnabled();
  await expect(dialog.getByRole("button", { name: "Spotify", exact: true })).toBeEnabled();
  await dialog.getByRole("button", { name: "К результатам" }).click();
  await dialog.getByRole("button", { name: /Долина в сумерках/ }).click();
  await expect(dialog.getByRole("button", { name: "Прослушать Тихая орбита" })).toHaveCount(0);
  await expect(dialog.getByRole("checkbox", { name: "Выбрать Тихая орбита" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Открыть альбом на сайте · Тихая орбита" }).click();
  expect(await invoke("test_opened")).toBe("https://archive.org/details/dusk");
  await dialog.getByRole("combobox", { name: "Формат Первый свет" }).selectOption(JSON.stringify(["dusk", "First.flac"]));
  await dialog.getByRole("button", { name: "Прослушать Первый свет" }).click();
  const seek = dialog.getByRole("slider", { name: "Позиция предпрослушивания" });
  await expect(seek).toBeEnabled();
  await seek.evaluate((input: HTMLInputElement) => {
    input.value = "12200";
    input.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", bubbles: true }));
  });
  await expect(dialog.getByText("0:12", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Начинать отсюда" }).click();

  const download = dialog.getByRole("button", { name: "Скачать и добавить" });
  await download.click();
  await expect(dialog.getByRole("progressbar", { name: "Загрузка Первый свет" })).toBeVisible();
  expect(await invoke("test_chosen")).toEqual([{ item: "dusk", file: "First.flac" }]);
  await page.keyboard.press("F10");
  await expect(page.locator(".gamepad-mode").getByRole("dialog", { name: "Браузер саундтреков" })).toBeVisible();
  await expect(dialog.getByRole("checkbox", { name: "Выбрать Первый свет" })).toBeChecked();
  if (process.env.LUMORA_CAPTURE === "providers") {
    await page.locator(".gamepad-mode").screenshot({ path: "docs/screenshots/providers-gamepad.jpg", quality: 90 });
  }
  await dialog.getByRole("button", { name: "Отменить загрузку" }).focus();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("alert")).toHaveText(/Операция отменена/);
  await dialog.getByRole("button", { name: "Скачать выбранные" }).click();
  await expect(dialog.getByRole("progressbar", { name: "Загрузка Первый свет" })).toBeVisible();
  await invoke("test_download");
  await expect(dialog.getByText("Сохранено в музыкальную библиотеку · 1")).toBeVisible();
  expect(await invoke("test_saved")).toBeUndefined();
  await dialog.getByRole("button", { name: "Добавить выбранные" }).click();
  await expect(dialog.getByText("Добавлено в плейлист · 1")).toBeVisible();
  expect(await invoke("test_saved")).toMatchObject({ playlist: { tracks: [{ title: "Первый свет", start: 12, provider: "archive" }] } });
  const destination = dialog.getByRole("combobox", { name: "Куда добавить композиции" });
  await destination.focus();
  await page.keyboard.press("Enter");
  const picker = page.getByRole("dialog", { name: "Куда добавить композиции" });
  await expect(picker).toBeVisible();
  await expect(picker.getByRole("button", { name: "Общий плейлист Lumora", exact: true })).toBeFocused();
  await picker.getByRole("button", { name: "Маршрут", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(destination).toBeFocused();
  await expect(destination).toHaveValue("route");
  await dialog.getByRole("button", { name: "Добавить из файла", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Локальная библиотека", exact: true })).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: "Прослушать Локальная орбита" }).click();
  await expect(dialog.getByRole("button", { name: "Пауза", exact: true })).toBeEnabled();
  await dialog.getByRole("checkbox", { name: "Выбрать Локальная орбита" }).check();
  await expect(dialog.getByRole("button", { name: "Добавить выбранные" })).toBeEnabled();
  await invoke("test_fail_archive");
  await dialog.getByRole("button", { name: "Все результаты", exact: true }).click();
  await expect(dialog.getByRole("alert")).toHaveText(/Не удалось подключиться к Internet Archive/);
  await expect(dialog.getByRole("button", { name: /Далёкие звёзды/ })).toBeVisible();
  await dialog.getByRole("button", { name: "Закрыть", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});
