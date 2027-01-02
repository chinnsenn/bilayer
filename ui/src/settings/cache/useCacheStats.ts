import { ref, watch, type Ref } from "vue";
import { flushSessionCache, getCacheStats } from "@/lib/runtime";
import { runCacheAction } from "./cacheActions";
import { parseCacheStats, type CacheStats } from "./cacheModel";

export interface CacheStatus { ok: boolean; key: string; code?: string }
export interface CacheStatsController {
  stats: Ref<CacheStats | null>;
  /** 读取失败原因；空串表示最近一次读取成功 */
  error: Ref<string>;
  busy: Ref<boolean>;
  status: Ref<CacheStatus | null>;
  refresh(): Promise<void>;
  clearAll(): Promise<void>;
  flushSession?(): Promise<void>;
}

export function useCacheStats(mode: () => string): CacheStatsController {
  const stats = ref<CacheStats | null>(null);
  const error = ref("");
  const busy = ref(false);
  const status = ref<CacheStatus | null>(null);
  let request = 0;

  /** 读取统计：失败保留错误且不把未知占用写成 0；迟到的旧回包直接丢弃 */
  async function refresh(): Promise<void> {
    const mine = ++request;
    const result = parseCacheStats(await getCacheStats());
    if (mine !== request) return;
    if ("error" in result) {
      error.value = result.error;
      stats.value = null;
      return;
    }
    error.value = "";
    stats.value = result.stats;
  }

  /** 清除全部缓存：成功后才重读统计并反馈成功，失败如实给出错误码 */
  async function clearAll(): Promise<void> {
    if (busy.value) return;
    busy.value = true;
    status.value = null;
    const result = await runCacheAction("clear-all", undefined);
    if (!result.ok) {
      busy.value = false;
      status.value = { ok: false, key: "aiCacheOperationError", code: String(result.errorCode ?? "unavailable") };
      return;
    }
    await refresh();
    busy.value = false;
    status.value = { ok: true, key: "aiCacheCleared" };
  }

  async function flushSession(): Promise<void> {
    await flushSessionCache().catch(() => undefined);
    await refresh();
  }

  watch(mode, () => void refresh(), { immediate: true });
  return { stats, error, busy, status, refresh, clearAll, flushSession };
}
