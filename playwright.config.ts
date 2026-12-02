import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests",
  workers: 2,
  timeout: 25000,
  use: {
    browserName: "chromium",
    channel: "msedge",
    baseURL: "http://127.0.0.1:1421",
    viewport: { width: 1440, height: 900 },
  },
  webServer: {
    command: "npm run preview",
    url: "http://127.0.0.1:1421",
    reuseExistingServer: false,
  },
});
