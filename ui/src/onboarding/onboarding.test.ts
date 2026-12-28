// [INPUT]: 引导环境、权限 API、语言存储与完成标记。
// [OUTPUT]: 验证内置站点授权边界、语言回退与完成流程。
// [POS]: 欢迎页浏览器适配层与完成逻辑测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hasSiteAccess,
  requestSiteAccess,
  siteOrigins,
  needsAuthorization,
  readWelcomeLanguage,
} from "./environment";
import { completeWelcome, saveWelcomeLanguage, welcomeLanguage } from "./completion";
import type { StoredSettings } from "../../../extension/src/settingsTypes";
import { writeSettings } from "../lib/storage";
afterEach(() => vi.unstubAllGlobals());
describe("欢迎页网站授权", () => {
  it("一键授权仅覆盖内置站点，可选站点单独申请", async () => {
    const request = vi.fn(async () => true);
    vi.stubGlobal("browser", { permissions: { request } });
    await expect(requestSiteAccess()).resolves.toBe(true);
    expect(request).toHaveBeenCalledWith({ origins: ["netflix", "youtube", "bilibili"].flatMap(siteOrigins) });
  });
  it("拒绝授权保持未授权，不写本地布尔值", async () => {
    const storage = vi.fn();
    vi.stubGlobal("chrome", {
      runtime: {},
      permissions: {
        request: (_request: unknown, done: (allowed: boolean) => void) => done(false),
        contains: (_request: unknown, done: (allowed: boolean) => void) => done(false),
      },
      storage: { local: { set: storage } },
    });
    expect(await requestSiteAccess("youtube")).toBe(false);
    expect(await hasSiteAccess("youtube")).toBe(false);
    expect(storage).not.toHaveBeenCalled();
  });
  it("权限 API 失败不能当成授权成功", async () => {
    const runtime: { lastError?: { message: string } } = {};
    vi.stubGlobal("chrome", {
      runtime,
      permissions: {
        contains: (_request: unknown, done: (allowed: boolean) => void) => {
          runtime.lastError = { message: "permission failed" };
          done(true);
        },
      },
    });
    await expect(hasSiteAccess("netflix")).rejects.toThrow("permission failed");
  });
  it("Firefox Promise API 可查询许可、发起授权、读写欢迎语言", async () => {
    const get = vi.fn(async (...args: unknown[]) => {
      expect(args).toEqual([["myLanguage"]]);
      return { myLanguage: "ja" };
    });
    const set = vi.fn(async (...args: unknown[]) => {
      expect(args).toEqual([{ myLanguage: "ko" }]);
    });
    const contains = vi.fn(async (...args: unknown[]) => {
      expect(args).toEqual([{ origins: siteOrigins("youtube") }]);
      return false;
    });
    const request = vi.fn(async (...args: unknown[]) => {
      expect(args).toEqual([{ origins: siteOrigins("youtube") }]);
      return true;
    });
    vi.stubGlobal("browser", { storage: { local: { get, set } }, permissions: { contains, request } });
    await expect(hasSiteAccess("youtube")).resolves.toBe(false);
    const granted = requestSiteAccess("youtube");
    expect(request).toHaveBeenCalledOnce();
    await expect(granted).resolves.toBe(true);
    await expect(readWelcomeLanguage("en-US")).resolves.toBe("ja");
    const saved = await saveWelcomeLanguage({ write: writeSettings }, "ko");
    expect(saved).toBe(true);
    expect(set).toHaveBeenCalledOnce();
  });

  it("本站权限不包含其他站点、服务端点或所有 URL", () => {
    const origins = siteOrigins("bilibili");
    expect(origins).toEqual(["https://bilibili.com/*", "https://www.bilibili.com/*"]);
    expect(siteOrigins("unknown")).toEqual([]);
  });
});

describe("两屏欢迎页", () => {
  it.each([
    ["Mozilla/5.0 Safari/605.1.15", {}, true],
    [
      "Mozilla/5.0 Firefox/157.0",
      { browser_specific_settings: { gecko: { id: "bilayer" } } },
      true,
    ],
    ["Mozilla/5.0 Chrome/150.0 Safari/537.36", {}, false],
  ])("按实际浏览器决定是否先授权：%s", (userAgent, manifest, expected) => {
    vi.stubGlobal("navigator", { userAgent });
    vi.stubGlobal("chrome", { runtime: { getManifest: () => manifest } });
    expect(needsAuthorization()).toBe(expected);
  });

  it.each([
    [undefined, "zh-TW", "zh-Hant"],
    [undefined, "zh-CN", "zh-Hans"],
    [undefined, "pt-PT", "pt-BR"],
    [undefined, "xx", "en"],
    ["ja" as const, "en-US", "ja"],
  ])("语言按存储优先、缺失按浏览器归一", (stored, browser, expected) => {
    expect(welcomeLanguage(stored, browser)).toBe(expected);
  });

  it.each([undefined, "invalid"])("原始存储缺失或非法时不被静态 en 默认覆盖", async (stored) => {
    vi.stubGlobal("chrome", {
      runtime: {},
      storage: {
        local: {
          get: (_keys: unknown, done: (value: unknown) => void) => done({ myLanguage: stored }),
        },
      },
    });
    expect(await readWelcomeLanguage("zh-TW")).toBe("zh-Hant");
  });

  it("存储中的有效语言不随浏览器语言改变", async () => {
    vi.stubGlobal("chrome", {
      runtime: {},
      storage: {
        local: {
          get: (_keys: unknown, done: (value: unknown) => void) => done({ myLanguage: "ko" }),
        },
      },
    });
    expect(await readWelcomeLanguage("zh-CN")).toBe("ko");
  });

  it("欢迎完成只写完成标记与语言，不改引导标记", async () => {
    const patches: Partial<StoredSettings>[] = [];
    const state: Partial<StoredSettings> = {};
    const write = async (patch: Partial<StoredSettings>) => {
      Object.assign(state, patch);
      patches.push(patch);
    };
    expect(await completeWelcome({ write }, { skipped: true, language: "ja" })).toBe(true);
    expect(Object.keys(patches[0]).sort()).toEqual(["myLanguage", "onboardingCompleted"]);
    expect(Object.keys(state)).not.toContain("guidance");
  });

  it("跳过 AI 仍保存欢迎页所选语言，保留 providers", async () => {
    const state = { onboardingCompleted: false, myLanguage: "en", providers: [{ id: "existing" }] };
    const write = async (patch: Partial<StoredSettings>) => {
      Object.assign(state, patch);
    };
    expect(await completeWelcome({ write }, { skipped: true, language: "ja" })).toBe(true);
    expect(state).toEqual({
      onboardingCompleted: true,
      myLanguage: "ja",
      providers: [{ id: "existing" }],
    });
  });

  it("完成等待 ServiceDialog 已保存的服务，期间不写完成标记", async () => {
    const service = Promise.withResolvers<boolean>();
    const events: string[] = [];
    const write = async () => {
      events.push("settings saved");
    };
    const done = completeWelcome(
      { write },
      { skipped: false, language: "ja", serviceSaved: service.promise },
    );
    await Promise.resolve();
    expect(events).toEqual([]);
    events.push("provider saved");
    service.resolve(true);
    expect(await done).toBe(true);
    expect(events).toEqual(["provider saved", "settings saved"]);
  });

  it.each([false, "reject"])("服务未保存成功不写完成标记：%s", async (result) => {
    const write = vi.fn();
    const serviceSaved =
      result === "reject" ? Promise.reject(new Error("failed")) : Promise.resolve(false);
    expect(await completeWelcome({ write }, { skipped: false, language: "ja", serviceSaved })).toBe(
      false,
    );
    expect(write).not.toHaveBeenCalled();
  });

  it("设置写入失败保留未完成，重试可成功", async () => {
    const state = { onboardingCompleted: false };
    let fail = true;
    const write = async (patch: Partial<StoredSettings>) => {
      if (fail) throw new Error("storage failed");
      Object.assign(state, patch);
    };
    expect(await completeWelcome({ write }, { skipped: false, language: "ja" })).toBe(false);
    expect(state.onboardingCompleted).toBe(false);
    fail = false;
    expect(await completeWelcome({ write }, { skipped: false, language: "ja" })).toBe(true);
    expect(state.onboardingCompleted).toBe(true);
  });

  it("连接入口在语言保存落定前不能打开服务草稿", async () => {
    const saved = Promise.withResolvers<void>();
    const state: Partial<StoredSettings> = {};
    const done = saveWelcomeLanguage(
      {
        write: async (patch) => {
          await saved.promise;
          Object.assign(state, patch);
        },
      },
      "ja",
    );
    expect(state.myLanguage).toBeUndefined();
    saved.resolve();
    expect(await done).toBe(true);
    expect(state.myLanguage).toBe("ja");
    expect(state.providers).toBeUndefined();
    expect(state.onboardingCompleted).toBeUndefined();
  });

  it("连接前保存语言失败时报告失败", async () => {
    expect(
      await saveWelcomeLanguage(
        {
          write: async () => {
            throw new Error("storage");
          },
        },
        "ja",
      ),
    ).toBe(false);
  });
});
