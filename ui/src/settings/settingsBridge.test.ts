// [INPUT]: 模拟 WebExtension 权限、存储与后台回包。
// [OUTPUT]: 验证站点授权、偏好写入、真实注册与事件解绑。
// [POS]: 设置、引导和工具栏共用访问桥回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  authorizeAndEnableSite, markGuidanceSeen, readSiteAccess, requestSiteAccess, siteOrigins,
  syncSiteAccess, watchSiteAccess,
} from "./settingsBridge";

type Sent = Record<string, unknown>;
interface StubOptions {
  response?: (message: Sent) => unknown;
  request?: (origins: string[], callback: (granted: boolean) => void) => unknown;
  lastError?: boolean;
}

const sent: Sent[] = [];

function install(options: StubOptions = {}): void {
  sent.length = 0;
  const request = options.request;
  (globalThis as Record<string, unknown>).chrome = {
    runtime: {
      get lastError() { return options.lastError ? { message: "boom" } : undefined; },
      sendMessage: (message: Sent, callback: (response: unknown) => void) => {
        sent.push(message);
        callback(options.response ? options.response(message) : { ok: false });
      },
    },
    permissions: request
      ? {
        request: (requestOptions: { origins: string[] }, callback: (granted: boolean) => void) =>
          request(requestOptions.origins, callback),
      }
      : undefined,
  };
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>).chrome;
  delete (globalThis as Record<string, unknown>).browser;
  sent.length = 0;
});

describe("站点许可读取", () => {
  it("按站点归并 granted / registration，忽略缺少 siteId 的条目", async () => {
    install({
      response: () => ({
        ok: true,
        sites: [
          { siteId: "netflix", granted: true, registration: "static" },
          { siteId: "youtube", granted: false, registration: "permission_denied" },
          { granted: true },
        ],
      }),
    });
    const result = await readSiteAccess();
    expect(sent).toEqual([{ type: "BILAYER_GET_SITE_ACCESS" }]);
    expect(result).toEqual({
      ok: true,
      sites: {
        netflix: { granted: true, registration: "static" },
        youtube: { granted: false, registration: "permission_denied" },
      },
    });
  });

  it("后台失败或回包缺字段时不返回任何站点，也不当成已授权", async () => {
    install({ response: () => ({ ok: false, errorCode: "permission_unavailable" }) });
    expect(await readSiteAccess()).toEqual({ ok: false, errorCode: "permission_unavailable" });
    install({ response: () => ({ ok: true }) });
    expect(await readSiteAccess()).toEqual({ ok: false, errorCode: "unavailable" });
    install({ lastError: true, response: () => ({ ok: true, sites: [] }) });
    expect(await readSiteAccess()).toEqual({ ok: false, errorCode: "unavailable" });
  });

  it("同步走 BILAYER_SYNC_SITE_ACCESS 并回报真实许可", async () => {
    install({ response: () => ({ ok: true, sites: [{ siteId: "bilibili", granted: true, registration: "static" }] }) });
    expect(await syncSiteAccess()).toEqual({ ok: true, sites: { bilibili: { granted: true, registration: "static" } } });
    expect(sent).toEqual([{ type: "BILAYER_SYNC_SITE_ACCESS" }]);
  });

  it("站点 origin 只来自站点注册表的活动匹配模式", () => {
    expect(siteOrigins("netflix")).toEqual(["https://netflix.com/*", "https://www.netflix.com/*"]);
    expect(siteOrigins("unknown")).toEqual([]);
  });
});

describe("站点授权", () => {
  it("回调形态：用户同意才 granted，并只申请该站 origins", async () => {
    let requested: string[] = [];
    install({ request: (origins, callback) => { requested = origins; callback(true); } });
    expect(await requestSiteAccess("youtube")).toBe("granted");
    expect(requested).toEqual(["https://www.youtube.com/*"]);
  });

  it("回调形态：拒绝与 lastError 都是 denied", async () => {
    install({ request: (_origins, callback) => callback(false) });
    expect(await requestSiteAccess("netflix")).toBe("denied");
    install({ lastError: true, request: (_origins, callback) => callback(true) });
    expect(await requestSiteAccess("netflix")).toBe("denied");
  });

  it("Promise 形态（Firefox）两种结果都收敛，不悬挂", async () => {
    (globalThis as Record<string, unknown>).chrome = { runtime: {}, permissions: undefined };
    (globalThis as Record<string, unknown>).browser = { runtime: {}, permissions: { request: () => Promise.resolve(true) } };
    expect(await requestSiteAccess("bilibili")).toBe("granted");
    (globalThis as Record<string, unknown>).browser = { runtime: {}, permissions: { request: () => Promise.reject(new Error("no")) } };
    expect(await requestSiteAccess("bilibili")).toBe("denied");
  });

  it("宿主没有 permissions.request 时返回 unsupported，不假装已授权", async () => {
    install();
    expect(await requestSiteAccess("netflix")).toBe("unsupported");
  });
});

describe("可选站点的许可、启用与注册", () => {
  it.each([
    ["ted", ["https://www.ted.com/*"]],
    ["vimeo", ["https://vimeo.com/*", "https://www.vimeo.com/*", "https://player.vimeo.com/*"]],
  ])("%s 在当前手势内只申请目标域名，再合并最新站点偏好并核对后台注册", async (siteId, origins) => {
    const get = vi.fn(async () => ({ sites: { youtube: false } }));
    const set = vi.fn(async () => {});
    const request = vi.fn(async () => true);
    const sendMessage = vi.fn(async () => ({
      ok: true, sites: [{ siteId, granted: true, registration: "dynamic" }],
    }));
    (globalThis as Record<string, unknown>).browser = {
      storage: { local: { get, set } }, permissions: { request }, runtime: { sendMessage },
    };
    const result = authorizeAndEnableSite(siteId);
    expect(request).toHaveBeenCalledWith({ origins });
    expect(get).not.toHaveBeenCalled();
    await expect(result).resolves.toBe("granted");
    expect(get).toHaveBeenCalledWith(["sites"]);
    expect(set).toHaveBeenCalledWith({ sites: { youtube: false, netflix: true, bilibili: true, [siteId]: true } });
    expect(sendMessage).toHaveBeenCalledWith({ type: "BILAYER_SYNC_SITE_ACCESS" });
  });

  it("未获授权、内置站和未知站不写偏好", async () => {
    const request = vi.fn((_origins: string[], done: (value: boolean) => void) => done(false));
    const write = vi.fn(async () => true);
    install({ request });
    await expect(authorizeAndEnableSite("ted", write)).resolves.toBe("denied");
    await expect(authorizeAndEnableSite("youtube", write)).resolves.toBe("unsupported");
    await expect(authorizeAndEnableSite("unknown", write)).resolves.toBe("unsupported");
    expect(request).toHaveBeenCalledOnce();
    expect(write).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
  });

  it("获准后写入失败、注册失败或未确认都不报告已启用", async () => {
    install({
      request: (_, done) => done(true),
      response: () => ({ ok: true, sites: [{ siteId: "ted", granted: true, registration: "unavailable" }] }),
    });
    await expect(authorizeAndEnableSite("ted", async () => false)).resolves.toBe("failed");
    expect(sent).toHaveLength(0);
    await expect(authorizeAndEnableSite("ted", async () => true)).resolves.toBe("failed");
    await expect(authorizeAndEnableSite("ted", async () => true, async () => ({ ok: true, sites: {} }))).resolves.toBe("failed");
  });

  it("订阅授权、撤销与本地站点变化，退出时一起解除订阅", () => {
    const event = () => ({ addListener: vi.fn(), removeListener: vi.fn() });
    const onAdded = event(), onRemoved = event(), onChanged = event();
    (globalThis as Record<string, unknown>).chrome = {
      permissions: { onAdded, onRemoved }, storage: { onChanged },
    };
    const refresh = vi.fn();
    const stop = watchSiteAccess(refresh);
    const listener = onChanged.addListener.mock.calls[0][0];
    listener({ sites: {} }, "sync");
    listener({ enabled: {} }, "local");
    expect(refresh).not.toHaveBeenCalled();
    listener({ sites: {} }, "local");
    expect(refresh).toHaveBeenCalledOnce();
    stop();
    for (const change of [onAdded, onRemoved, onChanged]) {
      expect(change.removeListener).toHaveBeenCalledWith(change.addListener.mock.calls[0][0]);
    }
  });
});

describe("引导标记", () => {
  it("只有后台回 ok 才算已记住", async () => {
    install({ response: () => ({ ok: true }) });
    expect(await markGuidanceSeen("settingsSeen")).toBe(true);
    expect(sent).toEqual([{ type: "BILAYER_MARK_GUIDANCE", mark: "settingsSeen" }]);
  });

  it("保存失败、缺回包与 lastError 都返回 false", async () => {
    install({ response: () => ({ ok: false, errorCode: "storage_unavailable" }) });
    expect(await markGuidanceSeen("settingsSeen")).toBe(false);
    install({ response: () => ({}) });
    expect(await markGuidanceSeen("settingsSeen")).toBe(false);
    install({ lastError: true, response: () => ({ ok: true }) });
    expect(await markGuidanceSeen("settingsSeen")).toBe(false);
  });

  it("没有消息 API 时返回 false", async () => {
    (globalThis as Record<string, unknown>).chrome = { runtime: {} };
    expect(await markGuidanceSeen("settingsSeen")).toBe(false);
  });
});
