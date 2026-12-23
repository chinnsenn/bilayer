import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installPreviewChromeShim } from "./chromeShim";
import { commitSettingsImport } from "../../ui/src/lib/runtime";

const openWindow = vi.fn<(url?: string | URL, target?: string, features?: string) => object | null>(() => ({}));

beforeEach(() => {
  openWindow.mockReset().mockReturnValue({});
  vi.stubGlobal("chrome", undefined);
  vi.stubGlobal("browser", undefined);
  vi.stubGlobal("window", { matchMedia: (query: string) => ({ matches: false, media: query }), open: openWindow });
  vi.stubGlobal("location", { href: "http://127.0.0.1:5174/surface-frame.html?surface=drawer#bilayer-drawer=private" });
  vi.stubGlobal("localStorage", { setItem: vi.fn() });
  installPreviewChromeShim({ language: "en", theme: "light" });
});
afterEach(() => vi.unstubAllGlobals());

it("reads back a Promise-based settings write and active playback tab from the preview", async () => {
  await browser.storage.local.set({ enabled: false });
  await expect(browser.storage.local.get(["enabled"])).resolves.toEqual({ enabled: false });
  await expect(browser.tabs.query({ active: true, currentWindow: true })).resolves.toEqual([
    { id: 101, url: expect.stringContaining("netflix.com/watch/") },
  ]);
});

it("commits a preview import in one storage event and keeps local providers", async () => {
  const providers = [{ id: "local", credential: "synthetic" }];
  await browser.storage.local.set({ providers, aiProviderId: "" });
  const onChanged = vi.fn();
  browser.storage.onChanged.addListener(onChanged);
  const update = { enabled: false, aiProviderId: "local" };
  await expect(commitSettingsImport(update)).resolves.toEqual({ ok: true, update, skippedProviderId: false });
  await expect(browser.storage.local.get(["enabled", "aiProviderId", "providers"])).resolves.toEqual({ ...update, providers });
  expect(onChanged).toHaveBeenCalledExactlyOnceWith({
    enabled: { oldValue: true, newValue: false },
    aiProviderId: { oldValue: "", newValue: "local" },
  }, "local");
});

type QueryResult = {
  records: { id: number }[];
  total: number;
  counts: { all: number };
  matchingCounts: { all: number; normal: number; abnormal: number };
  clusters: { reason: string | null; latestAt: number | null; latestSiteId: string | null }[];
};
type DailyUsageResult = {
  ok: boolean;
  rows: Array<{
    providerId: string;
    model: string;
    upstreamCalls: number;
    translatedCues: number;
    cacheHits: number;
    reportedCalls: number;
    totalTokens: number;
    totalReportedCalls: number;
  }>;
};
function dailyUsage(): Promise<DailyUsageResult> {
  const { promise, resolve } = Promise.withResolvers<DailyUsageResult>();
  chrome.runtime.sendMessage({ type: "BILAYER_GET_DAILY_USAGE" }, resolve);
  return promise;
}
type ActiveTabsResult = { ok: boolean; tabs: Array<{ id: number; url: string; title: string }> };
function activeTabs(): Promise<ActiveTabsResult> {
  const { promise, resolve } = Promise.withResolvers<ActiveTabsResult>();
  chrome.runtime.sendMessage({ type: "BILAYER_SETTINGS_QUERY_ACTIVE_TABS" }, resolve);
  return promise;
}
function activatePlaybackTab(tabId: number): Promise<{ ok: boolean; errorCode?: string }> {
  const { promise, resolve } = Promise.withResolvers<{ ok: boolean; errorCode?: string }>();
  chrome.runtime.sendMessage({ type: "BILAYER_SETTINGS_ACTIVATE_PLAYBACK_TAB", tabId }, resolve);
  return promise;
}
function query(search = "", filter = "all"): Promise<QueryResult> {
  return new Promise((resolve) => chrome.runtime.sendMessage({
    type: "BILAYER_QUERY_RAW_DIAGNOSTICS", search, filter,
  }, resolve));
}

describe("预览诊断搜索", () => {
  it("零匹配不会把全库计数当匹配数，清除搜索恢复原范围", async () => {
    const empty = await query("zz-no-such-request");
    expect(empty.counts.all).toBeGreaterThan(0);
    expect(empty.matchingCounts).toMatchObject({ all: 0, normal: 0, abnormal: 0 });
    expect(empty.total).toBe(0);
    expect(empty.records).toEqual([]);
    const all = await query();
    expect(all.total).toBe(all.counts.all);
    expect(all.matchingCounts.all).toBe(all.records.length);
  });

  it("匹配计数先按搜索统计，分类只决定当前记录范围", async () => {
    const abnormal = await query("b-7f32", "abnormal");
    expect(abnormal.records.map((record) => record.id)).toEqual([105]);
    expect(abnormal.matchingCounts).toMatchObject({ all: 1, normal: 0, abnormal: 1 });
    expect(abnormal.clusters.find((cluster) => cluster.reason === "authentication")).toMatchObject({
      latestAt: expect.any(Number), latestSiteId: "netflix",
    });
    const normal = await query("b-7f32", "normal");
    expect(normal.records).toEqual([]);
    expect(normal.total).toBe(0);
    expect(normal.matchingCounts).toEqual(abnormal.matchingCounts);
  });
});
describe("预览七日用量", () => {
  it("诊断采集关闭时仍返回安全的服务模型计数", async () => {
    const { promise: capturePromise, resolve: resolveCapture } = Promise.withResolvers<unknown>();
    chrome.runtime.sendMessage({ type: "BILAYER_SET_RAW_DIAGNOSTICS", enabled: false }, resolveCapture);
    await capturePromise;
    const result = await dailyUsage();
    expect(result.ok).toBe(true);
    expect(result.rows).toMatchObject([{
      providerId: "preview-openai",
      model: "gpt-4.1-mini",
      upstreamCalls: 21,
      translatedCues: 86,
      cacheHits: 14,
      reportedCalls: 18,
      totalTokens: 27_700,
      totalReportedCalls: 18,
    }]);
  });
});
describe("预览多播放标签", () => {
  it("展示各标签站点与片名，选择后只保留目标播放页", async () => {
    vi.stubGlobal("location", { href: "http://127.0.0.1:5174/surface-frame.html?surface=settings&playback=multiple" });
    installPreviewChromeShim({ language: "en", theme: "dark" });
    const listed = await activeTabs();
    expect(listed).toEqual({
      ok: true,
      tabs: [
        { id: 101, url: "https://www.netflix.com/watch/81629304", title: "The Quiet Layer - Netflix" },
        { id: 102, url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", title: "The Art of Code - YouTube" },
      ],
    });
    await expect(activatePlaybackTab(102)).resolves.toEqual({ ok: true });
    await expect(activeTabs()).resolves.toEqual({ ok: true, tabs: [listed.tabs[1]] });
    const { promise, resolve } = Promise.withResolvers<{ ok: boolean; state?: { siteName: string } }>();
    chrome.runtime.sendMessage({ type: "BILAYER_SETTINGS_GET_TAB_STATE", tabId: 102 }, resolve);
    await expect(promise).resolves.toMatchObject({ ok: true, state: { siteName: "YouTube" } });
  });
});

describe("预览完整设置导航", () => {
  function open(tab: string): Promise<{ ok: boolean; errorCode?: string }> {
    return new Promise((resolve) => chrome.runtime.sendMessage({ type: "BILAYER_OPEN_SETTINGS", tab }, resolve));
  }

  it("真正打开独立设置且保留分类、语言与主题，不携带抽屉令牌", async () => {
    installPreviewChromeShim({ language: "zh_CN", theme: "dark" });
    await expect(open("data")).resolves.toEqual({ ok: true });
    expect(openWindow).toHaveBeenCalledWith(
      "http://127.0.0.1:5174/surface-frame.html?surface=settings&language=zh_CN&theme=dark&tab=data",
      "_blank", "popup,width=1240,height=940",
    );
  });

  it("浏览器拒绝弹窗时返回失败，使抽屉保留原界面", async () => {
    openWindow.mockReturnValue(null);
    await expect(open("ai")).resolves.toEqual({ ok: false, errorCode: "unavailable" });
  });
});
