import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

const channel = process.env.BILAYER_HISTORY_E_CHROMIUM_CHANNEL ?? "chrome";
export default defineConfig({
  testDir: ".",
  testMatch: ["history-e-browser.spec.mjs", "history-e-extension.spec.mjs"],
  workers: 1,
  timeout: 25000,
  reporter: "list",
  outputDir: join(tmpdir(), `bilayer-history-e-playwright-${randomUUID()}`),
  use: { browserName: "chromium", channel, locale: "en-US", timezoneId: "UTC" },
});
