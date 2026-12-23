# Bilayer 隐式不变量台账

基线 `61cfe9a44f8c4f9fab984da7b5e8aa05b7a72db9` 的 953 个 tracked 路径仅作固定盘点分母。`invariant-inventory.mjs` 可展开逐路径映射，每个基线路径恰好归一组。运行证据载入当前树源码，不从基线分母推导当前行为。`subtitleTimelineIndex.ts` 由 M06 补充登记；本轮 `invariant-import-port.mjs`、`invariant-replay.test.mjs` 是 M15/M27 的新增证据入口，均未回填固定分母。

证据 `P` 为附带前提的源码证明，`E` 为有限域穷举，`S` 为固定种子采样，`B` 保留原反例输入并用当前真实导出、受控端口和独立判据验证，`U` 为待判定义务。B01–B05 当前默认要求 `violated:false`，B06 为已修复回归门禁；不由两个相同错误的对照推导正确。部署边界、机械盘点和运行证据各有独立分母。

补强证据以 `invariant-obligations.md` 为准，逐组列出本地义务、已跑证据与未闭合项的条件。下文的 U 说明对应宿主或原有边界的未闭合状态。

## 播放、三站与内容边界

### M01 扩展启动
files entrypoints/**

入口 `defineBackground`、`defineContentScript`、三个页面桥 IIFE、popup/settings/onboarding HTML 与 `main.ts`。前提 WXT 按入口生成清单，执行世界由宿主决定。谓词 worker 安装一次路由，三站内容按匹配范围启动，三项扩展视图挂载各自根组件。结果 U，已登记源接线。实际 MV3 休眠唤醒、Safari 注入时机和包内入口路径待判定。

### M02 站点域、会话与访问
files extension/src/siteRegistry.ts extension/src/background/{site_access,sender_context,settings_navigation}.ts extension/src/content/{playbackCoordinator,playbackSession,playbackState,playbackSettings,playbackMessages,siteAdapter,ports,types}.ts

入口 `siteForUrl`、`verifiedPlaybackMediaId`、`createSiteAccess`、`createSettingsNavigation`、`syncContext`、`reducePlaybackSession`。前提浏览器提供 sender/frame 与当前页面事实，站点报告的 context/revision 可按宿主重新验证。谓词 URL、mediaId、权限与 top frame 归属一致，旧 revision/旧上下文无法覆盖当前选择，同片新播放器保留本片覆盖，换片回到默认。P03 证明 reducer 的选择单调性与换上下文重置；E06 覆盖三站已知 host 的首页/播放页路由。授权抽屉生命周期、站点权限撤销竞态、同站多标签和原生播放器标识仍 U。

### M03 Netflix 轨道与宿主
files extension/src/content/{netflixAdapter,netflixDom,netflixNativeMenu,netflixTracks}.ts extension/src/page/{netflix-page-bridge,netflix-bridge-discovery}.ts

入口 `installNetflixPageBridge`、`installNetflixDiscoveryHooks`、`normalizeNetflixTracks`、`createNetflixAdapter`、`createNetflixDom`。前提有效的 Netflix watch context 与宿主播放器或字幕 API。谓词强制叙述/Off/图像轨剔除，同 track id 选择优先格式，旧宿主数据不替换当前清单，关闭面板后样式与监听复原。E06 覆盖单候选的四个排除标志。运行时 hook 次序、格式多路冲突、DRM、CDN 变化及真实键盘/遥控操作待判定。

### M04 YouTube 轨道、选择与读 cue
files extension/src/content/{youtubeAdapter,youtubeCues,youtubeNativeMenu,youtubeSelection,youtubeSubtitleToggle,youtubeTracks}.ts extension/src/page/{youtube-page-bridge,youtube-selection-bridge}.ts extension/src/background/youtube_bridge.ts

入口 `installYouTubePageBridge`、`installYouTubeCaptionSelection`、`createInstaller`、`normalizeYouTubeTrackList`、`selectionTrackKeyFor`、`normalizeYouTubeCueResponse`、`createYouTubeCueReader`。前提 watch id 与导航代际当前、YTC 主世界桥可用。谓词站内翻译轨只能从受支持目标语言派生，身份比较绑定 `tlang`，选择未知与 Off 分开，追加只更新匹配窗口，原生开关不误抢用户操作。E06 覆盖一条基础轨的派生与身份绑定。源码可见 128/256 轨道输入上界和 20,000 JSON3 事件门槛。JSON3 重叠/乱序、SPA 历史恢复、宿主实验组与异步选择公平性仍待判定。

### M05 Bilibili 轨道与几何
files extension/src/content/{bilibiliAdapter,bilibiliControls,bilibiliGeometry,bilibiliNativeSelection,bilibiliPageBridge,bilibiliPlayer,bilibiliTracks}.ts extension/src/page/bilibili-page-bridge.ts extension/src/background/bilibili_context.ts

入口 `createBilibiliAdapter`、`createBilibiliPageBridge`、`installBilibiliPageBridge`、`normalizePublicTrack`、`parseBilibiliCues`、`normalizeCuesForTrack`、`createBilibiliPlayer`。前提当前 BV/CID 可确认，人工正文为站点 JSON。人工归一化按起点稳定排序，保留边界、正文和同起点次序。E06 覆盖公开投影；B01 经真实 parser→归一化→store→overlay 核验原乱序输入与反序对照均显示 `now`，另有 36 个边界观测。WBI、登录限制、合集/分 P 与真实播放器事件仍 U。

### M06 字幕解析、加载与时序渲染
files extension/src/content/{subtitleParser,subtitleStore,subtitleLoading,subtitleTimelineIndex,playbackRendering,contentPlaybackLoop,nativeSubtitleVisibility,first_cue_wait}.ts extension/src/{aiTiming,subtitleSourcePolicy,systemClock}.ts

入口 `parseSubtitle`、`normalizeAsrCues`、`createSubtitleStore.load/clear`、`createSubtitleLoading.refresh/onReport`、`renderPlayback`、`firstCueAt`、`createFirstCueWait`、`resolveSubtitles`。加载冻结并登记副本，共享结束索引与活动窗；查询下界含浮点误差余量，实际 start/end 是最终判据。P01/E01/E08/E29/E36/E37/E38 覆盖快照、首匹配、窗口及整数语境裁剪；E36 无条件比较 10,935 个历史节点的线性 oracle。B05 原两个分数输入与七组冷/热边界均核验显示和注音；B06 保留分数译文注音门禁。未登记数组的首次边界、绕过归一化的乱序数组和真实播放事件仍有独立前提。

### M07 内容实例与生命周期
files extension/src/content/{content,extensionContext,extensionTransport,deferred,guidancePort,playbackView,playerPresentation,playerPrompts}.ts

入口 `startContent`、`createContextTransport`、`createGuardedRuntime`、`createPlaybackView`、`createPlaybackGuides`、`publicReadDiagnostic`。前提宿主运行时可中途失效，disposed 与媒体代际由内容实例持有。谓词失效后不产生新的宿主操作且卸载释放监听、timer 与端口；提示按实际播放与许可更新；对外只投影受支持的读取诊断。U，已定位生命周期与投影入口，尚无浏览器卸载后资源统计或进程回收后活性结论。

### M08 DOM、交互与字幕布局
files extension/src/content/{clipboard,contentContextMenu,fullscreenMount,overlay,overlayEdit,overlayFocus,overlayLayout,overlayLines,overlayTemplate,playerAppearanceEdit,playerSettingsButton,secondarySubtitleColumn,settingsDrawer,subtitleContextMenu,subtitleHoverEdit}.ts extension/src/{appearanceEdit,settingsDrawerMotion,subtitleGeometry,subtitlePosition}.ts

入口 `createSubtitleOverlay`、`layoutSubtitleBoxes`、`createPlayerAppearanceEdit`、`buildSecondaryColumnModel`、`createSettingsDrawer`、`createContentContextMenu`、`copyTextToClipboard`、`stepRovingIndex`。前提播放器矩形正值且宿主能挂载 shadow DOM/全屏相应子树。谓词逻辑行与视觉角色一致，换位跟随等待标记，出界时有限位，复用或撤下保留焦点所有权，原生菜单失败走快捷菜单。U，源码约束与组件入口已定位；DPR、键盘与实际浏览器焦点/剪贴板、RTL 和极小高度实测待判定。

## Worker、缓存与外部协议

### M09 Worker 路由与隐私
files extension/src/background/{message_router,service_worker,types,appearance_service,guidance_service,background_settings,storage_schema}.ts extension/src/{onboardingPolicy,runtimeTypes}.ts

入口 `installBackground`、`createMessageRouter`、`migrateStorage`、`createAppearanceService`、`createGuidanceService`。前提 WebExtension sender 为平台提供，存储回调报告 lastError。谓词路由按发送者/隐私窗口分派，既有版本只在迁移完成后推进，onboarding 状态由后台串行判定。P05 证明单次迁移的版本发布顺序。浏览器间隐身配置、多个并发初始化写与 worker 中断/重启恢复仍 U。

### M10 凭据与提供方边界
files extension/src/background/{provider_headers_transport,provider_mutations,provider_service}.ts extension/src/{providerHeaders,providerPresets,providerProtocol,settingsDefaults,settingsTypes}.ts

入口 `createContentSettings`、`providerSnapshot`、`normalizeProviderHeaders`、`buildProviderHeaders`、`createProviderMutations.handle`、`createProviderService`。前提凭据和自定义头存储在各 Provider 对象，普通字段值符合设置合同。谓词公开 content 投影不读取/输出 `providers`；服务写入走授权入口；上游请求快照与 URL、DNR、发送配置绑定。P06/E04 仅证公开投影与顶层服务字段隔离。真实浏览器的权限撤销、跨源重定向、DNR 生命周期、账号切换及日志端到端均 U，未执行攻击复现。

### M11 翻译调度与跨线程消息
files extension/src/content/{playbackTranslation,translationBlockMessages,translation_dispatch_capacity,translation_prefetch_scheduler,translation_render_model}.ts extension/src/background/{translation_block_messages,translation_block_executor}.ts extension/src/{translationBlockContract,translationBlockLimits}.ts

入口 `createTranslationPrefetchScheduler`、`createTranslationDispatchCapacity`、`createBlockMessagePort`、`runBlockPort`、`reduceBlockState`。前提每块 ID 唯一，四元 fence、当前 context、紧凑的安全整数索引，容量队列回调纯且不重入。谓词接受集合单调且为预期 ID 子集，missing 是原顺序补集；容量不超过上限且 release 幂等；终态结算必须归还槽位并失效旧计划。P02/E02、P07/E03 分别覆盖 reducer 与容量；watchdog/liveness、seek 导致的端到端所有权、每秒时限及重试/断连组合仍 U。`block.activity` 在 reducer 内状态恒等，调用方 `receive` 另验 fence；终态吸收依赖 scheduler 移除 owner。

### M12 Provider 帧、响应与行合同
files extension/src/background/{provider_protocol_adapter,provider_sse,translation_line_contract,translation_response_normalizer}.ts extension/src/ingestLimits.ts

入口 `SseDecoder.push/finish`、`readStreamEvents`、`buildProviderRequestBody`、`normalizeResponseText`、`IncrementalLineParser`、`LineAccumulator`、`oversizeBodyText`。P08/E05 覆盖合法 UTF-8 分帧；畸形后缀仅保留首个坏行之前的完整帧，activity 按帧位置递交。B03 原 FF 后缀的两种分块均先交付 delta，再 `decode_failed`，每个单分割点、多字节/注释/换行/EOF 均有独立判据；真实 executor 与 local cache 均保留 `bonjour`。P09 覆盖单次接受。语义质量、所有畸形协议和未知输入全域仍 U。

### M13 缓存、事务与注音
files extension/src/background/{background_db,translation_cache_commit,translation_cache_service,translation_cache_store,japanese_annotation_contract,japanese_annotation_dispatch,japanese_annotation_service,japanese_candidates}.ts extension/src/translationCacheKey.ts extension/src/content/japaneseAnnotationScheduler.ts

入口 `translationSourceTimelineKey`、`completeTranslationIdentity`、`commitCue`、`clear`、`readCues` 与注音 service/scheduler。同库 META 冲突事务按创建次序串行，clear 成功完成后才删除 session Map。P10/E31 核验成功清空与旧提交次序；B04 在 local/session × 全局/本片/异片的 META 写注入 abort，检查两片正文/世代保留及成功清空对照。P11/S01 覆盖 SHA 前编码。session commit 自身的 abort、无锁读全历史、真实浏览器调度、淘汰及注音生命周期仍 U。

### M14 后台诊断与用量
files extension/src/background/{daily_usage_store,diagnostics_query,diagnostics_service,diagnostics_store,failure_trace,translation_block_record}.ts extension/src/diagnosticsTypes.ts

入口 `DiagnosticIndex`、`createDiagnosticsService`、`createTranslationBlockRecord`、`boundBlockRecord`、`recordDispatch`、`recordUsage`、`queryDailyUsage`。前提记录可 JSON 序列化，记录终态使用相同 handle，导出选择 shareable 或 raw 明确。谓词 pending 完成不新增同批记录，游标校对 generation/version，共享导出敏感字段受限，用量按本地日与提供方聚合，正文有字节上限。P12 覆盖 plain JSON 记录的总字节上限；导出所有字段的机密性证明、失败诊断与配额事务及跨午夜时序 U。

## 扩展 UI 与数据迁移

### M15 设置导入导出与存储
files extension/src/settingsTransfer.ts ui/src/actions/apply.ts ui/src/composables/useSettingsStore.ts ui/src/lib/{runtime,storage,pageState}.ts ui/src/settings/groups/SettingsTransferCard.vue

入口 `parseAndValidateSettingsImport`、`exportNonSecretSettings`、`prepareImportedSettingsUpdate`、`confirmImport`、`createSettingsStore.importSettings`、`commitSettingsImport`、`createProviderMutations`。导入与服务操作共用后台队列，服务选择和普通字段一次 set，提交时过滤本机不存在的服务。P06/E04 覆盖投影和拒绝；P15/B02 核验原两键文件的首写 lastError 确实命中，持久全量/store 不变、真实卡片错误及重试保留，成功对照一次写两键；独立服务选择失败也回滚。真实 storage 外部事件、reload 交错及宿主中断仍 U。

### M16 欢迎页与弹窗
files ui/src/onboarding/** ui/src/popup/**

入口 `onboarding/App.vue`、`completion.ts`、`deadline.ts`、`environment.ts`、`exit.ts`、`popup/App.vue`、`popup/model.ts`。前提用浏览器 UI 语言初始化，权限请求必须在用户手势内发起。谓词被拒绝权限保持未授予状态，完成设置持久后才标为已完成，popup 状态来自当前站点而非陈旧页。U，定时回落、原生权限 UI、Safari 与 Firefox 授权行为待判定。

### M17 播放菜单与跨 UI 合同
files ui/src/player-menu/** ui/src/contracts/**

入口 `createPlayerQuickMenu`、`Panel.vue`、`SubtitleContextMenu.vue`、`Prompts.vue`、`fit.ts`、`projection.ts`、`contextMenuModel.ts`、`model.ts`。前提宿主发稳定轨道键、给出实际边界，active/inputMode 由调用方同步。谓词选项只发显式 session 动作，提示 pending 和焦点复位对单一动作结算，菜单盒子投影进入可用区域。U，DOM 测量反馈、嵌入 iframe 视觉、跨浏览器键盘/滚动实测待判定。

### M18 通用组件及样式
files ui/src/components/soft/** ui/src/styles/**

入口各 Vue 控件的 `modelValue`/`update:modelValue`、`BlDialog`/`BlConfirmDialog` focus 与 cancel、`stepper.ts`、`loadSoftFonts`、`BlThemeRoot`。前提合法 props、主题 token 可用、Reka primitive 生命周期正常。谓词禁用控件不发更新，确认动作释放 busy，stepper 步进受界限，字体及主题维持同一文档上下文。U，浏览器键盘/无障碍树、样式层叠、缩放、对比度和高对比模式未实测。

### M19 设置外壳、字幕、AI 与外观
files ui/src/settings/{App.vue,GroupHeader.vue,SettingsGuide.vue,context.ts,drawerAppearance.ts,firstSubtitle.ts,groups.ts,settingsBridge.ts,settings-shell.css,shell.ts} ui/src/settings/ai/** ui/src/settings/appearance/** ui/src/settings/groups/{AboutGroup,AiGroup,AppearanceGroup,DataGroup,SubtitlesGroup}.vue ui/src/settings/groups/{dataView,subtitlePreview}.ts ui/src/settings/about/**

入口 `initialGroup`、`createDrawerAppearanceBridge`、`deriveFirstSubtitleStatus`、`AppearanceStage.vue`、`parseNumericInput`、`lineStyle`、各 group 与 `updateCheck.ts`。前提独立页/抽屉识别正确，内容页授权成功，样式范围来自共享合同。谓词本片动作和全局设置分开，修改的位置/样式按角色稳定，抽屉握手绑定打开上下文，异常更新回报与 locale 一致。U，权限变化与抽屉重连、实际视觉布局、第三方更新 API 待判定。

### M20 服务与模型发现 UI
files ui/src/settings/services/**

入口 `ServiceSettings.vue`、`ServiceForm.vue`、`ServiceDialog.vue`、`useModelDiscovery.run/reset`、`normalizeProviderEndpoint`、`requestEndpointPermission`。前提发现请求可独立迟到，endpoint 与 apiKind 将由后台再次验明。谓词过期探测不改最新结果，新增/草稿和已有提供方数据隔离，授权结果约束派发。P13 证明正常返回分支的代际隔离；原生权限手势、授权后 URL 变化与多窗口设置写仍 U。

### M21 缓存 UI、诊断与下载
files ui/src/settings/cache/** ui/src/settings/usage/** ui/src/settings/FailureLog.vue

入口 `runCacheAction`、`useCacheStats`、`applyQueryOutcome`、`applySummaryOutcome`、`resolveCurrentPlayback`、`useDiagnostics`、`useDailyUsage`、`exportAll.ts`、`DiagnosticDetail.vue`、`TranslationLiveModal.vue`。前提查询响应携带同版本游标，导出响应的筛选/模式与请求一致。谓词分页禁止跨代拼接，轻量更新不插入未读范围，切换播放目标时拒绝旧响应，下载结果区分 handed-off/Safari 与浏览器回落。P14 覆盖下一页版本 guard；多标签、宿主落盘、真实进度与中止路径仍 U。

### M22 翻译文案、静态包内资源
files extension/src/{englishFallback,i18n,playbackStatusCopy}.ts extension/locales/** extension/icons/** extension/src/settings/third-party-notices.html ui/src/assets/**

入口 `createTranslator`、`resolveNativeCopyLocale`、`playbackStatusCopy.ts` 与 `publicAssets`。前提语言包可读取或英/中文案随内容脚本可用。谓词文案 key、参数命名和平台资源路径一致；字体通知与实际字体文件对应。U，源码映射已登记；通知完整度、非英语字体整型、包归档和默认 locale 尚待验证。

## 构建、平台和验证来源

### M23 浏览器包与 CI
files wxt.config.ts package.json package-lock.json tsconfig.json vue.d.ts vitest.config.ts ui/{tsconfig,tsconfig.app,tsconfig.test}.json .github/workflows/** scripts/{assert-release-version.sh,build-metadata.mjs,check-architecture.mjs,check-csp.mjs,check-locales.mjs,check-preview.mjs,check.mjs,generate-locales.mjs,notice-html.mjs,package-chrome.mjs,package-firefox.mjs,release-notes.mjs,versioning.mjs}

入口 `defineConfig`、`archiveExtensionOutput`、`packageFirefoxExtension`、`auditDistribution`、`checkArchitecture`、`assertChangelogVersion`、CI release/workflows。前提用各浏览器目标构建且产物目录可列举。谓词包版本与 release 版本相同，permissions/WAR 依目标浏览器分支，归档不会包含开发预览，许可证与字体匹配。E07 覆盖时区与 epoch 等价的构建时间、输出文件命名和 release heading。实际可安装产物、签名、安装后权限和 CI 密钥状态仍待判定。

### M24 Safari 原生交接与签名
files scripts/{audit-safari-app.mjs,create-safari-project.sh,install-app.sh,package-dmg.sh,safari-app-icon.swift,safari-registration.mjs,safari-registration.sh,sign-app.sh,xcode-env.sh} scripts/safari-native/**

入口 `SafariWebExtensionHandler.beginRequest`、`DiagnosticsSaveContract`、`AppDelegate`、`auditSafariApp`、`assertInstalledPluginPaths`、签名/DMG/安装脚本。前提宿主与扩展 app group 匹配，传输完整，签名与 macOS 工具可用。谓词 `.partial` 不交付给保存面板，文件名/大小被验证，宿主只读取当前已完成交接，注册路径匹配安装位置。U，源代码可见命名和版本合同，实际原生消息、授权、文件同步与签名产物待判定。

### M25 字典数据与模型基准
files extension/src/background/japanese_lexicon/** scripts/{build-japanese-candidates.mjs,model-benchmark.mjs}

入口字典 `manifest.json`、328 个 gzip 分片、字典构建脚本、`runBenchmark`、基准翻译/注音校验。前提字典版本、编码和分片规范一致；模型基准可能走真实网络。谓词分片可按字典键确定读取，基准回包按生产协议判定。U，文件盘点和生成入口已定位；逐分片解压/哈希、词义质量、真实模型的延迟/费用未判定。

### M26 预览与浏览器 fixture
files dev/ui-preview/**

入口 `vite.config.ts`、各页面 `*-main.ts` / HTML、`installPreviewChromeShim`、`createDrawerMotionController`、`createLiveFixture`、`checks/playwright.config.ts`、`netflixRenderingFixture.ts`、`redesign/` 与组件。前提 fixture 能提供 Chromium/Firefox/WebKit 的受控 DOM 和设置。谓词预览与产品构建隔离，测试输入有固定可重放状态，模拟设置与诊断只影响当前预览。U，未运行 Playwright 或构建预览；不能从 fixture 推及生产宿主行为。

### M27 用例、现有测试、说明与仓库配置
files cases/** docs/** .github/{ISSUE_TEMPLATE/**,PULL_REQUEST_TEMPLATE.md,dependabot.yml} .editorconfig .gitignore AGENTS.md BETA.md CHANGELOG.md CODE_OF_CONDUCT.md CONTRIBUTING.md LICENSE PRODUCT.md README.md README_cn.md SECURITY.md

入口现有 runtime/组件/preview 测试及 helper、`cases/` 响应 fixture、`docs/distribution.md` 与线上验收说明等。前提这些 tracked 对象是复核来源，fixture 代表单一指定输入。谓词每个 tracked 路径归属唯一组，测试和文字计入总体分母但不能扩张其所引用的运行结论。台账分母由脚本验证。现有测试是否足以捕获所有组内性质、文档与最新产物是否一致仍 U。
