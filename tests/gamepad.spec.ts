import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import type { Game } from "../src/lib/platform";
import type { ArtworkIndex } from "../src/lib/artwork";

const games: Game[] = JSON.parse(readFileSync(new URL("../src/lib/demo-library.json", import.meta.url), "utf8"));

test("TV mode uses controller navigation, restores focus, searches and cancels launch", async ({ page }) => {
  await page.addInitScript(catalog => {
    sessionStorage.setItem("lumora.boot", "true");
    catalog[0].description = "Длинное описание игры с высоким логотипом. ".repeat(55);
    const artwork: ArtworkIndex = { rpg: { matchId: null, assets: { logo: {
      file: "a".repeat(64) + "-full.webp", thumbnail: "", animation: null, provider: "local", providerId: null, credit: null,
    } } } };
    const buttons = Array.from({ length: 17 }, () => ({ pressed: false, value: 0, touched: false }));
    const pad = { buttons, axes: [0, 0, 0, 0], index: 0, connected: true,
      id: "Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)", mapping: "standard" };
    let reads = 0;
    Object.defineProperty(navigator, "getGamepads", { value: () => { reads++; return [pad, null, null, null]; } });
    let fullscreen = false;
    let launchId = "";
    let cancelled = false;
    const entries = Object.fromEntries(catalog.map(game => [game.id, { kind: "exe" }]));
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } },
        transformCallback: () => 1,
        convertFileSrc: () => "/art/rpg-cover.webp",
        invoke: async (command: string, args: { id?: string; value?: boolean } = {}) => {
          if (command === "update_info") return { version: "0.4.0", releases: null };
          if (command === "bootstrap") return {
            games: catalog, selectedId: catalog[0].id, artwork,
            appearance: { rpg: { options: { accent: "#da3434", logoSize: 130 } } },
            settings: { startup: "off", startupSound: false, transitions: false, glass: true, uiScale: 115, gameLaunch: { mode: "off" } },
            library: { entries, sessions: [], totals: {}, collections: [], pinned: [], hidden: [], lastLaunched: {},
              totalSeconds: 0, sessionCount: 0 },
          };
          if (command === "plugin:window|is_fullscreen") return fullscreen;
          if (command === "plugin:path|resolve_directory") return "/fixture";
          if (command === "plugin:window|set_fullscreen") { fullscreen = args.value === true; return; }
          if (command === "plugin:window|is_minimized") return false;
          if (command === "pending_recaps") return [];
          if (command === "begin_game_launch") { launchId = args.id ?? ""; return { phase: "waitingForProcess", sessionId: 10 }; }
          if (command === "game_launch_status") return { phase: cancelled ? "cancelled" : "waitingForProcess", sessionId: 10 };
          if (command === "cancel_game_wait") { cancelled = true; return { phase: "cancelled" }; }
          if (command === "test_state") return { fullscreen, launchId, cancelled, reads };
          return null;
        },
      },
    });
  }, games);
  await page.goto("/");
  await page.bringToFront();
  await expect(page.getByRole("button", { name: "Играть", exact: true })).toBeEnabled();
  const setPad = (button: number, direction = 0) => page.evaluate(({ button, direction }) => {
    const pad = navigator.getGamepads()[0]!;
    if (button >= 0) (pad.buttons[button] as { pressed: boolean }).pressed = Boolean(direction);
    else (pad.axes as number[])[0] = direction;
  }, { button, direction });
  const tap = async (button: number, direction = 1) => {
    await setPad(button, direction);
    await page.waitForTimeout(80);
    await setPad(button);
    await page.waitForTimeout(60);
  };
  const state = () => page.evaluate(() => window.__TAURI_INTERNALS__.invoke("test_state"));
  const tv = page.locator(".gamepad-mode");
  const tile = (title: string) => tv.locator(".tile").filter({ hasText: title });

  await expect.poll(async () => (await state() as { reads: number }).reads).toBeGreaterThan(1);
  await tap(9);
  await expect(tv).toBeVisible();
  await expect.poll(state).toMatchObject({ fullscreen: true });
  await expect(tv.locator('[data-pad-style="playstation"]')).toBeVisible();
  await expect(tile("RPGGame")).toBeFocused();
  await expect(tv.locator(".game-logo")).toBeVisible();
  const footerTone = () => tv.locator(".pad-hints").evaluate(footer => getComputedStyle(footer).backgroundImage);
  const redFooter = await footerTone();
  expect(redFooter).toBe(await tv.locator(".top").evaluate(top => getComputedStyle(top).backgroundImage));
  for (const [width, height] of [[1920, 1080], [960, 640], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => tv.locator(".home").evaluate(home => {
      const box = (selector: string) => home.querySelector(selector)!.getBoundingClientRect();
      return home.scrollHeight <= home.clientHeight + 1 &&
        box(".hero-actions").bottom <= box(".rail").top &&
        box(".dots").bottom <= home.getBoundingClientRect().bottom;
    })).toBe(true);
  }
  if (process.env.LUMORA_CAPTURE === "gamepad") {
    await tv.screenshot({ path: "docs/screenshots/gamepad-home.jpg", quality: 90, animations: "disabled" });
  }

  await tap(-1);
  await expect(tile("WesternGame")).toBeFocused();
  await expect(tile("WesternGame")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(footerTone).not.toBe(redFooter);
  await tap(15);
  await expect(tile("SpaceGame")).toBeFocused();
  await tap(2);
  await expect(tv.locator(".action-menu")).toBeVisible();
  await tap(1);
  await expect(tile("SpaceGame")).toBeFocused();
  await tap(5);
  await expect(tv.getByRole("heading", { name: "Библиотека", exact: true })).toBeVisible();
  await expect(tv).toHaveCSS("--accent", "rgb(196, 181, 253)");
  await tap(4);
  await expect(tile("SpaceGame")).toBeFocused();

  await tap(0);
  await expect(tv.getByRole("button", { name: "Отменить ожидание" })).toBeFocused();
  await expect.poll(state).toMatchObject({ launchId: "space" });
  await tap(1);
  await expect.poll(state).toMatchObject({ cancelled: true });
  await expect(tile("SpaceGame")).toBeFocused();

  await tap(3);
  const keyboard = tv.getByRole("dialog", { name: "Поиск игр" });
  await expect(keyboard).toBeVisible();
  await expect(keyboard.getByRole("button", { name: "й", exact: true })).toBeFocused();
  if (process.env.LUMORA_CAPTURE === "gamepad") {
    await tv.screenshot({ path: "docs/screenshots/gamepad-search.jpg", quality: 90, animations: "disabled" });
  }
  await tap(0);
  await expect(keyboard.getByRole("textbox")).toHaveValue("й");
  await keyboard.getByRole("button", { name: "Готово" }).focus();
  await tap(0);
  await expect(tv.getByRole("textbox", { name: "Поиск игр" })).toHaveValue("й");
  await expect(tv.getByRole("textbox", { name: "Поиск игр" })).toBeFocused();
  await tap(9);
  await expect(tv).toHaveCount(0);
  await expect.poll(state).toMatchObject({ fullscreen: false });
  await expect(page.getByRole("button", { name: "Режим геймпада" })).toBeFocused();
});
