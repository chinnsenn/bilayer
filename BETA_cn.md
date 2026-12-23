# Bilayer 0.4.0 beta —— 状态与已知限制

[English](BETA.md) · 简体中文

## 这份 beta 是什么

Bilayer 在 Netflix、YouTube 桌面版 `/watch` 与普通 Bilibili 视频上绘制第二字幕行，可选 AI 翻译与日语注音。本文描述 0.4.0 代码树（`package.json:3`），对应 `CHANGELOG.md:5` 的 `0.4.0 (2026-12-22)` 发布记录。这是 0.x beta 而非稳定版，已知限制如下。

下文每条陈述要么能回到本仓库的文件或代码行，要么经过真实会话确认，要么明确标为未验证或未实测；除此之外不作断言。

## 已修复且用户实机确认

- **BIL-001 — Netflix 会话恢复后，第二字幕行没有回来。**
  已在 Netflix 轨道报告路径修复：只有原生选轨可读时才清除轨道查询（`extension/src/content/subtitleLoading.ts:269-270`），并在为当前上下文注入页面桥之后重新请求轨道（`extension/src/content/playbackCoordinator.ts:119-124`）。变更记录见 `CHANGELOG.md:67`。报告者在真实会话上确认了修复（见维护者内部问题跟踪中的 BIL-001 行；该记录未随仓库公开）。这是本文唯一有实机确认的条目。

## 已实现但尚未在实站验证

下面七项都已在代码树中落地，但**没有任何实站证据**：对应证据在维护者内部的开源准备评审矩阵里仍是“本轮未运行”（该记录未随仓库公开）。

- **BIL-002 — 等待共享容量期间，注音请求 nonce 可能过期。**
  取得租约后调度器先检查期限，过期且尚未续期时重新 prepare，而不是派发已过期的 nonce
  （`extension/src/content/japaneseAnnotationScheduler.ts:358-372`）。变更记录：`CHANGELOG.md:62`。
- **BIL-003 — 失败与模型正常弃答没有分开，瞬态失败从不重试。**
  契约现在逐 item 判定，并把被拒条目连同稳定 reason 随成功回包返回
  （`extension/src/background/japanese_annotation_contract.ts:95-113`）；调度器区分瞬态与永久失败，
  瞬态失败冷却 30 秒后重试一次（`extension/src/content/japaneseAnnotationScheduler.ts:61-82`）。
  变更记录：`CHANGELOG.md:91-92`。
- **BIL-004 — 更换服务设置或清字幕缓存后，旧注音仍在原位。**
  服务变化现在会清掉调度器与注音会话（`extension/src/content/content.ts:636-643`、
  `extension/src/content/playbackTranslation.ts:383-386`）；清缓存经 `cacheAction` 做同样的事
  （`extension/src/content/playbackMessages.ts:190-217`、`extension/src/content/playbackTranslation.ts:417-422`）。
  变更记录：`CHANGELOG.md:62`。
- **BIL-005 — “当前会话”此前没有约束逐 cue 译文的留存，也不会在会话结束时清除。**
  落地后的真实语义：
  - `session` 模式（默认，`extension/src/settingsDefaults.ts:21`）的逐 cue 正文只存于当前 background
    实例的内存，不写 `cues` 表，实例结束即消失
    （`extension/src/background/translation_cache_store.ts:177-186,570-591`）。代价是 MV3 worker 回收或
    Firefox event page 重启后，该片已有的逐 cue 译文会被重新翻译。
  - `local` 模式按最近使用时间执行保留期（`translation_cache_store.ts:316-340,624-649`），写入后按容量
    上限收口（`translation_cache_store.ts:341-378,594-617`）。设置页写明的“0 = 不限”保留
    （`ui/src/settings/cache/CacheSettings.vue:37`）；缺失或非法值回落到 `settingsDefaults` 的默认
    （`extension/src/background/translation_cache_commit.ts:61-74`），不再等于永不淘汰。
  - 读路径与写路径共用同一处政策解析（`translation_cache_commit.ts:52-101`；组合入口
    `extension/src/background/service_worker.ts:36-38`；读取入口
    `extension/src/background/translation_cache_service.ts:37,44,83`）。
  - clear 的世代 fence 未被削弱：迟到提交不能复活
    （`extension/src/background/translation_cache_store.ts:500,570-591,594-617`）。
  - **未实机验证**：三端真实的 IndexedDB 事务调度与 worker 回收只在 Node 替身上验过，矩阵里仍是
    “未运行 / 原生 IDB 未验”（内部评审矩阵，未随仓库公开）。仓库内回归见
    `tests/runtime/translation-cache-commit.test.mjs` 与 `tests/runtime/translation-worker-cache.test.mjs`。变更记录：`CHANGELOG.md:93`。
- **BIL-006 — 缓存译文没有绑定来源字幕版本。**
  逐 cue 缓存身份现在绑定有序来源时间线的 SHA-256 摘要：根层单源提供 64 位小写 hex 的
  `SOURCE_VERSION_PATTERN` / `isTranslationSourceVersion` 与 `translationSourceTimelineKey` /
  `translationSourceVersion`（`extension/src/translationCacheKey.ts:49-62`）；content 对当前来源轨道计算唯一
  版本，版本落地后才 hydrate 与开块（`extension/src/content/playbackTranslation.ts:305-334`；
  `block.open` 必填 sourceVersion，`extension/src/translationBlockContract.ts:46`）；后台身份与信任边界
  fail-closed 校验（`extension/src/background/translation_cache_commit.ts:27-39`、
  `translation_cache_service.ts:66-70`、`translation_block_executor.ts:78,361,508`、
  `translation_cache_store.ts:597`）。改字、插行或重新分组即换版本，不再复用旧译文；恢复原时间线仍命中
  缓存。**未实站验证**：真实平台字幕修订样本未取得；仓库内回归见
  `tests/runtime/translation-cache-commit.test.mjs`、`tests/runtime/content-translation.test.mjs` 与
  `tests/runtime/translation-worker-cache.test.mjs`。变更记录：`CHANGELOG.md:96`。
- **BIL-007 — 排队中的请求仍可能带着旧凭证或旧请求头发出。**
  执行器现在每次物理派发前都重读设置并复核完整私有快照：服务、模型、参数、端点、协议与风格指南
  （`extension/src/background/translation_block_executor.ts:389-397`），以及凭证值与自定义头名/值
  （`:398-403`）；快照在块开始时冻结（`:373`），末次复核在传输队列之后、真正派发之前调用
  （`:573`）。排队或修复等待期间轮换密钥、修改请求头会按 `context_changed` 瞬态收口，零旧快照
  请求，不再产生新的缓存提交；设置读取仍只重新证明配置与主机权限
  （`extension/src/background/translation_block_messages.ts:86-93`）。**未实站验证**。仓库内回归见
  `tests/runtime/translation-cross-tab.test.mjs` 的“rotating the credential while queued dispatches no
  old-snapshot request”“changing a custom header while queued dispatches no old-snapshot request”，
  以及 `tests/runtime/translation-block-executor.test.mjs` 的“changing a custom header while the first
  request is queued dispatches no old-snapshot request”“rotating the credential before a queued repair
  request sends no old-snapshot HTTP”；未变化路径仍由同文件的“a malformed first response triggers one
  repair request that only asks for missing ids”覆盖。变更记录：`CHANGELOG.md:94`。
- **BIL-008 — 诊断导出默认含原始凭证与观看内容。**
  `BILAYER_EXPORT_RAW_DIAGNOSTICS` 现支持 `mode?: "shareable" | "raw"`，缺省 shareable：后台白名单投影
  （`extension/src/background/diagnostics_service.ts:76-135,211-231`）只保留阶段、白名单 reason、token 化
  模型与端点 origin、匿名 batch-N 同批关联等字段，零透传凭证、自定义头、请求/响应正文、完整 URL、mediaId
  与搜索词；类型合同见 `extension/src/diagnosticsTypes.ts:133-204`。设置页默认导出 shareable，文件名
  `bilayer-diagnostics-shareable-*.json`；原始导出移至次要文字按钮并经 `BlConfirmDialog` 二次确认，文件名
  `bilayer-diagnostics-raw-*.json`（`ui/src/settings/usage/exportAll.ts:46-47,81-83`、
  `useDiagnostics.ts:283-294`、`DiagnosticsPanel.vue:154-161,264,322,332-341`）。采集本体仍按原样保留凭证与
  正文，本机查看与显式 raw 导出语义不变。**未实站验证**：仓库内回归见
  `tests/runtime/diagnostics-export-redaction.test.mjs` 与 `ui/src/settings/usage/DiagnosticsPanel.test.ts:128-170`。
  变更记录：`CHANGELOG.md:45`。

## 已知行为：信任之前需要知道

- **BIL-015 — 隐身 / 隐私窗口不受支持。** 扩展在隐身窗口运行时，后台在分派前统一应答
  `{ ok: false, errorCode: "private_window" }`，不再读取存储、派发上游、写缓存或诊断；播放器只显示一次
  不可用提示，不提供重试。判定来自 `runtime.extension.inIncognitoContext`，不依赖隐身窗口那套分离的
  `storage.local` 快照。变更记录：`CHANGELOG.md:95`。仓库内回归见 `tests/runtime/message-router.test.mjs`
  与 `tests/runtime/content-private-window.test.mjs`。

## 可访问性状态

Bilayer **未通过 WCAG 2.2 AA 认证**。以下键盘路径已实现并有单测覆盖，但“已实现”不等于实机读屏验收；未验证清单见本节末尾。

**播放器菜单。** 键盘打开时焦点进入首个可聚焦项，再次打开优先恢复上次项
（`ui/src/player-menu/controller.ts:170-174`）；是否把焦点送进菜单由最近一次真实输入决定，指针 /
程序化打开不抢焦点（`controller.ts:441-457`，焦点意图只在布局完成后消费 `:398-405`）。菜单内
Tab 首尾循环（`:195-205`）；按钮类项用上下方向键与 Home / End 移动（`:206-222`），
`select` / `input` / `textarea` 保留自身键语义（`:209-211`）。Esc 关闭（`:263-268`）并把焦点还给
触发按钮（`:224-256`，归还点 `:255`）。面板外壳为 `role="dialog"` + `aria-modal="true"`
（`ui/src/player-menu/Panel.vue:84-87`）。

**字幕行。** 覆盖层是单一 Tab 停靠点：任何时刻最多一条字幕行 `tabindex="0"`，其余行 `-1`
（`extension/src/content/overlay.ts:842-854`）；焦点行带 `role="button"`、`aria-haspopup="menu"`
与注入式短名（如“第一字幕行操作”，不含字幕正文），非焦点行清掉这三项（`overlay.ts:819-839`）。
短名由 content 按界面语言注入，英文包先兜底
（`extension/src/content/content.ts:118-121,351-356,573`）。上下方向键在可见行之间移动
（`overlay.ts:984-994`）；Enter / Space / Shift+F10 / ContextMenu / Apps 打开该行菜单并与指针共用同一
打开路径（`overlay.ts:996-1001`），菜单关闭后焦点回到原行（`overlay.ts:1438-1443`）。最后一条 cue
消失时焦点落到 `tabindex="-1"` 的 host（`overlay.ts:244,796-801,852-853`），行重新出现后回到
首行（`overlay.ts:1363,1372`）。

**画面内调整把手。** 四个把手是 `role="slider"`，分别带“字号”/“最大宽度”可访问名与
`aria-valuemin` / `aria-valuemax` / `aria-valuenow` / `aria-valuetext`（`overlay.ts:888-913`）；
方向键按范围步长微调，Shift 复用既有 5 的粗粒度，读数带与指针拖动同值同单位
（`overlay.ts:950-964`）。视觉盒 22×22 经 `::before` 补到 24×24 命中区，宽度把手 12×34 视觉盒补到
24×30（`overlay.ts:460-488`，定位 `:1049-1052`）。

未验证：真实读屏（NVDA / VoiceOver）的播报顺序；200% 缩放；窄播放器；三端 closed ShadowRoot 的
焦点时序与程序化 `focus-visible` 启发式。另外，两行正文只通过画面内的物理字幕呈现，读屏用户实际
读到的是站点自带字幕，Bilayer 不额外播报译文。

## 支持矩阵

| 目标 | 声明的最低版本 | 实际测过的范围 |
| --- | --- | --- |
| Chrome | 111+（`README.md:97`） | 111 本身没有跑过（内部评审矩阵，未随仓库公开） |
| Firefox | 140+（`README.md:97`） | 157 上验证过 event page 空闲卸载、唤醒与存储状态恢复（`SECURITY.md:15`）；140 本身未测 |
| Safari | 18+，macOS 13 Ventura 或更高（原生部署目标 13.3）（`README.md:97`） | Safari 18 / Ventura 列为未验证（`docs/development_cn.md` / `docs/development.md:43`） |

这些是声明的最低版本，不是实测下限。

## 如何报告

安全问题走 GitHub 的私密漏洞报告（**Security → Report a vulnerability**），按 `SECURITY.md:3-7` 的说明提交，不要开公开 issue。普通缺陷请附浏览器与版本，以及能复现的最小步骤。诊断导出默认即为可安全分享的白名单摘要（不含密钥、请求头与字幕正文），可直接附上报告；需二次确认的原始诊断导出仍含凭证与观看内容，切勿粘贴到公开 issue。
