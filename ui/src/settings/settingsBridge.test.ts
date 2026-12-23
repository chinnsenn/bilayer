import { afterEach, describe, expect, it, vi } from "vitest";
import { markGuidanceSeen, readSiteAccess, requestSiteAccess, siteOrigins, syncSiteAccess } from "./settingsBridge";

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
