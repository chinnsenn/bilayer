import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
const root = fileURLToPath(new URL(".", import.meta.url));
const repository = resolve(root, "../..");
export default defineConfig({
  root, plugins: [vue(), tailwindcss()],
  resolve: { dedupe: ["vue"], alias: { "@": resolve(repository, "ui/src") } },
  server: { host: "127.0.0.1", port: 5174, strictPort: true, fs: { allow: [repository] } },
  build: {
    rollupOptions: {
      input: {
        gallery: resolve(root, "index.html"),
        surfaces: resolve(root, "surfaces.html"),
        "surface-frame": resolve(root, "surface-frame.html"),
        "player-menu": resolve(root, "player-menu.html"),
        native: resolve(root, "native.html"),
        prompts: resolve(root, "prompts.html"),
        "translation-live": resolve(root, "translation-live.html"),
      },
    },
  },
});
