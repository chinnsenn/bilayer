import { CACHE_DEFAULTS, CACHE_RANGES } from "../../../../extension/src/settingsDefaults";
import type { BackgroundResult, CacheActionName, PageState } from "../../lib/runtime";

export const CACHE_LIMIT_KEYS = ["aiCacheRetentionDays", "aiCacheMaxMiB"] as const;
export type CacheLimitKey = (typeof CACHE_LIMIT_KEYS)[number];
export type CacheRanges = Record<CacheLimitKey, number>;

export function cacheRanges(): CacheRanges {
  return { aiCacheRetentionDays: CACHE_RANGES.aiCacheRetentionDays, aiCacheMaxMiB: CACHE_RANGES.aiCacheMaxMiB };
}

export function cacheDefaults(): CacheRanges {
  return { aiCacheRetentionDays: CACHE_DEFAULTS.aiCacheRetentionDays, aiCacheMaxMiB: CACHE_DEFAULTS.aiCacheMaxMiB };
}

/**
 * 输入框原文 -> 合法整数。空串、非数字、小数回到默认值（沿用旧页面的“无效即默认”）；
 * 合法数字越界时夹到 [0, 上限]；0 = 应用层不限
 */
export function normalizeCacheNumber(
  key: CacheLimitKey, raw: unknown, ranges: CacheRanges = cacheRanges(), defaults: CacheRanges = cacheDefaults(),
): number {
  const text = typeof raw === "string" ? raw.trim() : raw;
  if (text === "" || text === null || text === undefined) return defaults[key];
  const value = Number(text);
  if (!Number.isInteger(value)) return defaults[key];
  return Math.min(Math.max(value, 0), ranges[key]);
}

export function cacheNumberUpdate(key: CacheLimitKey, raw: unknown): Partial<CacheRanges> {
  return { [key]: normalizeCacheNumber(key, raw) };
}

/* ---------- 动作可用性：当前视频动作必须有 mediaId ---------- */
export interface ActionAvailability { enabled: boolean; reason: "no-video" | null }

export function cacheActionAvailability(action: CacheActionName, mediaId: string | null | undefined): ActionAvailability {
  if (action === "clear-all") return { enabled: true, reason: null };
  return mediaId ? { enabled: true, reason: null } : { enabled: false, reason: "no-video" };
}

/* ---------- 统计 ---------- */
export interface CacheStats {
  bytes: number;
  subtitleCount: number;
  episodeCount: number;
  currentBytes: number;
  currentSubtitleCount: number;
}

/** 后台回包 -> 统计；失败返回错误码（存储故障），与旧页面的 storageError 语义一致 */
export function parseCacheStats(result: BackgroundResult): { stats: CacheStats } | { error: string } {
  if (!result.ok || result.storageError) return { error: String(result.storageError ?? result.errorCode ?? "storage_unavailable") };
  const n = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return {
    stats: {
      bytes: n(result.bytes), subtitleCount: n(result.subtitleCount), episodeCount: n(result.episodeCount),
      currentBytes: n(result.currentEpisodeBytes), currentSubtitleCount: n(result.currentEpisodeSubtitleCount),
    },
  };
}

export interface PageCacheView {
  /** 本页累计命中；旧播放页不回传时为 null，界面据此不显示 */
  hits: number | null;
  /** IndexedDB 存储故障；cache_miss 不是故障，被排除 */
  storageError: string;
  /** 仅缓存策略下有角色因未命中而没有译文 */
  missed: boolean;
}

export function readPageCache(state: PageState | null | undefined): PageCacheView {
  const cache = state?.translationCache as { hits?: unknown; storageError?: unknown } | undefined;
  const rawError = cache?.storageError;
  const storageError = rawError && rawError !== "cache_miss" ? String(rawError) : "";
  const hits = Number.isFinite(cache?.hits) ? Number(cache?.hits) : null;
  const statuses = Object.values((state?.translationStatus ?? {}) as Record<string, unknown>);
  const missed = statuses.some((s) => (s as { phase?: string; error?: string } | null)?.phase === "error"
    && (s as { error?: string }).error === "cache_miss");
  return { hits, storageError, missed };
}
