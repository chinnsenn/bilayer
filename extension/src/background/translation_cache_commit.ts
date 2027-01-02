/**
 * [INPUT]: 依赖已确认的字幕、服务快照与实际发送的风格指令。
 * [OUTPUT]: 提供缓存身份、缓存策略与译文提交入口。
 * [POS]: 后台翻译块与字幕缓存持久层之间的接受行边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { boundedInteger, type Provider } from "./background_settings";
import { providerSnapshot } from "./provider_headers_transport";
import { defaultEndpoint } from "../providerProtocol";
import * as store from "./translation_cache_store";
import { CACHE_SEMANTIC_VERSION } from "./translation_line_contract";
import { isTranslationSourceVersion, sha256Hex } from "../translationCacheKey";
import { CACHE_DEFAULTS, CACHE_RANGES } from "../settingsDefaults";
import type { JsonObject } from "./types";
import type { GlossaryCueHitEvidence } from "../glossary";

/** 仅在翻译语义变化时升级；线格式与哨兵调整不改变已落盘纯文本译文语义。 */
export const TRANSLATION_PROMPT_VERSION = CACHE_SEMANTIC_VERSION;
export interface PlaybackTranslationIdentity {
  mediaId: string;
  sourceTrackKey: string;
  sourceVersion: string;
  sourceLanguage: string;
  targetLanguage: string;
  /** 实际发送的风格指令。缓存身份保存其摘要。 */
  styleGuide: string;
}
export type CompleteTranslationIdentity = store.CueIdentity;
export async function completeTranslationIdentity(playback: PlaybackTranslationIdentity, provider: Provider): Promise<CompleteTranslationIdentity> {
  if (!isTranslationSourceVersion(playback.sourceVersion)) throw new Error("invalid_source_version");
  const endpoint = new URL(provider.endpoint ? String(provider.endpoint) : defaultEndpoint(provider.apiKind));
  return { mediaId: playback.mediaId, sourceTrackKey: playback.sourceTrackKey, sourceVersion: playback.sourceVersion,
    sourceLanguage: playback.sourceLanguage, targetLanguage: playback.targetLanguage,
    providerId: provider.id, model: String(provider.model), modelParametersKey: providerSnapshot(provider).modelParametersKey,
    endpoint: endpoint.origin + endpoint.pathname, apiKind: provider.apiKind ?? "chat_completions", promptVersion: TRANSLATION_PROMPT_VERSION,
    styleGuideKey: await sha256Hex(playback.styleGuide) };
}
export function translationIdentityKey(identity: CompleteTranslationIdentity): string {
  return JSON.stringify([identity.mediaId, identity.sourceTrackKey, identity.sourceVersion, identity.sourceLanguage, identity.targetLanguage,
    identity.providerId, identity.endpoint, identity.apiKind, identity.model, identity.modelParametersKey, identity.promptVersion,
    identity.styleGuideKey]);
}
export interface CueCommit {
  identity: CompleteTranslationIdentity;
  id: string;
  text: string;
  glossaryHits?: GlossaryCueHitEvidence;
  blockId: string;
  generation: number;
  planRevision: number;
  replaceExisting?: true;
}
export interface CueCommitSession { commit(input: CueCommit): Promise<store.CueCommitResult> }
export interface TranslationCacheCommitService {
  prepare(identity: CompleteTranslationIdentity, isCurrent?: () => boolean): Promise<CueCommitSession>;
  /** 已解析政策可复用调用方刚读到的一份；缺省按本服务的政策解析。 */
  read(identity: CompleteTranslationIdentity, settings?: store.CacheSettings): Promise<Array<{ id: string; text: string; glossaryHits?: GlossaryCueHitEvidence }>>;
}
export interface CachePolicy extends store.CacheSettings { mode: store.CacheMode; maxBytes: number; retentionDays: number }
/** 存储读取的形状与默认值：生产入口与 service 共用这一份，不在调用方重复兜底。 */
export const CACHE_POLICY_DEFAULTS = Object.freeze({
  aiCacheMode: CACHE_DEFAULTS.aiCacheMode, aiCacheRetentionDays: CACHE_DEFAULTS.aiCacheRetentionDays, aiCacheMaxMiB: CACHE_DEFAULTS.aiCacheMaxMiB,
});
/**
 * 唯一政策解析：非法/缺失的保留期与容量回落到设置默认，显式 0 保留“不限”（容量）与“不按时间淘汰”（保留期）的既有语义。
 * 因此缺省值不会退化成永不淘汰。
 */
export function resolveCachePolicy(preferences: JsonObject): CachePolicy {
  return {
    mode: preferences.aiCacheMode === "local" ? "local" : "session",
    retentionDays: boundedInteger(preferences.aiCacheRetentionDays, CACHE_RANGES.aiCacheRetentionDays, CACHE_DEFAULTS.aiCacheRetentionDays),
    maxBytes: boundedInteger(preferences.aiCacheMaxMiB, CACHE_RANGES.aiCacheMaxMiB, CACHE_DEFAULTS.aiCacheMaxMiB) * 1048576,
  };
}
export interface CachePolicyReader {
  read(): Promise<CachePolicy>;
  from(preferences: JsonObject): CachePolicy;
}
/** 读与写共用这一个 reader：`read()` 供写路径自行取政策，`from()` 复用调用方刚读到的同一份设置。 */
export function createCachePolicy({ read }: { read: () => Promise<JsonObject> }): CachePolicyReader {
  return { read: async () => resolveCachePolicy(await read()), from: resolveCachePolicy };
}
export function createTranslationCacheCommit({ settings = {}, policy, onConflict }: {
  /** 已解析的显式政策；生产入口改用 policy，二者都不给时按 local 持久化兼容旧调用。 */
  settings?: store.CacheSettings;
  policy?: CachePolicyReader;
  /** 冲突已被块执行器写进块诊断；这里只留外部观察口。 */
  onConflict?: (conflict: CueCommit & { existingText: string }) => void | Promise<void>;
} = {}): TranslationCacheCommitService {
  const resolvedPolicy = async (): Promise<store.CacheSettings> => policy ? await policy.read() : settings;
  async function prepare(identity: CompleteTranslationIdentity, isCurrent: () => boolean = () => true) {
    const key = translationIdentityKey(identity);
    // 一个提交会话只解析一次政策；世代与政策并行读取，clear 仍按世代拒绝迟到写入。
    const [generation, resolved] = await Promise.all([store.generation(identity.mediaId), resolvedPolicy()]);
    return { async commit(input: CueCommit): Promise<store.CueCommitResult> {
      if (translationIdentityKey(input.identity) !== key) return { ok: false, reason: "context_changed" };
      const now = Date.now();
      const result = await store.commitCue({ generation, isCurrent, replaceExisting: input.replaceExisting, row: {
        identityKey: key, identity, cueId: input.id, text: input.text,
        ...(input.glossaryHits ? { glossaryHits: input.glossaryHits } : {}),
        provenance: { blockId: input.blockId, generation: input.generation, planRevision: input.planRevision },
        createdAt: now, lastUsedAt: now, bytes: 0,
      } }, resolved);
      if (!result.ok && result.reason === "conflict") await onConflict?.({ ...input, existingText: result.existingText! });
      return result;
    } };
  }
  return { prepare, read: async (identity: CompleteTranslationIdentity, resolved?: store.CacheSettings) =>
    store.readCues(translationIdentityKey(identity), resolved ?? await resolvedPolicy()) };
}
