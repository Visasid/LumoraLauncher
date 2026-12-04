import { expect, test } from "@playwright/test";

test("shows SteamGridDB image status and plays the original cover at the requested home ratio", async ({ page }) => {
  const thumbnail = "https://cdn.steamgriddb.com/grid_thumb/fixture.png";
  const original = "https://cdn.steamgriddb.com/grid/fixture.gif";
  let finishThumbnail!: () => void;
  const waitForThumbnail = new Promise<void>(resolve => { finishThumbnail = resolve; });
  await page.route(thumbnail, async route => {
    await waitForThumbnail;
    await route.fulfill({ path: "src-tauri/icons/32x32.png", contentType: "image/png" });
  });
  await page.route(original, route => route.fulfill({
    contentType: "image/gif",
    body: Buffer.from(
      "47494638396101000100800000ff000000ff0021ff0b4e45545343415045322e300301000000" +
      "21f90400140000002c000000000100010000020244010021f90400140000002c00000000010001000002024c01003b", "hex",
    ),
  }));
  await page.addInitScript(({ thumbnail, original }) => {
    const game = { id: "fixture", title: "Тестовая игра", subtitle: "", description: "",
      genre: "", year: "", accent: "#bfa8ff", hero: "/art/rpg.webp", cover: "/art/rpg-cover.webp",
      wordmark: "", chapter: "", favorite: false };
    const artwork = { fixture: { matchId: 42, assets: {} } };
    let finishSave: (() => void) | undefined;
    sessionStorage.setItem("lumora.boot", "1");
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } },
        transformCallback: () => 1,
        invoke: async (command: string) => {
          switch (command) {
            case "bootstrap": return { games: [game], selectedId: game.id, settings: { startup: "off" },
              artwork, appearance: {}, library: { entries: {}, collections: [], sessions: [],
                totalSeconds: 0, sessionCount: 0, totals: {}, pinned: [], hidden: [] } };
            case "update_info": return { version: "0.2.1-beta.2", releases: null };
            case "art_key_status": return true;
            case "art_gallery": return { choices: [{
              token: "fixture", provider: "steamgriddb", providerId: "42", preview: thumbnail,
              motionPreview: original, width: 600, height: 900, credit: null, mime: "image/gif",
            }], hasMore: false };
            case "art_apply":
              await new Promise<void>(resolve => { finishSave = resolve; });
              return artwork;
            case "fixture_finish_save": finishSave?.(); return null;
            default: return null;
          }
        },
      },
    });
  }, { thumbnail, original });
  await page.goto("/");
  const tile = page.locator(".strip .tile").first();
  async function expectRatio() {
    const size = await tile.boundingBox();
    expect(size).not.toBeNull();
    expect(Math.abs(size!.height - size!.width * 43 / 92)).toBeLessThan(1);
  }
  await expect(tile).toBeVisible();
  await expectRatio();
  await page.keyboard.press("F10");
  await expect(page.locator(".gamepad-mode")).toBeVisible();
  await expectRatio();
  await page.keyboard.press("F10");
  await expect(page.locator(".gamepad-mode")).toHaveCount(0);

  await tile.click({ button: "right" });
  await page.getByRole("button", { name: "Оформление", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Оформление игры" });
  const image = dialog.locator(".art-result-preview");
  await expect(image.getByText("Загрузка…")).toBeVisible();
  finishThumbnail();
  await expect(image).toHaveAttribute("data-loaded", "true");
  await dialog.getByRole("button", { name: "Предпросмотр анимации" }).click();
  await expect(image.locator("img")).toHaveAttribute("src", original);
  await expect(image).toHaveAttribute("data-loaded", "true");
  await dialog.locator(".art-result").click();
  await expect(image.getByText("Сохраняем…")).toBeVisible();
  await page.evaluate(() => window.__TAURI_INTERNALS__.invoke("fixture_finish_save"));
  await expect(dialog.getByText("Изображение сохранено и доступно офлайн.")).toBeVisible();
});
