import { createApp } from "vue";
import I18NextVue from "i18next-vue";
import "./preview.css";
import App from "./App.vue";
import { localeReady, previewTranslator } from "./locale";
await localeReady;
createApp(App).use(I18NextVue, { i18next: previewTranslator.instance }).mount("#app");
