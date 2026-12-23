# 第三方许可清单

[English](third-party-licenses.md) · 简体中文

本文记录发布包（Chrome / Firefox 扩展包、Safari App 与 DMG）实际携带的第三方材料、各自许可与声明所在位置。审计基于 2026-12-22 的 `dev` 与根 `package-lock.json`；依赖或素材变化后按文末方法复查。

## 声明位置

- **随包许可页：** `extension/src/settings/third-party-notices.html`，由 `scripts/notice-html.mjs` 生成，构建时原样复制到三端产物的 `src/settings/third-party-notices.html`，设置页「关于」提供入口。Safari App 内嵌同一份扩展资源。
- **一致性守卫：** `tests/runtime/notice-html.test.mjs` 要求许可页与生成器输出逐字节一致、条目顺序固定、描述中的版本与锁定安装一致；`npm run check` 复核产物中的字体字节与字体许可全文，并运行 `auditPackagedThirdPartyAssets` 校验 `ui/src/assets/` 下已登记的第三方素材（如 `tmdb-logo.svg`）、拒绝未登记文件。
- **Bilayer 自身：** 根目录 `LICENSE`（MIT），全文同时写入许可页。

## 随包软件

清单来自三端构建的 sourcemap（Chrome、Firefox、Safari 的包集合相同）。版本均从锁定安装读取，下表为本次审计时的值。

| 组件 | 版本 | 许可 | 引入方式 |
| --- | --- | --- | --- |
| Vue（vue、@vue/runtime-dom、runtime-core、reactivity、shared） | 3.5.44 | MIT | 直接依赖 |
| reka-ui | 2.11.0 | MIT | 直接依赖 |
| VueUse（@vueuse/core、@vueuse/shared） | 14.4.0 | MIT | reka-ui 自带的嵌套副本；根依赖 15.0.0 未被打包 |
| Floating UI（@floating-ui/core、dom、utils） | 1.8.0 / 1.8.0 / 0.2.12 | MIT | reka-ui |
| @floating-ui/vue | 2.0.1 | MIT（版权行与上一项不同，单列） | reka-ui |
| aria-hidden | 1.2.6 | MIT | reka-ui |
| defu | 6.1.7 | MIT | reka-ui |
| ohash | 2.0.12 | MIT | reka-ui |
| i18next | 26.5.2 | MIT | 直接依赖 |
| i18next-vue | 5.4.0 | MIT | 直接依赖 |
| @lucide/vue | 1.59.0 | ISC，Feather 派生图标为 MIT | 直接依赖 |
| semver | 7.8.6 | ISC | 直接依赖 |
| WXT 运行时（wxt、@wxt-dev/browser、@wxt-dev/storage） | 0.21.4 / 0.3.5 / 1.3.0 | MIT | 构建框架注入；npm 包不带 LICENSE，原文取自上游仓库并内嵌在生成器中 |
| superlock | 1.4.1 | MIT | @wxt-dev/storage |
| Tailwind CSS 生成的主题变量与工具类 | 4.3.3 | MIT | 样式构建产物 |

`class-variance-authority`、`clsx`、`tailwind-merge` 与根 `@vueuse/core` 虽列在 `dependencies`，本次构建的 sourcemap 中没有出现，未随包；日后进入产物时需补条目。

## 随包数据与素材

| 材料 | 许可 | 声明位置 |
| --- | --- | --- |
| 日语读音候选数据（派生自 mecab-ipadic-2.7.0-20070801，含 ICOT 条款） | NAIST / ICOT 许可，要求随附原版权声明与 NO WARRANTY 条款 | 许可页首段全文；`extension/src/background/japanese_lexicon/manifest.json` 固定源归档、CSV 与通知的 SHA-256 |
| Geist Mono 400 / 500 WOFF2 | SIL OFL 1.1 | `ui/src/assets/fonts/LICENSES.txt`（来源、哈希）、`OFL-Geist.txt`、许可页 |
| Plus Jakarta Sans 500 / 700 WOFF2 | SIL OFL 1.1 | `ui/src/assets/fonts/LICENSES.txt`、`OFL-PlusJakartaSans.txt`、许可页 |
| TMDB 主标志 `ui/src/assets/tmdb-logo.svg` | TMDB 商标与 API 条款（非 MIT；仅按非商用条款用于 API 署名） | `scripts/notice-html.mjs`（固定 2065 字节与 SHA-256）、许可页、`ui/src/settings/ai/GlossaryAttribution.vue`、根目录 `NOTICE` |
| 扩展图标 `extension/icons/*.png` | 维护者自有作品 | 不含第三方素材；权利由维护者确认 |

## 仅开发期使用的依赖

锁文件共 297 个包：MIT 230、MPL-2.0 26、ISC 12、BSD-2-Clause 14、BSD-3-Clause 3、Apache-2.0 10、0BSD 2。MPL-2.0 只出现在 `lightningcss`（Tailwind 构建工具及其平台二进制）与 `axe-core` / `@axe-core/playwright`（可访问性检查），均为开发依赖，不进入发布包。仓库只分发 `package-lock.json`，不分发这些包本身。

## 未覆盖的范围

- **README 与官网截图及实录动图（2026-12-23 复核）：** `docs/screenshots/{appearance.png,appearance-zh.png}` 与 `site/public/demos/demo-{player-menu,appearance-drawer,glossary,live-translation}.{webp,png}` 均使用 Bilayer 自有生产界面、合成播放数据、合成示例字幕与合成/AI 生成背景图录制，不含流媒体平台影片画面、海报或第三方字幕正文。

## 复查方法

1. 在 `wxt.config.ts` 的 `vite.build` 临时加 `sourcemap: true`，运行 `npm run build:chrome`。
2. 汇总 `.output/chrome-mv3/**/*.map` 中 `sources` 指向的 `node_modules/<包名>`（注意 `reka-ui/node_modules/` 下的嵌套副本），与 `scripts/notice-html.mjs` 的 `PACKAGE_ENTRIES` 对照，缺的补条目并重新生成许可页。
3. 检查产物 CSS 的 `/*! ... */` 横幅，确认样式来源。
4. 撤回临时的 sourcemap 改动，运行 `npm test -- --project runtime tests/runtime/notice-html.test.mjs` 与 `npm run check`。
