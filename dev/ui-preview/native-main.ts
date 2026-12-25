import { createApp } from "vue";
import "./preview.css";
import NativeFixture from "./NativeFixture.vue";
import { initializeContentTranslator, localeReady } from "./locale";
import { language } from "./fixtures";
import { translator } from "../../extension/src/i18n";

await localeReady;
// 生产内容模块（原生列、快捷面板）读取 translator 单例；预览页只初始化它，不写 uiLanguage。
await initializeContentTranslator(translator);
document.documentElement.lang = language.replace("_", "-");

const scope = globalThis as { chrome?: { runtime?: unknown } };
// player-menu/controller 用 runtime.getURL 拼字体路径；预览页没有扩展 runtime，只提供只读 URL 能力。
// Chrome 自身已暴露 window.chrome（无 runtime），因此只补缺而不是整体覆盖。
if (scope.chrome?.runtime === undefined)
  scope.chrome = { ...(scope.chrome ?? {}), runtime: { getURL: (path: string) => new URL(path.replace(/^\//, ""), location.origin + "/").href } };

createApp(NativeFixture).mount("#app");
