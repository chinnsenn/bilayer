/**
 * [INPUT]: 依赖已验证的播放身份、有效风格指令与缓存策略。
 * [OUTPUT]: 提供内容寻址字幕缓存读取、统计、清理、会话刷盘与一键启用本机保存的消息入口。
 * [POS]: 后台消息与缓存持久层之间的身份核验层。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import * as siteRegistry from "../siteRegistry";
import * as translationCacheStore from "./translation_cache_store";
import { DEFAULT_GUIDANCE, DEFAULT_SETTINGS, resolveTranslationStyleGuide } from "../settingsDefaults";
import { createBackgroundSettings } from "./background_settings";
import { CACHE_POLICY_DEFAULTS, completeTranslationIdentity, createCachePolicy,
  type CachePolicyReader, type TranslationCacheCommitService } from "./translation_cache_commit";
import { isTranslationCacheIdentity } from "../runtimeTypes";
import { isTranslationSourceVersion, SOURCE_VERSION_PATTERN, type CueContentDescriptor } from "../translationCacheKey";
import type { Sender } from "./sender_context";
import { isRecord, type JsonObject } from "./types";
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
  isOwnUiSender?(sender: Sender): boolean;
}
function parseCueDescriptors(raw: unknown): CueContentDescriptor[] | null | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) return null;
  const descriptors: CueContentDescriptor[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.id !== "string" || !item.id
      || typeof item.textHash !== "string" || !SOURCE_VERSION_PATTERN.test(item.textHash)
      || typeof item.occurrenceIndex !== "number" || !Number.isSafeInteger(item.occurrenceIndex) || item.occurrenceIndex < 0
      || typeof item.approxStartMs !== "number" || !Number.isFinite(item.approxStartMs) || item.approxStartMs < 0) {
      return null;
    }
    descriptors.push({
      id: item.id,
      textHash: item.textHash,
      occurrenceIndex: item.occurrenceIndex,
      approxStartMs: Math.round(item.approxStartMs),
    });
  }
  return descriptors;
}
export interface TranslationCacheService {
  handleTranslationCacheMessage(message: JsonObject, sender: Sender): Promise<JsonObject>;
}
export function createTranslationCacheService({ runtime, context, store = translationCacheStore, cues, policy: policyReader, usage }: {
  runtime: typeof chrome; context: CacheContext; store?: typeof translationCacheStore;
  cues: Pick<TranslationCacheCommitService, "read">; policy?: CachePolicyReader;
  usage?: DailyUsageRecorder;
}): TranslationCacheService {
  const { verifiedPlaybackMediaId, isSettingsSender, isOwnUiSender } = context;
  const settings = createBackgroundSettings({ runtime });
  const policy = policyReader ?? createCachePolicy({ read: () => settings.read(CACHE_POLICY_DEFAULTS) });
  async function handleTranslationCacheMessage(message: JsonObject, sender: Sender): Promise<JsonObject> {
    const preferences = await new Promise<JsonObject>((resolve, reject) => runtime.storage.local.get({
      aiProviderId: settings.defaultProviderId, providers: [], aiStyleGuide: DEFAULT_SETTINGS.aiStyleGuide,
      guidance: DEFAULT_GUIDANCE, ...CACHE_POLICY_DEFAULTS
    }, (stored: JsonObject) => {
      if (runtime.runtime.lastError) reject(new Error("storage_unavailable")); else resolve(stored);
    }));
    const resolved = policy.from(preferences);
    if (message.type === "BILAYER_FLUSH_SESSION_CACHE") {
      if (!isSettingsSender(sender) && !(isOwnUiSender?.(sender) ?? false)) return { ok: false, errorCode: "configuration" };
      const flushed = await store.flushSessionToLocal({ ...resolved, mode: "local" });
      return flushed;
    }
    if (message.type === "BILAYER_ENABLE_LOCAL_CACHE") {
      const currentGuidance = isRecord(preferences.guidance) ? preferences.guidance : {};
      const nextGuidance = { ...DEFAULT_GUIDANCE, ...currentGuidance, localCachePromptPending: false };
      await new Promise<void>((resolve, reject) => runtime.storage.local.set({
        aiCacheMode: "local",
        guidance: nextGuidance,
      }, () => {
        if (runtime.runtime.lastError) reject(new Error("storage_unavailable")); else resolve();
      }));
      const flushed = await store.flushSessionToLocal({ ...resolved, mode: "local" });
      return { ok: true, flushedCount: flushed.flushedCount };
    }
    if (message.type === "BILAYER_READ_TRANSLATION_CUES") {
      const mediaId = await verifiedPlaybackMediaId(sender, message.mediaId, message.contextKey);
      const { sourceTrackKey, sourceVersion, sourceLanguage, targetLanguage } = message;
      const cueDescriptors = parseCueDescriptors(message.cues);
      if (!mediaId || typeof sourceTrackKey !== "string" || !sourceTrackKey || sourceTrackKey.length > TRACK_KEY_LIMIT
        || !isTranslationSourceVersion(sourceVersion)
        || cueDescriptors === null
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
      // 风格指南进身份（默认归一为 "default"）；来源时间线版本仅用于 Read-Repair 旧行回退。
      const identityForKey = await completeTranslationIdentity({ mediaId, sourceTrackKey, sourceVersion, sourceLanguage, targetLanguage,
        styleGuide: resolveTranslationStyleGuide(preferences.aiStyleGuide) }, provider);
      const rows = await cues.read(identityForKey, {
        settings: resolved,
        ...(cueDescriptors ? { cues: cueDescriptors } : {}),
        sourceVersion,
      });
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
