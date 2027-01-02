// [INPUT]: 浏览器扩展 API、站点路由与后台服务。
// [OUTPUT]: 安装后台消息监听器，绑定字幕正文授权、传输与作品术语表。
// [POS]: 后台组合入口，向设置导航注入站点授权，向消息路由与翻译块注入各业务服务。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import * as siteRegistry from "../siteRegistry";
import * as japaneseAnnotationContract from "./japanese_annotation_contract";
import * as translationCacheStore from "./translation_cache_store";
import * as dailyUsage from "./daily_usage_store";
import * as bilibiliContext from "./bilibili_context";
import { create as createJapaneseCandidates } from "./japanese_candidates";
import { create as createJapaneseAnnotationService } from "./japanese_annotation_service";
import { createInstaller as createYouTubeBridgeInstaller } from "./youtube_bridge";
import { createSenderContext, type Sender } from "./sender_context";
import { createSettingsNavigation } from "./settings_navigation";
import { createMessageRouter } from "./message_router";
import { createBackgroundSettings } from "./background_settings";
import { createTmdbCredentialHandler } from "./tmdb_credential_settings";
import { createDiagnosticsService } from "./diagnostics_service";
import { createTranslationCacheService } from "./translation_cache_service";
import { createProviderService, fetchSubtitle } from "./provider_service";
import { createProviderHealthStore } from "./provider_health_store";
import { PROVIDER_HEALTH_CHANGED, type ProviderHealthSnapshot } from "../providerHealth";
import { CACHE_POLICY_DEFAULTS, createCachePolicy, createTranslationCacheCommit } from "./translation_cache_commit";
import { createJapaneseAnnotationDispatch } from "./japanese_annotation_dispatch";
import { createTranslationBlockMessages } from "./translation_block_messages";
import { createSiteAccess } from "./site_access";
import { createGuidanceService } from "./guidance_service";
import { createProviderMutations } from "./provider_mutations";
import { createAppearanceService } from "./appearance_service";
import { createGlossaryService } from "./glossary_service";
import { createGlossaryMessages } from "./glossary_messages";
import { createGlossaryTransport } from "./glossary_transport";
import { work as readGlossaryWork } from "./glossary_store";
import { createTranslationPlotContext } from "./translation_plot_context";
import { isRegisteredLocale, type Locale } from "../localeRegistry";
import { normalizeSitePreferences } from "../settingsDefaults";
export function installBackground() {
  const scope = globalThis as { browser?: typeof chrome; chrome?: typeof chrome };
  const runtime = (scope.browser ?? scope.chrome) as typeof chrome;
  // 隐身/隐私窗口由扩展自身上下文判定；storage 不可作为探测依据（隐身窗口有独立的 storage.local）。
  const privateWindow = runtime.extension?.inIncognitoContext === true;
  const japaneseCandidateService = createJapaneseCandidates({ runtime });
  const bilibiliService = bilibiliContext.createService();
  const senderContext = createSenderContext({ runtime, bilibiliService });
  const settings = createBackgroundSettings({ runtime });
  const glossaryTransport = createGlossaryTransport({ runtime, settings });
  const glossary = createGlossaryService({ runtime, settings, transport: glossaryTransport });
  const plot = createTranslationPlotContext({ runtime, settings, transport: glossaryTransport, readWork: readGlossaryWork });
  const glossaryMessages = createGlossaryMessages({ runtime, service: glossary,
    isOwnUiSender: senderContext.isOwnUiSender, isContentSender: senderContext.isPotentialContentSender,
    verifyPlaybackMediaId: senderContext.verifiedPlaybackMediaId });
  const diagnostics = createDiagnosticsService({ runtime });
  const cachePolicy = createCachePolicy({ read: () => settings.read(CACHE_POLICY_DEFAULTS) });
  const cues = createTranslationCacheCommit({ policy: cachePolicy });
  const cache = createTranslationCacheService({ runtime, context: senderContext, cues, policy: cachePolicy, usage: dailyUsage });
  runtime.storage?.onChanged?.addListener?.((changes, areaName) => {
    if (areaName !== "local" || !changes?.aiCacheMode) return;
    if (changes.aiCacheMode.newValue === "local" && changes.aiCacheMode.oldValue !== "local") {
      void cachePolicy.read()
        .then((resolved) => translationCacheStore.flushSessionToLocal({ ...resolved, mode: "local" }))
        .catch(() => { /* 刷盘失败不影响设置写入。 */ });
    }
  });
  const providerHealth = createProviderHealthStore();
  const provider = createProviderService({ runtime, settings, context: senderContext, health: providerHealth });
  const providerMutations = createProviderMutations({
    runtime,
    isAllowedSender: senderContext.isAllowedTestSender,
    onMutated: (event) => {
      if (event.kind === "remove" && event.providers) {
        providerHealth.prune(new Set(event.providers.map((item) => item.id)));
      } else if (event.kind === "importSettings") {
        void settings.read({ providers: [] }).then((stored) => {
          const validIds = Array.isArray(stored.providers)
            ? new Set(stored.providers.map((item) => (item && typeof item === "object" && "id" in item && typeof item.id === "string") ? item.id : "").filter(Boolean))
            : new Set<string>();
          providerHealth.prune(validIds);
        }).catch(() => { /* 忽略清理读取失败。 */ });
      } else if ((event.kind === "patch" || event.kind === "add") && event.id) {
        providerHealth.reset(event.id);
      }
    },
  });
  function broadcastProviderHealth(snapshot: ProviderHealthSnapshot): void {
    const message = { type: PROVIDER_HEALTH_CHANGED, snapshot };
    try {
      runtime.runtime.sendMessage(message, () => { void runtime.runtime.lastError; });
    } catch { /* 无扩展 UI 页面打开时可忽略。 */ }
    if (typeof runtime.tabs?.query !== "function" || typeof runtime.tabs?.sendMessage !== "function") return;
    try {
      const queried = runtime.tabs.query({});
      void Promise.resolve(queried).then((tabs) => {
        if (!Array.isArray(tabs)) return;
        for (const tab of tabs) {
          if (typeof tab.id !== "number") continue;
          try {
            const sent = runtime.tabs.sendMessage(tab.id, message, { frameId: 0 });
            void Promise.resolve(sent).catch(() => undefined);
          } catch { /* 单标签页未挂载内容脚本时忽略。 */ }
        }
      }).catch(() => undefined);
    } catch { /* 测试桩或受限上下文不支持 tabs.query 时忽略。 */ }
  }
  providerHealth.onChange(broadcastProviderHealth);
  const appearance = createAppearanceService({ runtime });
  const annotation = createJapaneseAnnotationDispatch({
    runtime, settings, context: senderContext, provider, diagnostics,
  });
  const { verifyJapaneseAnnotationContext, getBilibiliContext, fetchBilibiliSubtitle,
    isPotentialContentSender, isSettingsSender, isReadinessSender, subtitleAccess,
    isOwnUiSender, verifiedPlaybackMediaId } = senderContext;
  const guidance = createGuidanceService({ runtime });
  const youtubeBridgeInstaller = createYouTubeBridgeInstaller({ runtime });
  const japaneseAnnotationService = createJapaneseAnnotationService({ runtime,
    candidateService: japaneseCandidateService, cacheStore: translationCacheStore,
    contract: japaneseAnnotationContract, verifyContext: verifyJapaneseAnnotationContext,
    readSettings: annotation.readJapaneseAnnotationSettings, dispatchBatch: annotation.dispatchJapaneseAnnotationBatch });
  const translationBlock = createTranslationBlockMessages({ runtime, settings, provider, cache: cues, diagnostics, glossary, plot, usage: dailyUsage, health: providerHealth,
    isContentSender: isPotentialContentSender, verifyPlaybackMediaId: senderContext.verifiedPlaybackMediaId });

  const siteAccess = createSiteAccess({
    runtime,
    currentTabUrl: senderContext.currentTabUrl,
    isAllowedSender: senderContext.isOwnUiSender,
    optionalSites: siteRegistry.optionalSiteSpecs(),
    readEnabled: async () => normalizeSitePreferences((await settings.read(["sites"])).sites),
  });
  siteAccess.install();
  const settingsNavigation = createSettingsNavigation({ runtime, senderContext, diagnostics,
    hasOptionalAccess: siteAccess.hasOptionalAccess });
  void provider.initializeTransport().catch(() => { /* 请求仍须通过初始化屏障，失败在实际派发处返回。 */ });
  runtime.runtime.onInstalled.addListener(settings.onInstalled);
  // 工具栏由 action.default_popup 打开四项 popup；不再注册 onClicked 直开设置页。
  runtime.runtime.onStartup?.addListener(settingsNavigation.onStartup);

  const contentLocaleCache = new Map<Locale, Promise<Record<string, string> | null>>();
  async function getContentLocale(message: Record<string, unknown>, sender: Sender) {
    if (sender?.id !== runtime.runtime.id) return { ok: false, errorCode: "configuration" };
    const locale = typeof message.locale === "string" ? message.locale.trim() : "";
    if (!isRegisteredLocale(locale)) return { ok: false, errorCode: "invalid_locale" };
    let pending = contentLocaleCache.get(locale);
    if (!pending) {
      pending = (async () => {
        try {
          const response = await fetch(runtime.runtime.getURL(`locales/content/${locale}.json`));
          if (!response.ok) return null;
          const value: unknown = await response.json();
          if (!value || typeof value !== "object" || Array.isArray(value)) return null;
          if (!Object.values(value).every((entry) => typeof entry === "string")) return null;
          return value as Record<string, string>;
        } catch {
          return null;
        }
      })().then((bundle) => {
        if (bundle === null && contentLocaleCache.get(locale) === pending) contentLocaleCache.delete(locale);
        return bundle;
      });
      contentLocaleCache.set(locale, pending);
    }
    const bundle = await pending;
    return bundle ? { ok: true, bundle } : { ok: false, errorCode: "unavailable" };
  }

  runtime.runtime.onMessage.addListener(createMessageRouter({
    getContentLocale,
    installYouTubeBridge: youtubeBridgeInstaller.install,
    translationBlock: translationBlock.handle,
    glossary: glossaryMessages.handle,
    provider,
    providerHealth: async () => ({ ok: true, snapshot: providerHealth.snapshot() }),
    retryProvider: async (message) => {
      const rawId = typeof message.providerId === "string" ? message.providerId.trim() : "";
      let targetId = /^[\w-]{1,48}$/.test(rawId) ? rawId : "";
      if (!targetId) {
        const stored = await settings.read({ aiProviderId: settings.defaultProviderId });
        if (typeof stored.aiProviderId === "string" && /^[\w-]{1,48}$/.test(stored.aiProviderId)) {
          targetId = stored.aiProviderId;
        }
      }
      if (targetId) providerHealth.retry(targetId);
      return { ok: true, snapshot: providerHealth.snapshot() };
    },
    providerMutations, diagnostics, cache, guidance, appearance,
    tmdbCredential: createTmdbCredentialHandler({ settings, isSettingsSender, authorizeDrawer: settingsNavigation.authorizeDrawer,
      retryTmdb: glossaryTransport.retryTmdb }),
    dailyUsage: async (message) => {
      if (message.type === "BILAYER_CLEAR_DAILY_USAGE") {
        await dailyUsage.clearDailyUsage();
        return { ok: true };
      }
      return { ok: true, rows: await dailyUsage.queryDailyUsage() };
    },
    siteAccess: siteAccess.handle,
    openSettings: settingsNavigation.open, getSettingsSource: settingsNavigation.getSource,
    settingsTabProxy: settingsNavigation.handleTabProxy,
    openSettingsDrawer: settingsNavigation.openDrawer,
    openCueDiagnostics: settingsNavigation.openCueDiagnostics,
    openGlossary: settingsNavigation.openGlossary,
    authorizeSettingsDrawer: settingsNavigation.authorizeDrawer,
    revokeSettingsDrawer: settingsNavigation.revokeDrawer,
    prepareAnnotation: japaneseAnnotationService.prepare,
    dispatchAnnotation: japaneseAnnotationService.dispatch,
    cancelAnnotation: japaneseAnnotationService.cancel,
    getBilibiliContext, fetchBilibiliSubtitle,
    fetchSubtitle: async (message, sender) => {
      const access = subtitleAccess(sender);
      const url = message.url;
      if (!access || typeof url !== "string" || !siteRegistry.allowsSubtitleUrl(access.route.url, url) ||
          !await access.isCurrent()) return { ok: false, status: 0, error: "configuration" };
      const response = await fetchSubtitle(url);
      return await access.isCurrent() ? response : { ok: false, status: 0, error: "context_changed" };
    },
    isSettingsSender, isPotentialContentSender, isReadinessSender, isOwnUiSender, verifiedPlaybackMediaId,
  }, privateWindow));

}
