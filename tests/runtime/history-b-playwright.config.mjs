import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

const channel = process.env.BILAYER_HISTORY_B_CHROMIUM_CHANNEL;

export default defineConfig({
  testDir: ".",
  testMatch: "history-b-browser.spec.mjs",
  workers: 1,
  timeout: 30000,
  reporter: "list",
  outputDir: join(tmpdir(), `bilayer-history-b-playwright-${randomUUID()}`),
  use: { browserName: "chromium", ...(channel ? { channel } : {}) },
});
