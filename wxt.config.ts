// [INPUT]: 依赖站点清单、语言生成、构建标识和预览隔离检查。
// [OUTPUT]: 导出 WXT 配置并生成浏览器清单与公开资源。
// [POS]: 三端构建、主页面与嵌入帧的注入边界。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "wxt";
import { generateLocales } from "./scripts/generate-locales.mjs";
import { previewSourceGuard } from "./scripts/check-preview.mjs";
import { formatBuildStamp, resolveBuildTime, resolveGitSha, versionName } from "./scripts/build-metadata.mjs";

const extensionDir = fileURLToPath(new URL("./extension", import.meta.url));
const version = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version;
const buildVersionName = versionName(version, formatBuildStamp(resolveBuildTime()), resolveGitSha());

/** 现有 manifest 的站点范围：全部源自 extension/src/siteManifest.json，避免多处硬编码漂移 */
const siteManifest = JSON.parse(readFileSync(join(extensionDir, "src/siteManifest.json"), "utf8")) as {
  youtubeEmbedHosts: string[];
  tedHosts: string[];
  vimeoHosts: string[];
  staticSites: Array<{
    id: string;
    name: string;
    homeUrl: string;
    hosts: string[];
    subtitleHostPermissions: string[];
    pageBridge: string | null;
  }>;
  defaultAiHostPermissions: string[];
  optionalHostPermissions: string[];
};
const SITE_MATCHES = siteManifest.staticSites.flatMap((site) => site.hosts.map((host) => `https://${host}/*`));
const HOST_PERMISSIONS = [
  ...siteManifest.staticSites.flatMap((site) => [
    ...site.hosts.map((host) => `https://${host}/*`),
    ...site.subtitleHostPermissions,
  ]),
  ...siteManifest.youtubeEmbedHosts.map(host => `https://${host}/*`).filter(match => !SITE_MATCHES.includes(match)),
  ...siteManifest.defaultAiHostPermissions,
];
const OPTIONAL_HOST_PERMISSIONS = [...siteManifest.optionalHostPermissions];
const PAGE_BRIDGES = siteManifest.staticSites
  .map((site) => site.pageBridge)
  .filter((bridge): bridge is string => typeof bridge === "string" && bridge.length > 0);

/** 运行时经 runtime.getURL 读取的包内路径：词典清单与分片、许可页 */
const LEXICON_DIR = "src/background/japanese_lexicon";
const NOTICES_PATH = "src/settings/third-party-notices.html";

/** 目录下按后缀列出文件名（不递归），用于静态资源白名单 */
function filesIn(directory: string, extension: string): string[] {
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(extension))
    .map((entry) => entry.name)
    .sort();
}

/** 静态资源清单：只有这些文件进入产物，目录内的 AGENTS.md 与源码不复制 */
async function publicAssets(browser: string): Promise<Array<{ absoluteSrc: string; relativeDest: string }>> {
  // 普通构建只硬性要求清单三键与 strict 语言，其余缺口列出后逐键回退英文；打包脚本与 npm run check 默认严格。
  await generateLocales({ allowNonStrictGaps: true });
  const assets: Array<{ absoluteSrc: string; relativeDest: string }> = [];
  const add = (source: string, dest: string) => assets.push({ absoluteSrc: join(extensionDir, source), relativeDest: dest });

  for (const name of filesIn(join(extensionDir, "icons"), ".png")) {
    if (browser !== "safari" && name === "icon-source.png") continue;
    add(`icons/${name}`, `icons/${name}`);
  }
  for (const name of filesIn(join(extensionDir, LEXICON_DIR), ".json")) add(`${LEXICON_DIR}/${name}`, `${LEXICON_DIR}/${name}`);
  add(NOTICES_PATH, NOTICES_PATH);

  // manifest 只消费派生的三键；设置页读取完整 locales JSON，content script 按需读取精简子集
  const registeredLocales = JSON.parse(readFileSync(join(extensionDir, "locales/index.json"), "utf8")) as Array<{ id: string }>;
  for (const { id } of registeredLocales) {
    add(`_locales/${id}/messages.json`, `_locales/${id}/messages.json`);
    add(`locales/${id}.json`, `locales/${id}.json`);
    add(`locales/content/${id}.json`, `locales/content/${id}.json`);
  }
  return assets;
}

export default defineConfig({
  manifestVersion: 3,
  modules: ["@wxt-dev/module-vue"],
  // 运行时与 ui 全部使用显式 import；关闭 WXT 自动导入，避免隐式全局与生成类型漂移
  imports: false,
  srcDir: "ui/src",
  entrypointsDir: "../../entrypoints",
  // 权限按浏览器分支：Chrome 的 UA 头依赖 declarativeNetRequestWithHostAccess，
  // Firefox 与 Safari 既不支持也不应声明该权限。
  manifest: ({ browser }) => ({
    name: "__MSG_extName__",
    description: "__MSG_extDescription__",
    default_locale: "en",
    version,
    ...(browser === "chrome" ? { version_name: buildVersionName } : {}),
    ...(browser === "chrome" ? { minimum_chrome_version: "111" } : {}),
    icons: {
      "16": "icons/icon-16.png",
      "32": "icons/icon-32.png",
      "48": "icons/icon-48.png",
      "96": "icons/icon-96.png",
      "128": "icons/icon-128.png",
      "256": "icons/icon-256.png",
      "512": "icons/icon-512.png",
      ...(browser === "safari" ? { "1024": "icons/icon-source.png" } : {}),
    },
    // Chrome 的 UA 自定义头经 session DNR 精确到单个 URL；Firefox / Safari 不走该权限。
    // Safari 的诊断保存面板由宿主 App 呈现，扩展侧只需 nativeMessaging 把正文交给 .appex。
    permissions: [
      "storage",
      "activeTab",
      "scripting",
      ...(browser === "chrome" ? ["declarativeNetRequestWithHostAccess"] : []),
      ...(browser === "safari" ? ["nativeMessaging"] : []),
    ],
    host_permissions: HOST_PERMISSIONS,
    optional_host_permissions: OPTIONAL_HOST_PERMISSIONS,
    // 工具栏打开四项 popup；不再用 action.onClicked 直接开设置页。
    action: { default_title: "__MSG_extActionTitle__", default_popup: "popup.html" },
    // Firefox MV3 需要固定扩展 ID 与安装同意类别；与 scripts/package-firefox.mjs 的原值一致，打包不再另行补写。
    // gecko 键只写入 Firefox 清单。
    ...(browser === "firefox" ? {
      browser_specific_settings: {
        gecko: {
          id: "bilayer@chinnsenn.com",
          strict_min_version: "140.0",
          data_collection_permissions: { required: ["authenticationInfo", "websiteContent"] },
        },
      },
    } : {}),
    web_accessible_resources: [
      // YouTube 的强制 CSP/Trusted Types 阻止 DOM 注入；后台 executeScript 加载其包内 IIFE，无需 WAR。
      {
        resources: [
          "settings.html",
          ...PAGE_BRIDGES,
          "icons/icon-128.png",
          "assets/*.woff2",
        ],
        matches: SITE_MATCHES,
      },
      {
        resources: ["settings.html", "icons/icon-128.png", "assets/*.woff2"],
        matches: [...siteManifest.tedHosts, ...siteManifest.vimeoHosts].map(host => `https://${host}/*`),
      },
    ],
  }),
  vite: () => ({
    resolve: { dedupe: ["vue"] },
    define: { "import.meta.env.BILAYER_VERSION_NAME": JSON.stringify(buildVersionName) },
    plugins: [tailwindcss(), previewSourceGuard(fileURLToPath(new URL(".", import.meta.url)))],
    build: {
      target: ["safari18", "chrome111", "firefox140"],
      // 扩展页无需 modulepreload polyfill
      modulePreload: { polyfill: false },
    },
  }),
  hooks: {
    "build:manifestGenerated": (_wxt, manifest) => {
      const playback = manifest.content_scripts?.find(script => script.js?.includes("content-scripts/bilayer.js"));
      if (!playback || !manifest.content_scripts) return;
      const matches = siteManifest.youtubeEmbedHosts.map(host => `https://${host}/embed/*`);
      manifest.content_scripts.push({ ...playback, matches, all_frames: true });
      playback.exclude_matches = matches.filter(match => SITE_MATCHES.includes(new URL(match).origin + "/*"));
    },
    "build:publicAssets": async (wxt, files) => {
      files.push(...await publicAssets(wxt.config.browser));
    },
    "prepare:publicPaths": (_wxt, paths) => {
      paths.push({ type: "string", path: NOTICES_PATH });
      paths.push({ type: "templateLiteral", path: `${LEXICON_DIR}/*.json` });
      paths.push({ type: "templateLiteral", path: "locales/*.json" });
      paths.push({ type: "templateLiteral", path: "locales/content/*.json" });
    },
  },
});
