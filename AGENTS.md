Use the repository’s existing build, check, and test commands.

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
