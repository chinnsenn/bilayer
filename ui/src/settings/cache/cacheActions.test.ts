import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  clearCache: vi.fn(),
  cacheAction: vi.fn(),
  getTabState: vi.fn(),
  queryActiveTabs: vi.fn(),
}));
vi.mock("../../lib/runtime", () => mocks);

import { runCacheAction } from "./cacheActions";

const watch = (id: string) => `https://www.netflix.com/watch/${id}`;
const MEDIA_A = "netflix:80000001";
const MEDIA_B = "netflix:80000002";

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.queryActiveTabs.mockResolvedValue([{ id: 7, url: watch("80000001") }, { id: 8, url: watch("80000002") }]);
  // 广播只看与真实路由一致的规范身份：状态必须带 url / contextKey，裸 mediaId 不算。
  mocks.getTabState.mockImplementation(async (tabId: number) => ({
    siteId: "netflix",
    url: watch(tabId === 7 ? "80000001" : "80000002"),
    contextKey: `netflix:${tabId === 7 ? "80000001" : "80000002"}`,
    mediaId: tabId === 7 ? MEDIA_A : MEDIA_B,
  }));
  mocks.clearCache.mockResolvedValue({ ok: true });
  mocks.cacheAction.mockResolvedValue({ ok: true });
});

describe("缓存动作编排", () => {
  it("没有 mediaId：当前剧集动作被拒绝且不发任何消息，清除全部仍可用", async () => {
    expect(await runCacheAction("retranslate", "")).toEqual({ ok: false, errorCode: "no_video" });
    expect(await runCacheAction("clear-current", null)).toEqual({ ok: false, errorCode: "no_video" });
    expect(mocks.clearCache).not.toHaveBeenCalled();
    expect(mocks.cacheAction).not.toHaveBeenCalled();
    expect(await runCacheAction("clear-all", null)).toEqual({ ok: true });
  });

  it("clear-current：先清后台本机缓存（带 mediaId），再只广播给同一视频的标签页", async () => {
    const order: string[] = [];
    mocks.clearCache.mockImplementation(async () => { order.push("clear"); return { ok: true }; });
    mocks.cacheAction.mockImplementation(async () => { order.push("broadcast"); return { ok: true }; });
    expect(await runCacheAction("clear-current", MEDIA_A)).toEqual({ ok: true });
    expect(mocks.clearCache).toHaveBeenCalledWith(MEDIA_A);
    expect(mocks.cacheAction.mock.calls).toEqual([[7, "clear-current", MEDIA_A]]);
    expect(order).toEqual(["clear", "broadcast"]);
  });

  it("retranslate：只广播，不清本机持久缓存，也不跨剧集", async () => {
    expect(await runCacheAction("retranslate", MEDIA_A)).toEqual({ ok: true });
    expect(mocks.clearCache).not.toHaveBeenCalled();
    expect(mocks.cacheAction.mock.calls).toEqual([[7, "retranslate", MEDIA_A]]);
  });

  it("clear-all：后台清理不带 mediaId，再广播给所有已识别视频的标签页", async () => {
    expect(await runCacheAction("clear-all", MEDIA_A)).toEqual({ ok: true });
    expect(mocks.clearCache).toHaveBeenCalledWith(undefined);
    expect(mocks.cacheAction.mock.calls.map((call) => call[0])).toEqual([7, 8]);
    expect(mocks.cacheAction.mock.calls.every((call) => call[2] === undefined)).toBe(true);
  });

  it("本机清理失败：返回真实错误码且不广播页面清理", async () => {
    mocks.clearCache.mockResolvedValue({ ok: false, errorCode: "storage_idb_transaction" });
    expect(await runCacheAction("clear-all", MEDIA_A)).toEqual({ ok: false, errorCode: "storage_idb_transaction" });
    expect(mocks.cacheAction).not.toHaveBeenCalled();
  });

  it("播放页不可达（没有标签页）：清理仍成功，广播为空操作", async () => {
    mocks.queryActiveTabs.mockResolvedValue([]);
    expect(await runCacheAction("clear-all", null)).toEqual({ ok: true });
    expect(mocks.cacheAction).not.toHaveBeenCalled();
  });
});
