// 按工作树隔离证据目录，避免并行验收互相覆盖。
import { defineConfig } from "@playwright/test";
import { basename, resolve } from "node:path";
const evidence = resolve("/tmp/bilayer-p3-checks", basename(resolve(".")));
export default defineConfig({
  testDir: ".", fullyParallel: false, workers: 1, timeout: 60000,
  outputDir: resolve(evidence, "results"),
  reporter: [["list"], ["json", { outputFile: resolve(evidence, "report.json") }]],
  use: {
    baseURL: "http://127.0.0.1:5174", locale: "en-US", timezoneId: "UTC", deviceScaleFactor: 1,
    contextOptions: { reducedMotion: "reduce" }, trace: "retain-on-failure",
  },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "firefox", use: { browserName: "firefox" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
  webServer: { command: "npm run ui:preview", url: "http://127.0.0.1:5174", reuseExistingServer: false, timeout: 60000 },
});
