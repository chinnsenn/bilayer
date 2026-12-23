import { defineConfig, type HtmlTagDescriptor, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const root = fileURLToPath(new URL(".", import.meta.url));
const repository = resolve(root, "..");

function preloadCoreFonts(): Plugin {
  return {
    name: "bilayer-preload-core-fonts",
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx): HtmlTagDescriptor[] {
        if (!ctx.bundle) return [];
        const fonts = Object.keys(ctx.bundle)
          .filter((key) => /plus-jakarta-sans-(500|700).*\.woff2$/.test(key))
          .sort();
        return fonts.map((fileName) => ({
          tag: "link",
          attrs: {
            rel: "preload",
            as: "font",
            type: "font/woff2",
            crossorigin: "",
            href: `./${fileName}`,
          },
          injectTo: "head",
        }));
      },
    },
  };
}

export default defineConfig({
  root,
  base: "./",
  plugins: [vue(), tailwindcss(), preloadCoreFonts()],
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
