import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

const channel = process.env.BILAYER_HISTORY_D_CHROMIUM_CHANNEL;

export default defineConfig({
  testDir: ".",
  testMatch: "history-d-browser.spec.mjs",
  workers: 1,
  timeout: 25000,
  reporter: "list",
  outputDir: join(tmpdir(), `bilayer-history-d-playwright-${randomUUID()}`),
  use: {
    browserName: "chromium",
    locale: "en-US",
    timezoneId: "UTC",
    deviceScaleFactor: 1,
    reducedMotion: "reduce",
    ...(channel ? { channel } : {}),
  },
});
