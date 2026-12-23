import { createApp } from "vue";
import I18NextVue from "i18next-vue";
import { translator } from "../../extension/src/i18n";
import { englishFallback } from "../../extension/src/englishFallback";
import "../../ui/src/styles/app-soft.css";
import App from "../../ui/src/onboarding/App.vue";
import { loadSoftFonts } from "../../ui/src/components/soft/fonts";
import plusJakartaSans500 from "../../ui/src/assets/fonts/plus-jakarta-sans-500.woff2?url";
import plusJakartaSans700 from "../../ui/src/assets/fonts/plus-jakarta-sans-700.woff2?url";
import geistMono400 from "../../ui/src/assets/fonts/geist-mono-400.woff2?url";
import geistMono500 from "../../ui/src/assets/fonts/geist-mono-500.woff2?url";

// 页面同样不得显示键名：包内 locales JSON 读不到时用编进 bundle 的英文原文顶上。
translator.setFallback(englishFallback);
void translator.initialize(globalThis.browser ?? globalThis.chrome, { page: true }).then(() => {
  createApp(App).use(I18NextVue, { i18next: translator.instance }).mount("#app");
  void loadSoftFonts(document, translator.instance.language, {
    plusJakartaSans500: new URL(plusJakartaSans500, location.href).href,
    plusJakartaSans700: new URL(plusJakartaSans700, location.href).href,
    geistMono400: new URL(geistMono400, location.href).href,
    geistMono500: new URL(geistMono500, location.href).href,
  });
});
