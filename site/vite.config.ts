import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const root = fileURLToPath(new URL(".", import.meta.url));
const repository = resolve(root, "..");

export default defineConfig({
  root,
  base: "./",
  plugins: [vue(), tailwindcss()],
  resolve: {
    dedupe: ["vue"],
    alias: {
      "@ui": resolve(repository, "ui/src"),
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5175,
    strictPort: true,
    fs: { allow: [repository] },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
