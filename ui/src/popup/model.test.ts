import { describe, it, expect } from "vitest";
import { siteForUrl } from "../../../extension/src/siteRegistry";
import { buildPopupModel, siteToggleUpdate, type PopupModel } from "./model";
const url = "https://www.youtube.com/watch?v=arj7oStGLkU";
const settings = { enabled: true, sites: { youtube: true, bilibili: true } };
const route = siteForUrl(url)!;
const response = {
  url,
  siteId: "youtube",
  contextKey: route.contextKey,
  mediaId: route.mediaId,
  subtitleAvailability: "available",
  resolved: { first: { status: "ready" }, second: { status: "ready" } },
};
describe("popup 状态", () => {
  it.each(["unread", "none"])("清单 %s 不得因策略轨道仍在而报告就绪", (subtitleAvailability) => {
    expect(buildPopupModel(url, settings, true, { ...response, subtitleAvailability }).status).toBe("unavailable");
  });
  it("换片迟到响应与身份不匹配不能污染当前页", () => {
    expect(buildPopupModel(url, settings, true, { ...response, contextKey: "old" }).status).toBe(
      "disconnected",
    );
    expect(
      buildPopupModel(url, settings, true, { ...response, mediaId: "youtube:old" }).status,
    ).toBe("disconnected");
  });
  it("未授权保留用户启用意愿，且意愿仍可自行更改", () => {
    const result = buildPopupModel(url, settings, false, null);
    expect(result.siteEnabled).toBe(true);
    expect(result.canToggleSite).toBe(true);
    expect(result.canAuthorize).toBe(true);
    expect(result.status).toBe("unauthorized");
  });
  it("Bilibili 番剧页提示暂不支持番剧并保留站点开关", () => {
    const episode = "https://www.bilibili.com/bangumi/play/ep123456";
    const model = buildPopupModel(episode, settings, true, null);
    expect(model.siteId).toBe("bilibili");
    expect(model.canToggleSite).toBe(true);
    expect(model.status).toBe("unsupportedEpisode");
  });
  it("非站点页无本站操作；站点首页不伪装播放页；总关在非站点页也如实报已关闭", () => {
    expect(buildPopupModel("https://example.com", settings, true, null).siteId).toBeNull();
    expect(buildPopupModel("https://example.com", { ...settings, enabled: false }, true, null).status).toBe("disabled");
    expect(buildPopupModel("https://www.youtube.com/", settings, true, response).status).toBe(
      "notVideo",
    );
  });
  it("总关覆盖迟到就绪；本站切换保留其他站点意愿", () => {
    expect(buildPopupModel(url, { ...settings, enabled: false }, true, response).status).toBe(
      "disabled",
    );
    expect(siteToggleUpdate("youtube", settings.sites, false).sites).toEqual({
      youtube: false,
      bilibili: true,
    });
    expect(settings.sites.youtube).toBe(true);
  });

  it.each([true, false])("总关保留本站值 %s 并禁止交互，重开后恢复交互", (siteEnabled) => {
    const stored = { enabled: false, sites: { ...settings.sites, youtube: siteEnabled } };
    const disabled = buildPopupModel(url, stored, true, response);
    expect(disabled.siteEnabled).toBe(siteEnabled);
    expect(disabled.canToggleSite).toBe(false);
    expect(disabled.status).toBe("disabled");
    const enabled = buildPopupModel(url, { ...stored, enabled: true }, true, response);
    expect(enabled.siteEnabled).toBe(siteEnabled);
    expect(enabled.canToggleSite).toBe(true);
  });

  it.each([
    null,
    undefined,
    false,
    "ready",
    {},
    { ...response, siteId: "netflix" },
    { ...response, mediaId: "" },
    { ...response, mediaId: 1 },
  ])("非法或非本页响应拒绝就绪", (value) => {
    expect(buildPopupModel(url, settings, true, value).status).toBe("disconnected");
  });

  it("真实读取中与无 resolved 结果明确区分", () => {
    expect(
      buildPopupModel(url, settings, true, { ...response, subtitleAvailability: "unknown" }).status,
    ).toBe("reading");
    expect(buildPopupModel(url, settings, true, { ...response, resolved: undefined }).status).toBe(
      "unavailable",
    );
  });

  const secondStatuses = [
    ["ready", "ready"],
    ["off", "firstOnly"],
    ["unavailable", "secondUnavailable"],
    ["error", "secondUnavailable"],
  ] as const;

  it.each(secondStatuses)("第一字幕就绪时第二字幕 %s 映射为 %s", (second, expected) => {
    const resolved = { ...response.resolved, second: { status: second } };
    expect(buildPopupModel(url, settings, true, { ...response, resolved }).status).toBe(expected);
  });

  it("AI 第二字幕 waiting 是按需翻译而非故障，报双语就绪", () => {
    const resolved = {
      first: { status: "ready", source: { kind: "track", key: "ja-1", language: "ja" } },
      second: { status: "waiting", source: { kind: "ai", language: "zh-CN" }, reason: null },
    };
    expect(buildPopupModel(url, settings, true, { ...response, resolved }).status).toBe("ready");
  });

  it.each(["off", "waiting", "unavailable", "error"])("第一字幕 %s 时一律报字幕不可用", (first) => {
    const resolved = { ...response.resolved, first: { status: first } };
    expect(buildPopupModel(url, settings, true, { ...response, resolved }).status).toBe(
      "unavailable",
    );
  });

  it("未知或缺失的行状态不被当作就绪", () => {
    expect(
      buildPopupModel(url, settings, true, {
        ...response,
        resolved: { first: { status: "ready" }, second: {} },
      }).status,
    ).toBe("secondUnavailable");
    expect(
      buildPopupModel(url, settings, true, {
        ...response,
        resolved: { first: { status: "ready" }, second: { status: "invented" } },
      }).status,
    ).toBe("secondUnavailable");
  });

  it("本站关闭与未授权不是同一种状态", () => {
    const disabled = { ...settings, sites: { ...settings.sites, youtube: false } };
    expect(buildPopupModel(url, disabled, true, response).status).toBe("disabled");
    expect(buildPopupModel(url, disabled, false, response).status).toBe("unauthorized");
    expect(buildPopupModel(url, disabled, false, response).siteEnabled).toBe(false);
  });

  it("Bilibili 同 BV 不同分 P 的 CID 响应必须匹配上下文", () => {
    const page = "https://www.bilibili.com/video/BV1Gf4y1y7wc/?p=2";
    const current = siteForUrl(page)!;
    const state = {
      ...response,
      url: page,
      siteId: "bilibili",
      contextKey: current.contextKey,
      mediaId: `bilibili:${current.watchId}:123`,
    };
    expect(buildPopupModel(page, settings, true, state).status).toBe("ready");
    expect(buildPopupModel(page, settings, true, { ...state, contextKey: "p1" }).status).toBe(
      "disconnected",
    );
    expect(
      buildPopupModel(page, settings, true, { ...state, mediaId: "bilibili:other:123" }).status,
    ).toBe("disconnected");
  });

  it("停用区分总关与本站关：只有本站关才带 siteOff 标记", () => {
    const siteOffSettings = { ...settings, sites: { ...settings.sites, youtube: false } };
    const globalOff = buildPopupModel(url, { ...settings, enabled: false }, true, response);
    expect(globalOff.status).toBe("disabled");
    expect(globalOff.siteOff).toBe(false);
    const siteOff = buildPopupModel(url, siteOffSettings, true, response);
    expect(siteOff.status).toBe("disabled");
    expect(siteOff.siteOff).toBe(true);
    const unauthorized = buildPopupModel(url, siteOffSettings, false, response);
    expect(unauthorized.status).toBe("unauthorized");
    expect(unauthorized.siteOff).toBe(false);
  });

  it("总关先于未授权：停用时不出现授权动作", () => {
    const off = { ...settings, enabled: false };
    const model = buildPopupModel(url, off, false, response);
    expect(model.status).toBe("disabled");
    expect(model.canAuthorize).toBe(false);
    expect(model.siteEnabled).toBe(true);
  });

  it("非视频路由先于未授权：页面事实不需要先给许可", () => {
    const model = buildPopupModel("https://www.youtube.com/feed/subscriptions", settings, false, null);
    expect(model.status).toBe("notVideo");
    expect(model.canAuthorize).toBe(false);
  });

  it("授权动作只在总开且未授权的播放页出现", () => {
    expect(buildPopupModel(url, settings, false, null).canAuthorize).toBe(true);
    expect(buildPopupModel(url, settings, true, response).canAuthorize).toBe(false);
    expect(
      buildPopupModel("https://www.youtube.com/", settings, false, null).canAuthorize,
    ).toBe(false);
    expect(
      buildPopupModel("https://www.bilibili.com/bangumi/play/ep123456", settings, false, null)
        .canAuthorize,
    ).toBe(false);
  });

  it("等待 AI 仍是就绪，但对外标记 waitingForAi 以换用等待文案", () => {
    const waiting = buildPopupModel(url, settings, true, {
      ...response,
      resolved: { first: { status: "ready" }, second: { status: "waiting" } },
    });
    expect(waiting.status).toBe("ready");
    expect(waiting.waitingForAi).toBe(true);
    expect(waiting.style).toEqual({ tone: "pending", symbol: "…" });
    const ready = buildPopupModel(url, settings, true, response);
    expect(ready.waitingForAi).toBe(false);
    expect(ready.style).toEqual({ tone: "success", symbol: "✓" });
  });

  it.each([
    ["unsupported", "neutral", "i"],
    ["unsupportedEpisode", "neutral", "—"],
    ["notVideo", "neutral", "—"],
    ["unauthorized", "warning", "!"],
    ["disabled", "neutral", "—"],
    ["disconnected", "error", "×"],
    ["reading", "pending", "…"],
    ["unavailable", "error", "×"],
    ["firstOnly", "neutral", "i"],
    ["secondUnavailable", "neutral", "i"],
    ["ready", "success", "✓"],
  ] as const)("%s 的指示器是 %s 的 %s", (status, tone, symbol) => {
    const states: Record<string, PopupModel> = {
      unsupported: buildPopupModel("https://example.com", settings, true, null),
      unsupportedEpisode: buildPopupModel("https://www.bilibili.com/bangumi/play/ep1", settings, true, null),
      notVideo: buildPopupModel("https://www.youtube.com/", settings, true, null),
      unauthorized: buildPopupModel(url, settings, false, null),
      disabled: buildPopupModel(url, { ...settings, enabled: false }, true, null),
      disconnected: buildPopupModel(url, settings, true, null),
      reading: buildPopupModel(url, settings, true, { ...response, subtitleAvailability: "unknown" }),
      unavailable: buildPopupModel(url, settings, true, { ...response, subtitleAvailability: "none" }),
      firstOnly: buildPopupModel(url, settings, true, {
        ...response,
        resolved: { first: { status: "ready" }, second: { status: "off" } },
      }),
      secondUnavailable: buildPopupModel(url, settings, true, {
        ...response,
        resolved: { first: { status: "ready" }, second: { status: "error" } },
      }),
      ready: buildPopupModel(url, settings, true, response),
    };
    expect(states[status].style).toEqual({ tone, symbol });
  });

  it("Bilibili av 路由接受后台解析出的规范 BV 媒体身份", () => {
    const avUrl = "https://www.bilibili.com/video/av170001";
    const avRoute = siteForUrl(avUrl)!;
    expect(buildPopupModel(avUrl, settings, true, {
      url: avUrl,
      siteId: "bilibili",
      contextKey: avRoute.contextKey,
      mediaId: "bilibili:BV17x411w7KC:1234",
      subtitleAvailability: "available",
      resolved: { first: { status: "ready" }, second: { status: "off" } },
    }).status).toBe("firstOnly");
  });
});
