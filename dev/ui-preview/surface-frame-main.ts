// [INPUT]: 预览路由、宿主替身和 Vue 界面。
// [OUTPUT]: 挂载选定场景并初始化界面语言。
// [POS]: 独立预览的子页面入口。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { createApp, type Component } from "vue";
import I18NextVue from "i18next-vue";
import { installPreviewChromeShim } from "./chromeShim";
import { createLiveFixture, parseLiveScene } from "./translationLiveFixture";
import TranslationLiveCard from "./TranslationLiveCard.vue";

const params = new URLSearchParams(location.search);
const surface = params.get("surface") ?? "settings";
const rawLanguage = params.get("language") ?? "zh_CN";
const language = rawLanguage || "zh_CN";
const isPseudo = language === "pseudo";
const effectiveLocale = isPseudo ? "en" : language;
const theme = params.get("theme") === "dark" ? "dark" : "light";
const partialSiteAccess = params.get("access") !== "granted";

const live = surface === "translation-live" ? createLiveFixture(parseLiveScene(params.get("state"))) : undefined;
const notify = installPreviewChromeShim({ language, theme, partialSiteAccess, live, reducedMotion: params.get("motion") === "reduce" });
if (live) {
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent || event.origin !== location.origin || event.data?.type !== "BILAYER_PREVIEW_TRANSLATION") return;
    switch (event.data.action) {
      case "select": live.select(parseLiveScene(event.data.scene)); break;
      case "next": live.next(); break;
      case "cache": live.cache(); break;
      case "repair": live.repair(); break;
      default: return;
    }
    notify();
  });
}

async function mountSurface(): Promise<void> {
  const [{ translator }, { englishFallback }, { loadSoftFonts }, plus500, plus700, mono400, mono500] = await Promise.all([
    import("../../extension/src/i18n"),
    import("../../extension/src/englishFallback"),
    import("@/components/soft/fonts"),
    import("@/assets/fonts/plus-jakarta-sans-500.woff2?url"),
    import("@/assets/fonts/plus-jakarta-sans-700.woff2?url"),
    import("@/assets/fonts/geist-mono-400.woff2?url"),
    import("@/assets/fonts/geist-mono-500.woff2?url"),
  ]);
  await import("@/styles/app-soft.css");

  let pageComponent: Component;
  if (live) {
    pageComponent = TranslationLiveCard;
  } else if (surface === "onboarding") {
    pageComponent = (await import("@/onboarding/App.vue")).default;
  } else if (surface === "popup") {
    pageComponent = (await import("@/popup/App.vue")).default;
  } else {
    pageComponent = (await import("@/settings/App.vue")).default;
  }

  translator.setFallback(englishFallback);
  await translator.initialize(globalThis.chrome, { page: surface !== "drawer" });
  if (isPseudo) {
    const { buildPseudoBundle } = await import("./pseudoLocale");
    translator.instance.addResourceBundle("en", "translation", buildPseudoBundle(englishFallback), true, true);
    await translator.instance.changeLanguage("en");
  } else if (translator.instance.language !== effectiveLocale) {
    await translator.changeLanguage(effectiveLocale);
  }
  const { localeBcp47, localeDir } = await import("../../extension/src/localeRegistry");
  document.documentElement.lang = localeBcp47(effectiveLocale);
  document.documentElement.dir = localeDir(effectiveLocale);

  createApp(pageComponent).use(I18NextVue, { i18next: translator.instance }).mount("#app");
  void loadSoftFonts(document, effectiveLocale, {
    plusJakartaSans500: new URL(plus500.default, location.href).href,
    plusJakartaSans700: new URL(plus700.default, location.href).href,
    geistMono400: new URL(mono400.default, location.href).href,
    geistMono500: new URL(mono500.default, location.href).href,
  });
}

void mountSurface();
