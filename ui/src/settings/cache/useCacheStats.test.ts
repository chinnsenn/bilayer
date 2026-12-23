import { beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";

const mocks = vi.hoisted(() => ({ getCacheStats: vi.fn(), runCacheAction: vi.fn() }));
vi.mock("@/lib/runtime", () => ({ getCacheStats: mocks.getCacheStats }));
vi.mock("./cacheActions", () => ({ runCacheAction: mocks.runCacheAction }));

import { useCacheStats } from "./useCacheStats";

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const deferred = <T>() => Promise.withResolvers<T>();
const stats = { ok: true, bytes: 2048, subtitleCount: 3, episodeCount: 1, currentEpisodeBytes: 0, currentEpisodeSubtitleCount: 0 };

beforeEach(() => {
  mocks.getCacheStats.mockReset();
  mocks.runCacheAction.mockReset();
  mocks.getCacheStats.mockResolvedValue(stats);
  mocks.runCacheAction.mockResolvedValue({ ok: true });
});

describe("缓存统计与清除", () => {
  it("首次读取按当前保存方式取统计；保存方式变化后重读", async () => {
    const mode = ref("session");
    const cache = useCacheStats(() => mode.value);
    await flush();
    expect(cache.stats.value?.bytes).toBe(2048);
    expect(cache.error.value).toBe("");
    mode.value = "local";
    await flush();
    expect(mocks.getCacheStats).toHaveBeenCalledTimes(2);
  });

  it("读取失败给出错误且不把未知占用写成 0", async () => {
    mocks.getCacheStats.mockResolvedValue({ ok: false, errorCode: "storage_idb" });
    const cache = useCacheStats(() => "session");
    await flush();
    expect(cache.error.value).toBe("storage_idb");
    expect(cache.stats.value).toBeNull();
  });

  it("清除成功后才重读统计并反馈成功", async () => {
    const cache = useCacheStats(() => "session");
    await flush();
    await cache.clearAll();
    expect(mocks.runCacheAction).toHaveBeenCalledWith("clear-all", undefined);
    expect(mocks.getCacheStats).toHaveBeenCalledTimes(2);
    expect(cache.status.value).toEqual({ ok: true, key: "aiCacheCleared" });
    expect(cache.busy.value).toBe(false);
  });

  it("清除失败如实给出错误码，不重读统计也不宣称成功", async () => {
    const cache = useCacheStats(() => "session");
    await flush();
    mocks.runCacheAction.mockResolvedValue({ ok: false, errorCode: "storage_idb_transaction" });
    await cache.clearAll();
    expect(cache.status.value).toEqual({ ok: false, key: "aiCacheOperationError", code: "storage_idb_transaction" });
    expect(mocks.getCacheStats).toHaveBeenCalledTimes(1);
    expect(cache.busy.value).toBe(false);
  });

  it("清除进行中重复点击不重复发消息", async () => {
    const gate = deferred<{ ok: boolean }>();
    mocks.runCacheAction.mockReturnValue(gate.promise);
    const cache = useCacheStats(() => "session");
    await flush();
    const first = cache.clearAll();
    const second = cache.clearAll();
    expect(mocks.runCacheAction).toHaveBeenCalledTimes(1);
    gate.resolve({ ok: true });
    await first; await second;
  });

  it("清除成功后迟到的旧统计回包不覆盖新统计", async () => {
    const cache = useCacheStats(() => "session");
    await flush();
    const late = deferred<unknown>();
    mocks.getCacheStats.mockReturnValueOnce(late.promise);
    const reading = cache.refresh();
    mocks.getCacheStats.mockResolvedValue({ ...stats, bytes: 4096 });
    await cache.refresh();
    late.resolve({ ...stats, bytes: 1 });
    await reading;
    expect(cache.stats.value?.bytes).toBe(4096);
  });
});
