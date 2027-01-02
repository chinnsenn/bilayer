/**
 * [INPUT]: 依赖已确认的字幕、服务规范化语义身份与实际发送的风格指令。
 * [OUTPUT]: 提供不含 providerId/sourceVersion 的 Scope 身份、内容寻址提交与缓存策略入口。
 * [POS]: 后台翻译块与字幕缓存持久层之间的接受行边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { boundedInteger, type Provider } from "./background_settings";
import { canonicalProviderIdentity } from "../providerIdentity";
import * as store from "./translation_cache_store";
import { LINE_CONTRACT_VERSION } from "./translation_line_contract";
import {
  DEFAULT_STYLE_GUIDE_KEY,
  cueContentKey,
  normalizeCueText,
  sha256Hex,
  type CueContentDescriptor,
} from "../translationCacheKey";
import { CACHE_DEFAULTS, CACHE_RANGES, normalizeStoredStyleGuide } from "../settingsDefaults";
import type { JsonObject } from "./types";
import type { GlossaryCueHitEvidence } from "../glossary";

export const TRANSLATION_PROMPT_VERSION = LINE_CONTRACT_VERSION;
export interface PlaybackTranslationIdentity {
  mediaId: string;
  sourceTrackKey: string;
  /** 仅用于 Read-Repair 与诊断关联；不进入新 Scope 缓存键。 */
  sourceVersion?: string;
  sourceLanguage: string;
  targetLanguage: string;
  /** 实际发送的风格指令。默认指令归一为 "default"，自定义指令保存摘要。 */
  styleGuide: string;
}
export type CompleteTranslationIdentity = store.CueScopeIdentity;
export async function completeTranslationIdentity(playback: PlaybackTranslationIdentity, provider: Provider): Promise<CompleteTranslationIdentity> {
  const canonical = canonicalProviderIdentity(provider);
  if (!canonical) throw new Error("invalid_provider_identity");
  const customGuide = normalizeStoredStyleGuide(playback.styleGuide);
  const styleGuideKey = customGuide ? await sha256Hex(customGuide) : DEFAULT_STYLE_GUIDE_KEY;
  return {
    mediaId: playback.mediaId,
    sourceTrackKey: playback.sourceTrackKey,
    sourceLanguage: playback.sourceLanguage,
    targetLanguage: playback.targetLanguage,
    endpoint: canonical.endpoint,
    apiKind: canonical.apiKind,
    model: canonical.model,
    modelParametersKey: canonical.modelParametersKey,
    promptVersion: TRANSLATION_PROMPT_VERSION,
    styleGuideKey,
  };
}
/** Scope 键：按作品隔离，不含随机 providerId 与易变的整轨 sourceVersion。 */
export function translationIdentityKey(identity: CompleteTranslationIdentity): string {
  return JSON.stringify([
    identity.mediaId,
    identity.sourceTrackKey,
    identity.sourceLanguage,
    identity.targetLanguage,
    identity.endpoint,
    identity.apiKind,
    identity.model,
    identity.modelParametersKey,
    identity.promptVersion,
    identity.styleGuideKey,
  ]);
}
export interface CueCommit {
  identity: CompleteTranslationIdentity;
  id: string;
  text: string;
  sourceText?: string;
  occurrenceIndex?: number;
  approxStartMs?: number;
  glossaryHits?: GlossaryCueHitEvidence;
  blockId: string;
  generation: number;
  planRevision: number;
  replaceExisting?: true;
}
export interface CueCommitSession { commit(input: CueCommit): Promise<store.CueCommitResult> }
export interface CueReadOptions {
  settings?: store.CacheSettings;
  cues?: readonly CueContentDescriptor[];
  sourceVersion?: string;
}
export interface TranslationCacheCommitService {
  prepare(identity: CompleteTranslationIdentity, isCurrent?: () => boolean): Promise<CueCommitSession>;
  /** 已解析政策可复用调用方刚读到的一份；缺省按本服务的政策解析。 */
  read(identity: CompleteTranslationIdentity, settingsOrOptions?: store.CacheSettings | CueReadOptions): Promise<store.ReadCueHit[]>;
}
export interface CachePolicy extends store.CacheSettings { mode: store.CacheMode; maxBytes: number }
/** 存储读取的形状与默认值：生产入口与 service 共用这一份，不在调用方重复兜底。 */
export const CACHE_POLICY_DEFAULTS = Object.freeze({
  aiCacheMode: CACHE_DEFAULTS.aiCacheMode,
  aiCacheMaxMiB: CACHE_DEFAULTS.aiCacheMaxMiB,
});
/**
 * 唯一政策解析：默认本机保存（仅显式 "session" 时切回会话）；容量缺失/非法回落 256 MiB，显式 0 保留“不限”。
 */
export function resolveCachePolicy(preferences: JsonObject): CachePolicy {
  return {
    mode: preferences.aiCacheMode === "session" ? "session" : "local",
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
function isReadOptions(value: store.CacheSettings | CueReadOptions | undefined): value is CueReadOptions {
  return Boolean(value && typeof value === "object" && ("cues" in value || "sourceVersion" in value || "settings" in value));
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
    const scopeKey = translationIdentityKey(identity);
    // 一个提交会话默认解析一次政策；若播放中途刷盘切到 local，则仅在该时刻重新读取政策以持久化后续字幕。
    const [generation, resolved] = await Promise.all([store.generation(identity.mediaId), resolvedPolicy()]);
    let activePolicy = resolved;
    let seenPromotionEpoch = store.sessionPromotionEpoch();
    return { async commit(input: CueCommit): Promise<store.CueCommitResult> {
      if (translationIdentityKey(input.identity) !== scopeKey) return { ok: false, reason: "context_changed" };
      if (activePolicy.mode === "session" && policy && store.sessionPromotionEpoch() !== seenPromotionEpoch) {
        seenPromotionEpoch = store.sessionPromotionEpoch();
        activePolicy = await policy.read();
      }
      const now = Date.now();
      const sourceForHash = typeof input.sourceText === "string" && input.sourceText.trim()
        ? normalizeCueText(input.sourceText)
        : input.id;
      const textHash = await sha256Hex(sourceForHash);
      const occurrenceIndex = Number.isSafeInteger(input.occurrenceIndex) && Number(input.occurrenceIndex) >= 0
        ? Number(input.occurrenceIndex)
        : 0;
      const approxStartMs = typeof input.approxStartMs === "number" && Number.isFinite(input.approxStartMs) && input.approxStartMs >= 0
        ? Math.round(input.approxStartMs)
        : 0;
      const result = await store.commitCue({
        generation,
        isCurrent,
        replaceExisting: input.replaceExisting,
        row: {
          scopeKey,
          contentKey: cueContentKey(textHash, occurrenceIndex),
          mediaId: identity.mediaId,
          cueId: input.id,
          textHash,
          occurrenceIndex,
          approxStartMs,
          text: input.text,
          ...(input.glossaryHits ? { glossaryHits: input.glossaryHits } : {}),
          provenance: { blockId: input.blockId, generation: input.generation, planRevision: input.planRevision },
          createdAt: now,
          bytes: 0,
        },
      }, activePolicy);
      if (!result.ok && result.reason === "conflict") await onConflict?.({ ...input, existingText: result.existingText! });
      return result;
    } };
  }
  return {
    prepare,
    read: async (identity: CompleteTranslationIdentity, settingsOrOptions?: store.CacheSettings | CueReadOptions) => {
      if (isReadOptions(settingsOrOptions)) {
        return store.readCues(translationIdentityKey(identity), {
          settings: settingsOrOptions.settings ?? await resolvedPolicy(),
          cues: settingsOrOptions.cues,
          sourceVersion: settingsOrOptions.sourceVersion,
        });
      }
      return store.readCues(translationIdentityKey(identity), settingsOrOptions ?? await resolvedPolicy());
    },
  };
}
