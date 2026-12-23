import { createApp } from "vue";
import "./preview.css";
import PromptsFixture from "./PromptsFixture.vue";
import { language } from "./fixtures";
import { translator } from "../../extension/src/i18n";
import { loadSoftFonts } from "@/components/soft/fonts";
import en from "../../extension/locales/en.json?url";
import zh from "../../extension/locales/zh_CN.json?url";
import geist400 from "@/assets/fonts/geist-mono-400.woff2?url";
import geist500 from "@/assets/fonts/geist-mono-500.woff2?url";
import jakarta500 from "@/assets/fonts/plus-jakarta-sans-500.woff2?url";
import jakarta700 from "@/assets/fonts/plus-jakarta-sans-700.woff2?url";

const runtime = { runtime: { getURL: (path: string) => (path === "locales/zh_CN.json" ? zh : en) } };
await translator.initialize(runtime, { preference: language });
document.documentElement.lang = language.replace("_", "-");
await loadSoftFonts(document, language, {
  geistMono400: new URL(geist400, location.href).href,
  geistMono500: new URL(geist500, location.href).href,
  plusJakartaSans500: new URL(jakarta500, location.href).href,
  plusJakartaSans700: new URL(jakarta700, location.href).href,
});
createApp(PromptsFixture).mount("#app");
