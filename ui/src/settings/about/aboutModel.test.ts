// [INPUT]: 关于页模型和真实语言包。
// [OUTPUT]: 兼容版本与页面入口测试。
// [POS]: 关于页文字与运行时版本的契约。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  NOTICES_PATH,
  ONBOARDING_PATH,
  browserCompatParams,
  formatCompatSupported,
  onboardingUrl,
  openOnboarding,
  readLanguagePreference,
  thirdPartyNoticesUrl,
  readVersionLabel,
  readVersion,
  versionLabel,
} from "./aboutModel";

afterEach(() => {
  delete (globalThis as { chrome?: unknown }).chrome;
  vi.restoreAllMocks();
});

describe("versionLabel", () => {
  it("Firefox 无 version_name 时仍显示构建期完整版本名", () => {
    vi.stubEnv("BILAYER_VERSION_NAME", "0.1.0+20261101.0812.4c8a31f");
    vi.stubGlobal("chrome", { runtime: { getManifest: () => ({ version: "0.1.0" }) } });
    try { expect(readVersionLabel()).toBe("0.1.0 (0.1.0+20261101.0812.4c8a31f)"); }
    finally { vi.unstubAllEnvs(); vi.unstubAllGlobals(); }
  });
  it("version 加 version_name；相同或缺失则不重复", () => {
    expect(versionLabel({ version: "1.2.3", version_name: "1.2.3-beta" })).toBe("1.2.3 (1.2.3-beta)");
    expect(versionLabel({ version: "1.2.3", version_name: "1.2.3" })).toBe("1.2.3");
    expect(versionLabel({ version: "1.2.3" })).toBe("1.2.3");
    expect(versionLabel({})).toBeNull();
    expect(versionLabel(null)).toBeNull();
  });
});

describe("readVersion / readVersionLabel", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("manifest 的 version_name 优先，侧栏 readVersion 仍只给纯 version", () => {
    vi.stubEnv("BILAYER_VERSION_NAME", "0.1.1+env");
    vi.stubGlobal("chrome", { runtime: { getManifest: () => ({ version: "0.1.1", version_name: "0.1.1+manifest" }) } });
    expect(readVersion()).toBe("0.1.1");
    expect(readVersionLabel()).toBe("0.1.1 (0.1.1+manifest)");
  });

  it("无 manifest version_name 时回落到构建期完整名", () => {
    vi.stubEnv("BILAYER_VERSION_NAME", "0.1.1+20261103.1317.b3ea3e8");
    vi.stubGlobal("chrome", { runtime: { getManifest: () => ({ version: "0.1.1" }) } });
    expect(readVersion()).toBe("0.1.1");
    expect(readVersionLabel()).toBe("0.1.1 (0.1.1+20261103.1317.b3ea3e8)");
  });

  it("manifest 与构建期都没有 version_name 时只显示纯 version，不编造", () => {
    vi.stubGlobal("chrome", { runtime: { getManifest: () => ({ version: "0.1.1" }) } });
    expect(readVersion()).toBe("0.1.1");
    expect(readVersionLabel()).toBe("0.1.1");
  });

  it("清单读不到时两处都返回 null", () => {
    vi.stubGlobal("chrome", { runtime: { getManifest: () => { throw new Error("no manifest"); } } });
    expect(readVersion()).toBeNull();
    expect(readVersionLabel()).toBeNull();
  });
});

describe("readLanguagePreference", () => {
  it("无 localStorage 时回到 auto", () => {
    expect(readLanguagePreference()).toBe("auto");
  });
});

describe("links", () => {
  it("引导页与许可页经 runtime.getURL 取扩展根路径，openOnboarding 经后台 BILAYER_OPEN_ONBOARDING 代理（不直调 tabs.create）", () => {
    const sendMessage = vi.fn((_msg: unknown, cb: (r: unknown) => void) => cb({ ok: true }));
    const create = vi.fn();
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: { getURL: (p: string) => `ext://${p}`, sendMessage },
      tabs: { create },
    };
    expect(onboardingUrl()).toBe(`ext://${ONBOARDING_PATH}`);
    expect(thirdPartyNoticesUrl()).toBe(`ext://${NOTICES_PATH}`);
    openOnboarding();
    expect(sendMessage).toHaveBeenCalledWith({ type: "BILAYER_OPEN_ONBOARDING" }, expect.any(Function));
    expect(create).not.toHaveBeenCalled();
  });
});

describe("browser compatibility requirements", () => {


  it("browserCompatParams 返回单一常量派生的各端最低要求", () => {
    const zh = browserCompatParams("zh_CN");
    expect(zh.p1).toBe("18（macOS 13.3+）");
    expect(zh.p2).toBe("111");
    expect(zh.p3).toBe("140");

    const en = browserCompatParams("en");
    expect(en.p1).toBe("18 (macOS 13.3+)");
    expect(en.p2).toBe("111");
    expect(en.p3).toBe("140");
  });

  it("locale 模板结合 browserCompatParams 插值得到正确最低版本要求", () => {
    const zhPath = resolve(import.meta.dirname, "../../../../extension/locales/zh_CN.json");
    const enPath = resolve(import.meta.dirname, "../../../../extension/locales/en.json");
    const zhLocale = JSON.parse(readFileSync(zhPath, "utf-8"));
    const enLocale = JSON.parse(readFileSync(enPath, "utf-8"));

    expect(zhLocale.aboutCompatSupported).toBe(
      "桌面浏览器：Safari {{p1}}、Chrome / Edge {{p2}}+、Firefox {{p3}}+。",
    );
    expect(enLocale.aboutCompatSupported).toBe(
      "Desktop browsers: Safari {{p1}}, Chrome / Edge {{p2}}+, Firefox {{p3}}+.",
    );

    const zhParams = browserCompatParams("zh_CN");
    const zhRendered = zhLocale.aboutCompatSupported
      .replace("{{p1}}", zhParams.p1)
      .replace("{{p2}}", zhParams.p2)
      .replace("{{p3}}", zhParams.p3);
    expect(zhRendered).toBe(
      "桌面浏览器：Safari 18（macOS 13.3+）、Chrome / Edge 111+、Firefox 140+。",
    );

    const enParams = browserCompatParams("en");
    const enRendered = enLocale.aboutCompatSupported
      .replace("{{p1}}", enParams.p1)
      .replace("{{p2}}", enParams.p2)
      .replace("{{p3}}", enParams.p3);
    expect(enRendered).toBe("Desktop browsers: Safari 18 (macOS 13.3+), Chrome / Edge 111+, Firefox 140+.");
  });
  it("按语言格式化最低版本要求文本", () => {
    const zh = formatCompatSupported("zh_CN");
    expect(zh).toBe("桌面浏览器：Safari 18（macOS 13.3+）、Chrome / Edge 111+、Firefox 140+。");

    const en = formatCompatSupported("en");
    expect(en).toBe("Desktop browsers: Safari 18 (macOS 13.3+), Chrome / Edge 111+, Firefox 140+.");
  });
});
