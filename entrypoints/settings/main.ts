import { createApp } from "vue";
import I18NextVue from "i18next-vue";
import { translator } from "../../extension/src/i18n";
import { englishFallback } from "../../extension/src/englishFallback";
import "../../ui/src/styles/app-soft.css";
import App from "../../ui/src/settings/App.vue";
import { loadSoftFonts } from "../../ui/src/components/soft/fonts";
import plusJakartaSans500 from "../../ui/src/assets/fonts/plus-jakarta-sans-500.woff2?url";
import plusJakartaSans700 from "../../ui/src/assets/fonts/plus-jakarta-sans-700.woff2?url";
import geistMono400 from "../../ui/src/assets/fonts/geist-mono-400.woff2?url";
import geistMono500 from "../../ui/src/assets/fonts/geist-mono-500.woff2?url";

// 内嵌设置必须由后台授权，不能由宿主网站自行嵌入后直接显示服务与诊断。
const runtime = globalThis.browser ?? globalThis.chrome;
async function mountSettings(): Promise<void> {
  const embedded = window.parent !== window;
  const authorized = !embedded || await new Promise<boolean>((resolve) => {
    runtime.runtime.sendMessage({ type: "BILAYER_AUTHORIZE_SETTINGS_DRAWER" }, (response: unknown) => {
      resolve(!runtime.runtime.lastError && typeof response === "object" && response !== null
        && "ok" in response && response.ok === true);
    });
  });
  translator.setFallback(englishFallback);
  // 抽屉经 storage.onChanged 原位换语言，保留正在编辑的设置状态。
  await translator.initialize(runtime, { page: !embedded });
  if (!authorized) {
    const root = document.getElementById("app");
    if (root) {
      const message = document.createElement("p");
      message.textContent = translator.instance.t("popupSettingsFailed");
      const close = document.createElement("button");
      close.textContent = translator.instance.t("commonClose");
      close.onclick = () => window.parent.postMessage({ type: "BILAYER_SETTINGS_DRAWER_CLOSE" }, "*");
      root.append(message, close);
    }
    return;
  }
  createApp(App).use(I18NextVue, { i18next: translator.instance }).mount("#app");
  void loadSoftFonts(document, translator.instance.language, {
    plusJakartaSans500: new URL(plusJakartaSans500, location.href).href,
    plusJakartaSans700: new URL(plusJakartaSans700, location.href).href,
    geistMono400: new URL(geistMono400, location.href).href,
    geistMono500: new URL(geistMono500, location.href).href,
  });
}
void mountSettings();
