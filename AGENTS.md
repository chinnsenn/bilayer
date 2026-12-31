Use the repository’s existing build, check, and test commands.

## 项目定位与技术栈

- **Bilayer**：Netflix / YouTube / Bilibili / TED / Vimeo 双语字幕 WebExtension（Chrome / Edge / Firefox / Safari MV3），优先原生字幕，缺失译文时按需接入用户自带的 AI 服务或本机 Ollama。
- **技术栈**：WXT + TypeScript + Vue 3 + Tailwind 4 + i18next + Vitest + Playwright。

## 顶层目录

- [extension/](extension/AGENTS.md) 包含运行时源码（`src/background/`、`src/content/`、`src/page/`）、多语言包（`locales/`）、日语词典与图标资源。
- `ui/`：Vue 3 + Tailwind 4 界面（`settings/`、`onboarding/`、`popup/`、`player-menu/`、`styles/`）。
- `entrypoints/`：WXT 入口（`background.ts`、`bilayer.content.ts`、`*-page-bridge.ts`、`settings/`、`onboarding/`、`popup/`）。
- `site/`：独立落地页（Vue 3 + Vite，部署至 GitHub Pages）；商店外链在 `site/src/content/stores.ts`，各商店的可安装与审核中版本由 `scripts/store-status.mjs` 在部署时写入 `site/src/content/storeStatus.json`（仓库里保持为空），文案合同在 `site/src/content/copy.ts`，各语言文案在 `site/src/content/locales/<id>.ts`（语言与扩展注册表一致），语言判断与浏览器识别在 `site/src/lib/locale.ts` 和 `browser.ts`。
- [scripts/](scripts/AGENTS.md) 包含构建审计、后台启动探针、多语言生成、打包与 Safari 签名脚本。
- [tests/](tests/AGENTS.md) 包含 Vitest 运行时与架构不变量测试（`tests/runtime/`）。
- `dev/ui-preview/`：独立 UI 预览与 Playwright 检查（不进入扩展产物）。
- [docs/](docs/AGENTS.md) 包含架构、开发、公开字幕取样、多语言、分发与商店文案。

## 常用命令

- 类型检查：`npm run typecheck`、`npm run site:typecheck`、`npm run ui:preview:typecheck`
- 构建：`npm run build:chrome`、`npm run build:firefox`、`npm run build:safari`、`npm run site:build`、`npm run ui:preview:build`
- 检查与测试：`npm run check`、`npm test`
- 多语言：`npm run locales:generate`、`npm run locales:check`、`npm run locales:sync-hashes`
- 打包：`npm run package:chrome`、`npm run package:edge`、`npm run package:firefox`、`npm run package:safari`、`npm run package:safari:local`、`npm run package:safari:temporary`、`npm run package:amo-source`

## 站点适配与播放管线

- 站点清单与可选权限单一真相在 `extension/src/siteManifest.json`，注册解析在 `extension/src/siteRegistry.ts` 与 `extension/src/content/siteAdapterRegistry.ts`。
- 内置站点适配器在 `extension/src/content/netflixAdapter.ts`、`youtubeAdapter.ts`、`bilibiliAdapter.ts`，主世界桥在 `entrypoints/*-page-bridge.ts`。
- YouTube 嵌入页由 `extension/src/content/youtubeEmbed.ts` 按帧挂载。后台仲裁焦点。增强隐私域名 `www.youtube-nocookie.com` 按需授权并动态注册（`siteRegistry.ts` 的 `youtubePrivacyEmbed`），不得进入必需权限。
- TED 的按需适配与字幕读取在 `extension/src/content/tedAdapter.ts` 和 `tedSubtitles.ts`。
- Vimeo 独立与嵌入播放器共用 `extension/src/content/vimeoAdapter.ts` 与 `vimeoSubtitles.ts`。
- 播放主控与字幕渲染在 `extension/src/content/content.ts`、`playbackCoordinator.ts`、`overlay.ts`。

## 多语言（i18n）

- 语言注册表在 `extension/locales/index.json` 与 `extension/src/localeRegistry.ts`。
- 全量运行时包在 `extension/locales/<id>.json`；播放页按需子集在 `extension/locales/content/<id>.json`（经 `BILAYER_GET_CONTENT_LOCALE` 下发，不进 `web_accessible_resources`）。
- 源文/译文双哈希跟踪在 `extension/locales/source-hashes.json`；校验与产物反查见 `scripts/check-locales.mjs`、`scripts/generate-locales.mjs`、`scripts/check.mjs`（`auditContentLocaleKeys`）与 [docs/localization.md](docs/localization.md)。

## 术语表模块导航

- 共享合同在 `extension/src/glossary.ts`。后台 `glossary_lookup.ts` 调度识别与接力，`glossary_rank.ts` 生成检索词、聚类并打分。`glossary_transport.ts` 校验权限、限速和退避，`glossary_wikidata.ts` 读取 Wikidata，`glossary_clients.ts` 读取 TVmaze 和 AniList，`glossary_tmdb.ts` 读取 TMDB。`tmdb_credential_settings.ts` 管理 TMDB 凭证与连接检查。
- 跨源实体与演员角色对齐在 `extension/src/background/glossary_entities.ts`。字幕推断在同目录的 `translation_glossary_inference.ts`，证据复核在 `glossary_inference_evidence.ts`。
- 作品解析、作品库管理与有效词条读取在 `extension/src/background/glossary_service.ts`。作品绑定、按语言自动缓存、用户覆盖、模型译名、独立观看记录和原子整部作品删除在 `extension/src/background/glossary_store.ts`，共享事务/绑定辅助在 `glossary_store_shared.ts`，推断候选与撤销在 `glossary_inference_store.ts`，数据库升级在同目录的 `background_db.ts`。
- 发送方与播放身份校验在 `extension/src/background/glossary_messages.ts`；独立 `workId` 管理仅允许扩展自有界面，播放页仍必须通过已核验媒体绑定。消息路由和服务注入在同目录的 `message_router.ts` 与 `service_worker.ts`。
- 翻译命中在 `extension/src/background/translation_block_glossary.ts`，块术语运行时生命周期在同目录的 `translation_block_glossary_runtime.ts`，缺名补译在同目录的 `translation_glossary_completion.ts`。翻译执行与块诊断衔接在 `translation_block_executor.ts` 与 `translation_block_record.ts`；已出现记录只在真实原文命中的接受行提交后持久化，不跟随诊断清理。
- 可选剧情背景在 `extension/src/background/translation_plot_context.ts`，Netflix 分集简介合同在 `extension/src/episodePlotContext.ts`。
- 播放作品状态在 `extension/src/content/playbackGlossary.ts`。`ui/src/player-menu/Panel.vue` 把 `GlossaryMenuRow.vue` 作为设置列表里的一行（窄密度或阻断态放在面板顶部），`GlossaryQuickView.vue` 提供只读快速视图，`glossaryStatus.ts` 生成来源与本次播放命中状态；`extension/src/content/contentContextMenu.ts` 与 `subtitleContextMenu.ts` 提供字幕右键新增入口。
- 完整术语表在 `ui/src/settings/ai/AiGlossaryPage.vue`，词条编辑、作品选择与权限状态由同目录的 `GlossaryTermForm.vue`、`GlossaryEntryRow.vue`、`GlossaryWorkSelector.vue`、`glossaryEditor.ts` 与 `useGlossaryPermission.ts` 提供。`GlossaryInferenceRow.vue` 提供推断建议审核，`TmdbSettings.vue` 提供凭证设置。`AiGlossarySection.vue` 是共用默认入口，`ui/src/settings/App.vue` 承载子页面和抽屉定位。
- 抽屉授权与词条定位在 `extension/src/background/settings_navigation.ts`、`ui/src/lib/runtime.ts`；诊断词条投影在 `ui/src/settings/usage/glossaryDiagnostics.ts`。`extension/src/content/playerEditPause.ts` 为外观与术语表编辑共享暂停恢复权，`settingsDrawer.ts` 核验 iframe 编辑通知。

## Git 与发布注意

- 推送前先运行 `git remote -v` 与 `git branch -vv` 核对目标远端与分支，未获明确指示不擅自推送。
- 版本号规则见 [CONTRIBUTING.md](CONTRIBUTING.md)，一键发布、商店密钥与审核状态见 [docs/distribution.md](docs/distribution.md)。
