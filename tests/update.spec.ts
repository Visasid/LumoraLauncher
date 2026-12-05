import { expect, test } from "@playwright/test";
import { mkdir } from "node:fs/promises";

test("shows update progress and preserves Gamepad Mode for a confirmed restart", async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("lumora.boot", "1");
    let fullscreen = false;
    let complete: ((success: boolean) => void) | undefined;
    let resume: unknown;
    let skipped: string | null = null;
    const manifest = {
      version: "0.2.10", size: 4_194_304, publishedAt: "2026-12-04T09:00:00Z",
      changelog: "## Добавлено\n- Быстрая проверка\n<img src=x onerror=alert(1)>",
    };
    const settings = {
      startup: "off", reducedMotion: true, transitions: false, adaptiveColors: true,
      glass: true, showWidgets: true, startupSound: false, uiScale: 100, coverMotion: "off",
    };
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } },
        transformCallback: () => 1,
        invoke: async (command: string, args: { value?: boolean; resume?: unknown; skipped?: string } = {}) => {
          switch (command) {
            case "bootstrap": return { selectedId: "", games: [], settings, artwork: {}, appearance: {},
              library: { entries: {}, collections: [], sessions: [], totalSeconds: 0, sessionCount: 0, totals: {}, pinned: [], hidden: [] } };
            case "plugin:window|is_fullscreen": return fullscreen;
            case "plugin:window|set_fullscreen": fullscreen = args.value === true; return null;
            case "plugin:window|is_minimized": return false;
            case "update_info": return { version: "0.2.0", commit: "abcdef", buildDate: "2026-12-04",
              releases: "https://github.com/example/fixture/releases" };
            case "update_check":
              skipped = args.skipped ?? null;
              return skipped ? { status: "current", update: { checked_at: 1796374800 } }
                : { status: "found", update: { checked_at: 1796374800, manifest } };
            case "update_download": return new Promise<boolean>(done => { complete = done; });
            case "update_cancel": complete?.(false); return null;
            case "update_progress": return { phase: "download", total: manifest.size, received: 2_097_152, bytesPerSecond: 1_048_576 };
            case "update_install": resume = args.resume; return null;
            case "test_download_complete": complete?.(true); return null;
            case "test_resume": return resume;
            default: return null;
          }
        },
      },
    });
  });

  await page.goto("/");
  await expect(page.getByText("Доступно обновление Lumora")).toBeVisible();
  await page.getByRole("button", { name: "Подробнее", exact: true }).click();
  const about = page.getByRole("region", { name: "О Lumora" });
  await expect(page.getByRole("navigation", { name: "Категории настроек" }).getByRole("button").first()).toHaveText("О Lumora");
  await expect(about.getByText("Быстрая проверка")).toBeVisible();
  await expect(about.locator(".update-notes img")).toHaveCount(0);
  await expect(about.getByText("Последняя проверка")).toBeVisible();
  await mkdir("tmp/update-ui", { recursive: true });
  await about.screenshot({ path: "tmp/update-ui/desktop.png", animations: "disabled" });

  await page.keyboard.press("F10");
  await expect(page.locator(".gamepad-mode")).toBeVisible();
  const later = about.getByRole("button", { name: "Скачать и установить при закрытии" });
  await later.focus();
  await page.keyboard.press("Enter");
  await expect(about.getByRole("progressbar", { name: "Загрузка обновления" })).toHaveAttribute("value", "2097152");
  await expect(about.getByText("50%", { exact: true })).toBeVisible();
  await about.screenshot({ path: "tmp/update-ui/download.png", animations: "disabled" });
  await about.getByRole("button", { name: "Отменить загрузку" }).click();
  await expect(later).toBeEnabled();

  await later.click();
  await page.evaluate(() => window.__TAURI_INTERNALS__.invoke("test_download_complete"));
  await expect(about.getByText("Обновление готово к установке")).toBeVisible();
  await about.screenshot({ path: "tmp/update-ui/gamepad.png", animations: "disabled" });

  await about.getByRole("button", { name: "Установить и перезапустить" }).click();
  await expect(page.getByRole("progressbar", { name: "Подготовка к установке" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__TAURI_INTERNALS__.invoke("test_resume")))
    .toEqual({ page: "settings", gamepad: true });
});
