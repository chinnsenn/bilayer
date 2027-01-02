# extension/src/

L2 · [父级](../AGENTS.md)

- `aiTiming.ts`　首句等待与响应时间分级。
- `appearanceEdit.ts`　字幕外观编辑状态。
- `background/`　服务、缓存、权限和消息分派。
- `content/`　播放会话与字幕渲染。
- `contentEnglishFallback.ts`　播放页英文兜底。
- `diagnosticsTypes.ts`　诊断事件与查询合同。
- `englishFallback.ts`　扩展页英文兜底。
- `episodePlotContext.ts`　分集剧情简介合同。
- `glossary.ts`　作品术语与语言对合同。
- `i18n.ts`　离线翻译实例与语言选择。
- `ingestLimits.ts`　导入数据的尺寸限制。
- `localeRegistry.ts`　语言标识与资源索引。
- `onboardingPolicy.ts`　首次使用引导策略。
- `page/`　站点主世界脚本。
- `playbackStatusCopy.ts`　播放状态到文案键的映射。
- `providerHeaders.ts`　服务请求头规范化。
- `providerHealth.ts`　AI 服务健康态合同、脱敏配置指纹与类型守卫。
- `providerIdentity.ts`　AI 服务语义身份与 `serviceKey` 纯函数。
- `providerPresets.ts`　内置服务与地址预设。
- `providerProtocol.ts`　接口协议与端点匹配。
- `runtimeTypes.ts`　跨进程运行时类型。
- `selectionTypes.ts`　原生选轨快照与事件合同。
- `settings/`　设置模型与规范化逻辑。
- `settingsDefaults.ts`　持久设置默认值与逐站补缺。
- `settingsDrawerMotion.ts`　抽屉过渡参数。
- `settingsTransfer.ts`　设置导出白名单与逐站导入合并。
- `settingsTypes.ts`　服务、字幕及会话配置类型。
- `siteManifest.json`　内置站点、嵌入域与可选权限。
- `siteRegistry.ts`　解析站点地址、路由和媒体身份。
- `subtitleGeometry.ts`　字幕几何计算。
- `subtitlePosition.ts`　字幕位置与边界。
- `subtitleSourcePolicy.ts`　字幕来源优先级与站点译轨配对。
- `systemClock.ts`　可替换的系统时钟。
- `translationBlockContract.ts`　字幕块消息和状态合同。
- `translationBlockLimits.ts`　翻译块大小与请求限制。
- `translationCacheKey.ts`　翻译缓存身份计算。
- `urlSafety.ts`　URL 内嵌凭证与标准 HTTPS 安全校验。
- `youtubeCaptionIdentity.ts`　比对选轨和正文回包的字幕身份。

[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
