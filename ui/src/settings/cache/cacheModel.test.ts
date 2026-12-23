import { describe, expect, it } from "vitest";
import { cacheActionAvailability, normalizeCacheNumber, parseCacheStats, readPageCache } from "./cacheModel";

const ranges = { aiCacheRetentionDays: 3650, aiCacheMaxMiB: 65536 };
const defaults = { aiCacheRetentionDays: 30, aiCacheMaxMiB: 256 };
const norm = (key: "aiCacheRetentionDays" | "aiCacheMaxMiB", raw: unknown) => normalizeCacheNumber(key, raw, ranges, defaults);

describe("normalizeCacheNumber", () => {
  it("合法值原样通过，0 表示不限", () => {
    expect(norm("aiCacheRetentionDays", "7")).toBe(7);
    expect(norm("aiCacheMaxMiB", 0)).toBe(0);
  });
  it("越界夹到上下界", () => {
    expect(norm("aiCacheRetentionDays", "99999")).toBe(3650);
    expect(norm("aiCacheMaxMiB", "-5")).toBe(0);
  });
  it("本机模式边界：0 不限，3650/65536 保留，3651/65537 夹回上限", () => {
    expect(norm("aiCacheRetentionDays", "0")).toBe(0);
    expect(norm("aiCacheRetentionDays", "3650")).toBe(3650);
    expect(norm("aiCacheRetentionDays", "3651")).toBe(3650);
    expect(norm("aiCacheMaxMiB", "0")).toBe(0);
    expect(norm("aiCacheMaxMiB", "65536")).toBe(65536);
    expect(norm("aiCacheMaxMiB", "65537")).toBe(65536);
  });
  it("缺省值与原型一致：30 天 / 256 MiB", () => {
    expect(norm("aiCacheRetentionDays", "")).toBe(30);
    expect(norm("aiCacheMaxMiB", "")).toBe(256);
  });
  it("空串、非数字、小数回到默认值", () => {
    expect(norm("aiCacheRetentionDays", "")).toBe(30);
    expect(norm("aiCacheMaxMiB", "abc")).toBe(256);
    expect(norm("aiCacheMaxMiB", "1.5")).toBe(256);
  });
});

describe("cacheActionAvailability", () => {
  it("没有 mediaId 时当前视频动作禁用并给出原因", () => {
    for (const action of ["retranslate", "clear-current"] as const) {
      expect(cacheActionAvailability(action, "")).toEqual({ enabled: false, reason: "no-video" });
      expect(cacheActionAvailability(action, null).enabled).toBe(false);
    }
  });
  it("清除全部不依赖视频", () => {
    expect(cacheActionAvailability("clear-all", "").enabled).toBe(true);
  });
  it("有 mediaId 时全部可用", () => {
    expect(cacheActionAvailability("retranslate", "netflix:1").enabled).toBe(true);
  });
});

describe("parseCacheStats / readPageCache", () => {
  it("存储故障返回错误而非统计", () => {
    expect(parseCacheStats({ ok: true, storageError: "idb" })).toEqual({ error: "idb" });
    expect(parseCacheStats({ ok: false, errorCode: "unavailable" })).toEqual({ error: "unavailable" });
  });
  it("统计字段缺省为 0", () => {
    expect(parseCacheStats({ ok: true, bytes: 10, subtitleCount: 2 })).toEqual({
      stats: { bytes: 10, subtitleCount: 2, episodeCount: 0, currentBytes: 0, currentSubtitleCount: 0 },
    });
  });
  it("cache_miss 不算存储故障，单独标记 missed", () => {
    const view = readPageCache({
      translationCache: { hits: 3, storageError: "cache_miss" },
      translationStatus: { secondary: { phase: "error", error: "cache_miss" } },
    });
    expect(view).toEqual({ hits: 3, storageError: "", missed: true });
  });
  it("旧播放页无命中数据时 hits 为 null", () => {
    expect(readPageCache({}).hits).toBeNull();
    expect(readPageCache({ translationCache: { storageError: "boom" } }).storageError).toBe("boom");
  });
});
