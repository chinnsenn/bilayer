/**
 * [INPUT]: 依赖已验证的播放身份、有效风格指令与缓存策略。
 * [OUTPUT]: 提供字幕缓存读写、统计与清理的消息入口。
 * [POS]: 后台消息与缓存持久层之间的身份核验层。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import * as siteRegistry from "../siteRegistry";
import * as translationCacheStore from "./translation_cache_store";
import { DEFAULT_SETTINGS, resolveTranslationStyleGuide } from "../settingsDefaults";
import { createBackgroundSettings } from "./background_settings";
import { CACHE_POLICY_DEFAULTS, completeTranslationIdentity, createCachePolicy,
  type CachePolicyReader, type TranslationCacheCommitService } from "./translation_cache_commit";
import { isTranslationCacheIdentity } from "../runtimeTypes";
import { isTranslationSourceVersion } from "../translationCacheKey";
import type { Sender } from "./sender_context";
import type { JsonObject } from "./types";
import type { DailyUsageRecorder } from "./daily_usage_store";
import { normalizeModelParameters, modelParametersKey } from "../providerHeaders";
/** 语言与轨道键的读取边界：与旧批次一致的大小写/长度约束。 */
const LOCALE_PATTERN = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;
const TRACK_KEY_LIMIT = 200;
interface CacheContext {
  verifiedMediaIdFromSender(sender: Sender, contextKey: unknown): Promise<string>;
  verifiedPlaybackMediaId(sender: Sender, mediaId: unknown, contextKey: unknown): Promise<string>;
  claimedMediaId(message: JsonObject): string;
  isSettingsSender(sender: Sender): boolean;
}
export interface TranslationCacheService {
  handleTranslationCacheMessage(message: JsonObject, sender: Sender): Promise<JsonObject>;
}
export function createTranslationCacheService({ runtime, context, store = translationCacheStore, cues, policy: policyReader, usage }: {
  runtime: typeof chrome; context: CacheContext; store?: typeof translationCacheStore;
  cues: Pick<TranslationCacheCommitService, "read">; policy?: CachePolicyReader;
  usage?: DailyUsageRecorder;
}): TranslationCacheService {
  const { verifiedMediaIdFromSender, verifiedPlaybackMediaId, claimedMediaId, isSettingsSender } = context;
  const settings = createBackgroundSettings({ runtime });
  const policy = policyReader ?? createCachePolicy({ read: () => settings.read(CACHE_POLICY_DEFAULTS) });
  async function handleTranslationCacheMessage(message: JsonObject, sender: Sender): Promise<JsonObject> {
    const preferences = await new Promise<JsonObject>((resolve, reject) => runtime.storage.local.get({
      aiProviderId: settings.defaultProviderId, providers: [], aiStyleGuide: DEFAULT_SETTINGS.aiStyleGuide, ...CACHE_POLICY_DEFAULTS
    }, (stored: JsonObject) => {
      if (runtime.runtime.lastError) reject(new Error("storage_unavailable")); else resolve(stored);
    }));
    const resolved = policy.from(preferences);
    if (message.type === "BILAYER_REGISTER_TRANSLATION_CACHE_SOURCE") {
      const mediaId = await verifiedMediaIdFromSender(sender, message.contextKey);
      if (!mediaId || claimedMediaId(message) !== mediaId) return { ok: false, errorCode: "configuration" };
      const result = await store.registerSource({ ...message, mediaId }, resolved.mode, resolved);
      return result;
    }
    if (message.type === "BILAYER_READ_TRANSLATION_CACHE") {
      const mediaId = await verifiedMediaIdFromSender(sender, message.contextKey);
      if (!mediaId || claimedMediaId(message) !== mediaId) return { ok: false, errorCode: "configuration" };
      const provider = settings.pickProvider(preferences.providers, preferences.aiProviderId);
      const parameters = normalizeModelParameters(provider?.modelParameters);
      const identity = { providerId: provider?.id, model: provider?.model,
        modelParametersKey: parameters.ok ? modelParametersKey(parameters.requestParameters) : null };
      if (!isTranslationCacheIdentity(identity) || !isTranslationCacheIdentity(message) ||
          message.providerId !== identity.providerId || message.model !== identity.model ||
          message.modelParametersKey !== identity.modelParametersKey) return { ok: false, errorCode: "context_changed" };
      if (resolved.mode !== "local") return { ok: true, snapshots: [] };
      return store.read({ ...message, ...identity, mediaId }, resolved);
    }
    if (message.type === "BILAYER_READ_TRANSLATION_CUES") {
      const mediaId = await verifiedPlaybackMediaId(sender, message.mediaId, message.contextKey);
      const { sourceTrackKey, sourceVersion, sourceLanguage, targetLanguage } = message;
      if (!mediaId || typeof sourceTrackKey !== "string" || !sourceTrackKey || sourceTrackKey.length > TRACK_KEY_LIMIT
        || !isTranslationSourceVersion(sourceVersion)
        || typeof sourceLanguage !== "string" || !LOCALE_PATTERN.test(sourceLanguage)
        || typeof targetLanguage !== "string" || !LOCALE_PATTERN.test(targetLanguage)) {
        return { ok: false, errorCode: "configuration" };
      }
      const provider = settings.pickProvider(preferences.providers, preferences.aiProviderId);
      if (!provider) return { ok: true, rows: [] };
      const parameters = normalizeModelParameters(provider.modelParameters);
      const identity = { providerId: provider.id, model: provider.model,
        modelParametersKey: parameters.ok ? modelParametersKey(parameters.requestParameters) : null };
      if (!isTranslationCacheIdentity(identity) || !isTranslationCacheIdentity(message.cacheIdentity)
        || message.cacheIdentity.providerId !== identity.providerId || message.cacheIdentity.model !== identity.model
        || message.cacheIdentity.modelParametersKey !== identity.modelParametersKey) return { ok: false, errorCode: "context_changed" };
      // 风格指南与来源时间线版本同样进身份：改了指南或源字幕就必须读不到旧正文。
      const identityForKey = await completeTranslationIdentity({ mediaId, sourceTrackKey, sourceVersion, sourceLanguage, targetLanguage,
        styleGuide: resolveTranslationStyleGuide(preferences.aiStyleGuide) }, provider);
      const rows = await cues.read(identityForKey, resolved);
      if (rows.length && usage) {
        void usage.recordCacheHits({ providerId: provider.id, providerName: typeof provider.name === "string" ? provider.name.trim() || null : null,
          model: String(provider.model), at: Date.now(), count: rows.length }).catch(() => { /* 用量计数失败不影响已读取字幕。 */ });
      }
      return { ok: true, rows };
    }
    if (message.type === "BILAYER_GET_TRANSLATION_CACHE_STATS") {
      if (!isSettingsSender(sender)) return { ok: false, errorCode: "configuration" };
      const mediaId = message.mediaId;
      const canonical = mediaId == null ? null : siteRegistry.isValidMediaId(mediaId) ? mediaId : "";
      if (mediaId != null && !canonical) return { ok: false, errorCode: "configuration" };
      return store.stats(canonical, resolved);
    }
    if (message.type === "BILAYER_CLEAR_TRANSLATION_CACHE") {
      if (isSettingsSender(sender)) {
        const mediaId = message.mediaId;
        const canonical = mediaId == null ? null : siteRegistry.isValidMediaId(mediaId) ? mediaId : "";
        if (mediaId != null && !canonical) return { ok: false, errorCode: "configuration" };
        return store.clear(canonical);
      }
      // 播放页只能清自己这一片：mediaId 与 contextKey 都要与 sender 当前播放身份核验一致。
      const mediaId = await verifiedPlaybackMediaId(sender, message.mediaId, message.contextKey);
      if (!mediaId) return { ok: false, errorCode: "configuration" };
      return store.clear(mediaId);
    }
    return { ok: false, errorCode: "configuration" };
  }

  return { handleTranslationCacheMessage };
}
