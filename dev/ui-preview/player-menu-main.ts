import { createApp } from "vue";
import "./preview.css";
import PlayerMenuFixture from "./PlayerMenuFixture.vue";
import { translator } from "../../extension/src/i18n";
import { initializeContentTranslator } from "./locale";
import { language } from "./fixtures";
import { installPreviewChromeShim } from "./chromeShim";
import { loadSoftFonts } from "@/components/soft/fonts";
import geist400 from "@/assets/fonts/geist-mono-400.woff2?url";
import geist500 from "@/assets/fonts/geist-mono-500.woff2?url";
import jakarta500 from "@/assets/fonts/plus-jakarta-sans-500.woff2?url";
import jakarta700 from "@/assets/fonts/plus-jakarta-sans-700.woff2?url";

if (new URLSearchParams(location.search).get('glossary') === '1') installPreviewChromeShim({ language, theme: 'dark' });
await initializeContentTranslator(translator);
document.documentElement.lang = language.replace("_", "-");
await loadSoftFonts(document, language, {
  geistMono400: new URL(geist400, location.href).href,
  geistMono500: new URL(geist500, location.href).href,
  plusJakartaSans500: new URL(jakarta500, location.href).href,
  plusJakartaSans700: new URL(jakarta700, location.href).href,
});
createApp(PlayerMenuFixture).mount("#app");
