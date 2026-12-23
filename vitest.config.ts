// 限制文件 worker 数量，避免打包进程和 IndexedDB 回归争抢资源。
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = fileURLToPath(new URL(".", import.meta.url));
const uiSrc = fileURLToPath(new URL("./ui/src", import.meta.url));

export default defineConfig({
  resolve: { dedupe: ["vue"] },
  test: {
    maxWorkers: 4,
    projects: [
      {
        resolve: { dedupe: ["vue"] },
        test: {
          name: "runtime",
          root,
          environment: "node",
          include: ["tests/runtime/*.test.mjs"],
          setupFiles: ["tests/runtime/helpers/overlayHarness.mjs"],
          isolate: true,
          sequence: { concurrent: false },
        },
      },
      {
        resolve: {
          dedupe: ["vue"],
          alias: { "@": uiSrc },
        },
        test: {
          name: "ui",
          root,
          environment: "node",
          include: ["ui/src/**/*.test.ts"],
          restoreMocks: true,
          unstubGlobals: true,
        },
      },
      {
        resolve: { dedupe: ["vue"] },
        test: {
          name: "preview",
          root,
          environment: "node",
          include: ["dev/ui-preview/**/*.test.ts"],
          restoreMocks: true,
          unstubGlobals: true,
        },
      },
    ],
  },
});
