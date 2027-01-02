// [INPUT]: 运行时消息、浏览器发送方与后台服务入口。
// [OUTPUT]: 提供后台消息监听器与响应分派，包含已授权作品术语表操作。
// [POS]: 后台入口先隔离隐私上下文，再将消息分派给对应服务。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { Sender } from "./sender_context";
import { isRecord, type JsonObject } from "./types";
import type { ProviderService } from "./provider_service";
import type { DiagnosticsService } from "./diagnostics_service";
import type { TranslationCacheService } from "./translation_cache_service";
import type { GuidanceService } from "./guidance_service";
import type { ProviderMutations } from "./provider_mutations";
import type { AppearanceService } from "./appearance_service";

type AsyncHandler = (message: JsonObject, sender: Sender) => Promise<unknown>;
interface MessageHandlers {
  installYouTubeBridge: AsyncHandler;
  siteAccess: AsyncHandler;
  provider: Pick<ProviderService, "testProviderConnection" | "listProviderModels" | "aiReadinessSnapshot">;
  providerHealth?: AsyncHandler;
  retryProvider?: AsyncHandler;
  providerMutations: ProviderMutations;
  tmdbCredential: AsyncHandler;
  openSettings: AsyncHandler;
  openSettingsDrawer: AsyncHandler;
  openCueDiagnostics: AsyncHandler;
  openGlossary?: AsyncHandler;
  authorizeSettingsDrawer: (sender: Sender) => Promise<unknown>;
  revokeSettingsDrawer: AsyncHandler;
  getSettingsSource: (sender: Sender) => Promise<unknown>;
  settingsTabProxy: AsyncHandler;
  prepareAnnotation: AsyncHandler;
  dispatchAnnotation: AsyncHandler;
  cancelAnnotation: (message: JsonObject, sender: Sender) => unknown;
  translationBlock: (message: unknown, sender: Sender) => unknown;
  glossary: AsyncHandler;
  diagnostics: Pick<DiagnosticsService, "handleDiagnosticsMessage">;
  dailyUsage: AsyncHandler;
  guidance: Pick<GuidanceService, "handle">;
  cache: TranslationCacheService;
  appearance: Pick<AppearanceService, "apply">;
  getBilibiliContext: AsyncHandler;
  fetchBilibiliSubtitle: AsyncHandler;
  fetchSubtitle: AsyncHandler;
  getContentLocale?: AsyncHandler;
  isSettingsSender: (sender: Sender) => boolean;
  isPotentialContentSender: (sender: Sender) => boolean;
  isOwnUiSender: (sender: Sender) => boolean;
  isReadinessSender: (sender: Sender) => boolean;
  verifiedPlaybackMediaId: (sender: Sender, mediaId: unknown, contextKey: unknown) => Promise<string>;
}
function errorMessage(error: unknown): string | undefined {
  return isRecord(error) && typeof error.message === "string" ? error.message : undefined;
}
function storageFailure(error: unknown) {
  const message = errorMessage(error);
  return { ok: false, errorCode: message?.startsWith("storage_") ? message : "storage_unavailable" };
}
export function createMessageRouter(handlers: MessageHandlers, privateWindow = false) {
  return (raw: unknown, sender: Sender, sendResponse: (response?: unknown) => void): boolean => {
    const message: JsonObject = isRecord(raw) ? raw : {};
    const respond = (
      operation: Promise<unknown>,
      failure: (error: unknown) => unknown = () => ({ ok: false, errorCode: "unavailable" }),
    ) => {
      void operation.then(sendResponse).catch((error: unknown) => sendResponse(failure(error)));
      return true;
    };
    // 包内只读语言包不触碰任何用户数据：允许隐私标签在拦截前加载告知卡文案。
    if (message.type === "BILAYER_GET_CONTENT_LOCALE") {
      if (!handlers.getContentLocale) {
        sendResponse({ ok: false, errorCode: "unavailable" });
        return false;
      }
      return respond(handlers.getContentLocale(message, sender));
    }
    // Chrome spanning 模式下，隐私标签和普通标签使用同一个后台。
    if (privateWindow || sender?.tab?.incognito === true) {
      sendResponse({ ok: false, errorCode: "private_window" });
      return false;
    }
    switch (message.type) {
      case "glossary":
        return respond(handlers.glossary(message, sender), () => ({ ok: false }));
      case "BILAYER_TRANSLATION_BLOCK":
        sendResponse(handlers.translationBlock(message.message, sender));
        return false;
      case "BILAYER_GET_CONTENT_SITE_ACCESS":
      case "BILAYER_GET_SITE_ACCESS":
      case "BILAYER_SYNC_SITE_ACCESS":
        return respond(handlers.siteAccess(message, sender));
      case "BILAYER_FOCUS_YOUTUBE_EMBED":
      case "BILAYER_INSTALL_YOUTUBE_BRIDGE":
        return respond(handlers.installYouTubeBridge(message, sender));
      case "BILAYER_TEST_PROVIDER":
        return respond(handlers.provider.testProviderConnection(message.target, sender));
      case "BILAYER_LIST_MODELS":
        return respond(handlers.provider.listProviderModels(message, sender));
      case "BILAYER_MUTATE_PROVIDER":
        return respond(handlers.providerMutations.handle(message, sender), storageFailure);
      case "BILAYER_TMDB_CREDENTIAL":
        return respond(handlers.tmdbCredential(message, sender), () => ({ ok: false, errorCode: "storage_unavailable" }));
      case "BILAYER_OPEN_SETTINGS":
        return respond(handlers.openSettings(message, sender));
      case "BILAYER_OPEN_SETTINGS_DRAWER":
        return respond(handlers.openSettingsDrawer(message, sender));
      case "BILAYER_OPEN_GLOSSARY":
        if (!handlers.openGlossary) {
          sendResponse({ ok: false, errorCode: "unavailable" });
          return false;
        }
        return respond(handlers.openGlossary(message, sender));
      case "BILAYER_OPEN_CUE_DIAGNOSTICS":
        if (!handlers.isPotentialContentSender(sender)) {
          sendResponse({ ok: false, errorCode: "configuration" });
          return true;
        }
        return respond(handlers.openCueDiagnostics(message, sender));
      // 播放器原地调整只接受本扩展在受支持播放页的 content；字段与范围由服务再校验一次。
      case "BILAYER_APPLY_APPEARANCE":
        if (!handlers.isPotentialContentSender(sender)) {
          sendResponse({ ok: false, errorCode: "configuration" });
          return true;
        }
        return respond(handlers.appearance.apply(message), storageFailure);
      case "BILAYER_AUTHORIZE_SETTINGS_DRAWER":
        return respond(handlers.authorizeSettingsDrawer(sender));
      case "BILAYER_REVOKE_SETTINGS_DRAWER":
        return respond(handlers.revokeSettingsDrawer(message, sender));
      // 引导状态只由后台串行读改写；领取 AI 预约时额外核验当前播放身份。
      case "BILAYER_READ_GUIDANCE":
      case "BILAYER_MARK_GUIDANCE":
      case "BILAYER_DISMISS_AI_PROMPT":
      case "BILAYER_DISMISS_LOCAL_CACHE_PROMPT":
        if (!handlers.isOwnUiSender(sender) && !handlers.isPotentialContentSender(sender)) {
          sendResponse({ ok: false, errorCode: "configuration" });
          return true;
        }
        return respond(handlers.guidance.handle(message), storageFailure);
      case "BILAYER_RECORD_AI_PROMPT_EXPOSURE":
      case "BILAYER_RELEASE_AI_PROMPT":
        // 允许离开播放页后结清旧预约。服务用扩展身份及发放时绑定的标签页与播放身份核对回执。
        if (!sender?.tab || (sender.frameId ?? 0) !== 0 || handlers.isOwnUiSender(sender)) {
          sendResponse({ ok: false, errorCode: "configuration" });
          return true;
        }
        return respond(handlers.guidance.handle(message, sender), storageFailure);
      case "BILAYER_CLAIM_AI_PROMPT":
        if ((sender?.frameId ?? 0) !== 0 || !handlers.isPotentialContentSender(sender)) {
          sendResponse({ ok: false, errorCode: "configuration" });
          return true;
        }
        return respond(
          handlers.verifiedPlaybackMediaId(sender, message.mediaId, message.contextKey)
            .then((mediaId) => mediaId ? handlers.guidance.handle(message, sender) : { ok: false, errorCode: "configuration" }),
          storageFailure,
        );
      case "BILAYER_GET_SETTINGS_SOURCE":
        return respond(handlers.getSettingsSource(sender), () => ({ ok: true, source: null }));
      case "BILAYER_SETTINGS_GET_TAB_STATE":
      case "BILAYER_SETTINGS_RELOAD_TAB":
      case "BILAYER_SETTINGS_CACHE_ACTION":
      case "BILAYER_SETTINGS_ACTIVATE_PLAYBACK_TAB":
      case "BILAYER_SETTINGS_QUERY_ACTIVE_TABS":
      case "BILAYER_OPEN_ONBOARDING":
        return respond(handlers.settingsTabProxy(message, sender));
      case "BILAYER_PREPARE_JA_ANNOTATION":
        return respond(handlers.prepareAnnotation(message, sender));
      case "BILAYER_DISPATCH_JA_ANNOTATION":
        return respond(handlers.dispatchAnnotation(message, sender));
      case "BILAYER_CANCEL_JA_ANNOTATION":
        sendResponse(handlers.cancelAnnotation(message, sender));
        return false;
      case "BILAYER_AI_READINESS":
        if (!handlers.isReadinessSender(sender)) {
          sendResponse({ ok: false, errorCode: "configuration" });
          return true;
        }
        return respond(handlers.provider.aiReadinessSnapshot().then((snapshot) => ({ ok: true, ...snapshot })));
      case "BILAYER_GET_PROVIDER_HEALTH":
        if (!handlers.isReadinessSender(sender) && !handlers.isOwnUiSender(sender)) {
          sendResponse({ ok: false, errorCode: "configuration" });
          return true;
        }
        if (!handlers.providerHealth) {
          sendResponse({ ok: false, errorCode: "unavailable" });
          return false;
        }
        return respond(handlers.providerHealth(message, sender));
      case "BILAYER_RETRY_PROVIDER":
        if (!handlers.isOwnUiSender(sender) && !handlers.isPotentialContentSender(sender)) {
          sendResponse({ ok: false, errorCode: "configuration" });
          return true;
        }
        if (!handlers.retryProvider) {
          sendResponse({ ok: false, errorCode: "unavailable" });
          return false;
        }
        return respond(handlers.retryProvider(message, sender));
      case "BILAYER_GET_DAILY_USAGE":
      case "BILAYER_CLEAR_DAILY_USAGE":
        if (!handlers.isSettingsSender(sender)) {
          sendResponse({ ok: false, errorCode: "configuration" });
          return false;
        }
        return respond(handlers.dailyUsage(message, sender), storageFailure);
      case "BILAYER_GET_BILIBILI_CONTEXT":
        return respond(handlers.getBilibiliContext(message, sender), () => ({ ok: false, errorCode: "unavailable",
          readDiagnostic: { stage: "background", reason: "request_failed" } }));
      case "BILAYER_FETCH_BILIBILI_SUBTITLE":
        return respond(handlers.fetchBilibiliSubtitle(message, sender));
      case "BILAYER_QUERY_RAW_DIAGNOSTICS":
      case "BILAYER_GET_RAW_DIAGNOSTIC":
      case "BILAYER_EXPORT_RAW_DIAGNOSTICS":
      case "BILAYER_SET_RAW_DIAGNOSTICS":
      case "BILAYER_CLEAR_RAW_DIAGNOSTICS":
        if (!handlers.isSettingsSender(sender)) {
          sendResponse({ ok: false, errorCode: "configuration" });
          return true;
        }
        return respond(handlers.diagnostics.handleDiagnosticsMessage(message), storageFailure);
      case "BILAYER_READ_TRANSLATION_CUES":
      case "BILAYER_GET_TRANSLATION_CACHE_STATS":
      case "BILAYER_CLEAR_TRANSLATION_CACHE":
      case "BILAYER_FLUSH_SESSION_CACHE":
      case "BILAYER_ENABLE_LOCAL_CACHE":
        if (!handlers.isPotentialContentSender(sender) && !handlers.isSettingsSender(sender)) {
          sendResponse({ ok: false, errorCode: "configuration" });
          return true;
        }
        return respond(handlers.cache.handleTranslationCacheMessage(message, sender), storageFailure);
      case "BILAYER_FETCH_SUBTITLE":
        return respond(handlers.fetchSubtitle(message, sender), (error) => ({
          ok: false, status: 0, error: errorMessage(error) ?? String(error),
        }));
      default:
        return false;
    }
  };
}
