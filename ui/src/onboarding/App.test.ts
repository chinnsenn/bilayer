// [INPUT]: 引导页组件、站点访问桥与模拟浏览器权限。
// [OUTPUT]: 覆盖内置站点引导、可选站点授权和语言设置。
// [POS]: 欢迎页交互测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import * as Vue from "vue";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { useSiteAccess } from "../settings/useSiteAccess";

class Host {
  props: Record<string, unknown> = {};
  focused = false;
  focus(options?: unknown): void { this.focused = true; this.props.focusOptions = options; }
  children: Host[] = [];
  parent: Host | null = null;
  text = "";

  constructor(public tag: string) {}
}

const renderer = Vue.createRenderer<Host, Host>({
  createElement: (tag) => new Host(tag),
  createText: (text) => Object.assign(new Host("#text"), { text }),
  createComment: () => new Host("#comment"),
  setText: (node, text) => {
    node.text = text;
  },
  setElementText: (node, text) => {
    node.text = text;
  },
  insert: (child, parent, anchor) => {
    child.parent = parent;
    const index = anchor ? parent.children.indexOf(anchor) : -1;
    if (index >= 0) {
      parent.children.splice(index, 0, child);
    } else {
      parent.children.push(child);
    }
  },
  remove: (child) => {
    const parent = child.parent;
    if (!parent) return;
    const index = parent.children.indexOf(child);
    if (index >= 0) parent.children.splice(index, 1);
    child.parent = null;
  },
  parentNode: (node) => node.parent,
  nextSibling: (node) => {
    const parent = node.parent;
    if (!parent) return null;
    const index = parent.children.indexOf(node);
    return index >= 0 && index < parent.children.length - 1 ? parent.children[index + 1] : null;
  },
  patchProp: (el, key, _prev, next) => {
    el.props[key] = next;
  },
});

function descendants(node: Host): Host[] {
  return node.children.flatMap((child) => [child, ...descendants(child)]);
}

function nodeText(node: Host): string {
  return (node.text + node.children.map(nodeText).join("")).trim();
}

function byText(root: Host, tag: string, text: string): Host | undefined {
  return descendants(root).find((n) => n.tag === tag && nodeText(n) === text);
}

function press(node: Host): void {
  (node.props.onClick as () => void)();
}

async function flush(): Promise<void> {
  for (let i = 0; i < 24; i += 1) await Vue.nextTick();
}

const siteRow = Vue.defineComponent({
  props: ["label", "hint"],
  setup(props, { slots }) {
    return () => Vue.h("div", [
      String(props.label), String(props.hint), ...(slots.default?.() ?? []),
      ...(slots.badge?.() ?? []), ...(slots.control?.({}) ?? []),
    ]);
  },
});

const pass = Vue.defineComponent({
  setup(_props, { slots }) {
    return () => Vue.h("div", slots.default?.());
  },
});

const selectStub = Vue.defineComponent({
  props: ["modelValue", "options", "disabled"],
  emits: ["update:modelValue"],
  setup(props, { emit }) {
    return () => Vue.h("select", {
      value: props.modelValue,
      disabled: props.disabled,
      onChange: (value: string) => emit("update:modelValue", value),
    });
  },
});

const buttonStub = Vue.defineComponent({
  props: ["variant", "busy", "disabled"],
  emits: ["click"],
  setup(props, { emit, slots }) {
    return () => Vue.h(
      "button",
      {
        "data-variant": props.variant,
        "data-disabled": props.disabled,
        "data-busy": props.busy,
        onClick: () => emit("click"),
      },
      slots.default?.(),
    );
  },
});

/* 服务对话框替身：暴露关闭动作，用来验证关闭后的归焦 */
const dialogStub = Vue.defineComponent({
  props: ["open"],
  emits: ["update:open", "saved"],
  setup(_props, { emit }) {
    return () => Vue.h("div", [
      Vue.h("button", { "data-dialog": "", onClick: () => emit("update:open", false) }, "close dialog"),
      Vue.h("button", { "data-dialog-saved": "", onClick: () => emit("saved") }, "save service"),
    ]);
  },
});

const require = createRequire(import.meta.url);

interface Harness {
  hasSiteAccess?: (id: string) => Promise<boolean>;
  needsAuthorization?: boolean;
  requestSiteAccess?: (id?: string) => Promise<boolean>;
  readWelcomeLanguage?: () => Promise<string>;
  saveWelcomeLanguage?: (storage: unknown, language: string) => Promise<boolean>;
  completeWelcome?: (storage: unknown, options: unknown) => Promise<boolean>;
  returnToSettings?: () => Promise<void>;
}

interface Harnessed {
  app: Vue.App<Host>;
  root: Host;
  mocks: {
    saveWelcomeLanguage: Mock;
    completeWelcome: Mock;
    returnToSettings: Mock;
  };
}

function buildApp(harness: Harness): Vue.Component {
  const filename = fileURLToPath(new URL("./App.vue", import.meta.url));
  const { descriptor } = parse(readFileSync(filename, "utf8"), { filename });
  const compiled = compileScript(descriptor, { id: filename, inlineTemplate: true });
  const code = ts.transpileModule(compiled.content, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const output = { exports: {} as { default: Vue.Component } };
  const mockEnv = {
    SITES: [
      { id: "netflix", name: "Netflix" },
      { id: "youtube", name: "YouTube" },
      { id: "bilibili", name: "Bilibili" },
    ],
    needsAuthorization: () => harness.needsAuthorization ?? true,
    hasSiteAccess: harness.hasSiteAccess ?? (() => Promise.resolve(true)),
    requestSiteAccess: harness.requestSiteAccess ?? (() => Promise.resolve(true)),
    readWelcomeLanguage: harness.readWelcomeLanguage ?? (() => Promise.resolve("zh_CN")),
  };

  const load = (id: string): unknown => {
    if (id === "vue") return Vue;
    if (id === "i18next-vue") {
      return {
        useTranslation: () => ({
          t: (key: string, options?: Record<string, unknown>) => key === "welcomeProgress"
            ? `Step ${String(options?.p1)} of 2`
            : key,
          i18next: { language: "zh_CN" },
        }),
      };
    }
    if (id === "./environment") return mockEnv;
    if (id === "../settings/useSiteAccess") return { useSiteAccess };
    if (id === "./exit") return { returnToSettings: harness.returnToSettings ?? vi.fn() };
    if (id.includes("completion")) {
      return {
        completeWelcome: harness.completeWelcome ?? vi.fn().mockResolvedValue(true),
        saveWelcomeLanguage: harness.saveWelcomeLanguage ?? vi.fn().mockResolvedValue(true),
        welcomeLanguage: () => "zh_CN",
      };
    }
    if (id.includes("settingsDefaults")) {
      return { TARGET_LANGUAGE_CODES: ["zh", "en", "ja"] };
    }
    if (id.includes("languages")) {
      return { languageLabelKey: (k: string) => k };
    }
    if (id.includes("storage")) {
      return { writeSettings: vi.fn() };
    }
    if (id.endsWith("ServiceDialog.vue")) {
      return { __esModule: true, default: dialogStub };
    }
    if (id.endsWith("BlSelect.vue")) {
      return { __esModule: true, default: selectStub };
    }
    if (id.endsWith("BlButton.vue")) {
      return { __esModule: true, default: buttonStub };
    }
    if (id.endsWith("BlSettingRow.vue") || id.endsWith("BlDisclosure.vue")) {
      return { __esModule: true, default: siteRow };
    }
    if (id.endsWith(".vue")) {
      return { __esModule: true, default: pass };
    }
    if (id.endsWith(".css")) {
      return {};
    }
    return require(id);
  };

  new Function("require", "module", "exports", code)(load, output, output.exports);
  return output.exports.default;
}

async function mount(harness: Harness): Promise<Harnessed> {
  const saveWelcomeLanguage = (harness.saveWelcomeLanguage ?? vi.fn()) as Mock;
  const completeWelcome = (harness.completeWelcome ?? vi.fn()) as Mock;
  const returnToSettings = (harness.returnToSettings ?? vi.fn()) as Mock;
  const app = renderer.createApp(buildApp({
    ...harness,
    saveWelcomeLanguage: harness.saveWelcomeLanguage ?? saveWelcomeLanguage.mockResolvedValue(true),
    completeWelcome: harness.completeWelcome ?? completeWelcome.mockResolvedValue(true),
    returnToSettings: harness.returnToSettings ?? returnToSettings.mockResolvedValue(undefined),
  }));
  const root = new Host("root");
  app.mount(root);
  await flush();
  return { app, root, mocks: { saveWelcomeLanguage, completeWelcome, returnToSettings } };
}

function headerText(root: Host): string {
  return nodeText(descendants(root).find((n) => n.tag === "header")!);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("欢迎页权限屏（UI-04）", () => {
  it("全部已授权时主动作显示继续并隐藏暂时跳过，点击进入语言屏并显示 Step 2 of 2", async () => {
    const { app, root } = await mount({ hasSiteAccess: () => Promise.resolve(true) });
    expect(headerText(root)).toContain("Step 1 of 2");
    expect(byText(root, "button", "welcomeSkipForNow")).toBeUndefined();
    const primary = byText(root, "button", "commonContinue");
    expect(primary).toBeDefined();
    press(primary!);
    await flush();
    expect(headerText(root)).toContain("Step 2 of 2");
    expect(nodeText(root)).toContain("welcomeAiIntro");
    expect(descendants(root).find((node) => node.tag === "h1" && node.props.tabindex === "-1")?.focused).toBe(true);
    press(byText(root, "button", "commonBack")!);
    await flush();
    expect(headerText(root)).toContain("Step 1 of 2");
    expect(descendants(root).find((node) => node.tag === "h1" && node.props.tabindex === "-1")?.focused).toBe(true);
    app.unmount();
  });

  it("Chrome 直接进入语言屏并省略进度", async () => {
    const { app, root } = await mount({ needsAuthorization: false });
    expect(headerText(root)).toBe("Bilayer");
    expect(nodeText(root)).not.toContain("welcomeAccessTitle");
    expect(nodeText(root)).toContain("commonMyLanguage");
    app.unmount();
  });

  it("读取未完成前不渲染标题与卡片，只显示读取状态", async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const { app, root } = await mount({ hasSiteAccess: () => promise });
    expect(nodeText(root)).toContain("welcomeReadingAccess");
    expect(nodeText(root)).not.toContain("welcomeAccessTitle");
    const nodes = descendants(root);
    expect(nodes.indexOf(nodes.find((node) => node.tag === "header")!))
      .toBeLessThan(nodes.indexOf(nodes.find((node) => node.props.role === "status")!));
    resolve(true);
    await flush();
    expect(nodeText(root)).toContain("welcomeAccessTitle");
    app.unmount();
  });

  it("读取失败如实报错并可重新读取，重读成功后回到就绪", async () => {
    const hasSiteAccess = vi.fn()
      .mockRejectedValueOnce(new Error("permission failed"))
      .mockRejectedValueOnce(new Error("permission failed"))
      .mockRejectedValueOnce(new Error("permission failed"))
      .mockResolvedValue(true);
    const { app, root } = await mount({ hasSiteAccess });
    expect(nodeText(root)).toContain("welcomeReadAccessFailed");
    expect(nodeText(root)).not.toContain("welcomeAccessTitle");
    press(byText(root, "button", "welcomeRereadAccess")!);
    await flush();
    expect(nodeText(root)).toContain("welcomeAccessTitle");
    expect(nodeText(root)).not.toContain("welcomeReadAccessFailed");
    app.unmount();
  });

  it("权限屏次要动作是墨色 quiet 变体", async () => {
    const { app, root } = await mount({ hasSiteAccess: () => Promise.resolve(false) });
    expect(byText(root, "button", "welcomeSkipForNow")!.props["data-variant"]).toBe("quiet");
    app.unmount();
  });

  it("部分授权后逐站显示已授权与未授权，并说明各站独立", async () => {
    const hasSiteAccess = vi.fn().mockImplementation((id: string) => Promise.resolve(id === "netflix"));
    const { app, root } = await mount({ hasSiteAccess });
    press(byText(root, "button", "welcomeAllow")!);
    await flush();
    const text = nodeText(root);
    expect(text).toContain("subtitlesSiteAllowed");
    expect(text.split("welcomeDenied")).toHaveLength(3);
    expect(text).toContain("welcomePartialAccess");
    expect(byText(root, "button", "commonContinue")).toBeUndefined();
    expect(headerText(root)).toContain("Step 1 of 2");
    app.unmount();
  });

  it("部分授权时可单独授予尚未授权的站点", async () => {
    const granted = new Set(["netflix"]);
    const requestSiteAccess = vi.fn(async (id?: string) => {
      if (id) granted.add(id);
      return true;
    });
    const { app, root } = await mount({
      hasSiteAccess: (id) => Promise.resolve(granted.has(id)),
      requestSiteAccess,
    });
    const siteButton = descendants(root).find((node) => node.tag === "button"
      && nodeText(node) === "welcomeAllowSite"
      && node.parent !== null && nodeText(node.parent).includes("YouTube"));
    expect(siteButton).toBeDefined();
    press(siteButton!);
    await flush();
    expect(requestSiteAccess).toHaveBeenCalledWith("youtube");
    expect(descendants(root).filter((node) => node.tag === "button" && nodeText(node) === "welcomeAllowSite")).toHaveLength(1);
  });

  it("授权忙态显示检查文案且按钮不可用", async () => {
    const { promise } = Promise.withResolvers<boolean>();
    const { app, root } = await mount({
      hasSiteAccess: () => Promise.resolve(false),
      requestSiteAccess: () => promise,
    });
    press(byText(root, "button", "welcomeAllow")!);
    await flush();
    const busy = byText(root, "button", "welcomeChecking");
    expect(busy).toBeDefined();
    expect(busy!.props["data-busy"]).toBe(true);
    app.unmount();
  });
});

describe("欢迎页可选站点", () => {
  function optionalSite(initiallyGranted = false, allow = false) {
    let granted = initiallyGranted;
    let sites: Record<string, boolean> = { youtube: false };
    const request = vi.fn(async () => (granted = allow));
    const set = vi.fn(async (update: { sites: Record<string, boolean> }) => { sites = update.sites; });
    vi.stubGlobal("browser", {
      runtime: {
        async sendMessage() {
          const registration = !granted ? "permission_denied" : sites.ted ? "dynamic" : "disabled";
          return { ok: true, sites: [{ siteId: "ted", granted, registration }] };
        },
      },
      storage: { local: { get: async () => ({ sites }), set } },
      permissions: { request },
    });
    return { request, set };
  }

  it.each([false, true])("无论是否先授权内置站点（%s），可选站点都能发现、拒绝和跳过", async (needsAuthorization) => {
    const { request, set } = optionalSite();
    const { app, root, mocks } = await mount({ needsAuthorization });
    try {
      if (needsAuthorization) {
        expect(nodeText(root)).not.toContain("TED");
        press(byText(root, "button", "commonContinue")!);
        await flush();
      }
      expect(nodeText(root)).toContain("subtitlesOptionalSites · TED");
      expect(nodeText(root)).toContain("www.ted.com");
      expect(request).not.toHaveBeenCalled();
      press(byText(root, "button", "subtitlesSiteAllowEnable")!);
      expect(request).toHaveBeenCalledWith({ origins: ["https://www.ted.com/*"] });
      await flush();
      expect(nodeText(root)).toContain("subtitlesSiteDenied");
      expect(set).not.toHaveBeenCalled();
      press(byText(root, "button", "welcomeLater")!);
      await flush();
      expect(mocks.completeWelcome).toHaveBeenCalledOnce();
    } finally { app.unmount(); }
  });

  it.each([false, true])("仅在缺少许可时申请权限，确认已注册后显示启用（原许可 %s）", async (granted) => {
    const { request, set } = optionalSite(granted, true);
    const { app, root } = await mount({ needsAuthorization: false });
    try {
      press(byText(root, "button", granted ? "subtitlesSiteEnable" : "subtitlesSiteAllowEnable")!);
      await flush();
      expect(request).toHaveBeenCalledTimes(granted ? 0 : 1);
      expect(set).toHaveBeenCalledWith({ sites: { netflix: true, youtube: false, bilibili: true, ted: true } });
      expect(nodeText(root)).toContain("subtitlesSiteEnabled");
    } finally { app.unmount(); }
  });
});

describe("欢迎页语言屏", () => {
  it("语言保存失败留在当前屏并报告未保存，不离开页面", async () => {
    const saveWelcomeLanguage = vi.fn().mockResolvedValue(false);
    const { app, root, mocks } = await mount({ needsAuthorization: false, saveWelcomeLanguage });
    press(byText(root, "button", "welcomeConnect")!);
    await flush();
    expect(nodeText(root)).toContain("commonActionFailed");
    expect(nodeText(root)).toContain("commonMyLanguage");
    expect(mocks.saveWelcomeLanguage).toHaveBeenCalled();
    expect(mocks.returnToSettings).not.toHaveBeenCalled();
    app.unmount();
  });

  it("以后再说保存所选语言并完成欢迎，不打开服务对话框", async () => {
    const completeWelcome = vi.fn().mockResolvedValue(true);
    const { app, root, mocks } = await mount({ needsAuthorization: false, completeWelcome });
    press(byText(root, "button", "welcomeLater")!);
    await flush();
    expect(mocks.completeWelcome).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ skipped: true, language: "zh_CN" }),
    );
    expect(mocks.returnToSettings).toHaveBeenCalled();
    expect(descendants(root).some((n) => n.props["data-dialog"] !== undefined)).toBe(false);
    app.unmount();
  });

  it("服务保存成功但完成欢迎失败时提供不重新连接的直接重试", async () => {
    const completeWelcome = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const saveWelcomeLanguage = vi.fn().mockResolvedValue(true);
    const { app, root, mocks } = await mount({ needsAuthorization: false, completeWelcome, saveWelcomeLanguage });
    press(byText(root, "button", "welcomeConnect")!);
    await flush();
    press(descendants(root).find((node) => node.props["data-dialog-saved"] !== undefined)!);
    await flush();
    expect(nodeText(root)).toContain("welcomeServiceSavedFinishFailed");
    expect(byText(root, "button", "welcomeRetryFinish")).toBeDefined();
    press(byText(root, "button", "welcomeRetryFinish")!);
    await flush();
    expect(mocks.completeWelcome).toHaveBeenCalledTimes(2);
    expect(mocks.returnToSettings).toHaveBeenCalledTimes(1);
    expect(mocks.saveWelcomeLanguage).toHaveBeenCalledTimes(1);
    app.unmount();
  });

  it("手动修改我的语言后立即隐藏浏览器预填提示", async () => {
    const { app, root } = await mount({ needsAuthorization: false });
    expect(nodeText(root)).toContain("welcomePrefilled");
    const select = descendants(root).find((node) => node.tag === "select");
    expect(select).toBeDefined();
    (select!.props.onChange as (value: string) => void)("en");
    await flush();
    expect(nodeText(root)).not.toContain("welcomePrefilled");
    app.unmount();
  });

  it("关闭服务对话框后焦点回到连接按钮", async () => {
    const { app, root } = await mount({ needsAuthorization: false });
    expect(byText(root, "button", "welcomeLater")!.props["data-variant"]).toBe("primary");
    expect(nodeText(root)).toContain("welcomeAiOptionalNote");
    press(byText(root, "button", "welcomeConnect")!);
    await flush();
    const close = descendants(root).find((n) => n.props["data-dialog"] !== undefined);
    expect(close).toBeDefined();
    const focus = vi.fn();
    const querySelector = vi.fn(() => ({ focus }));
    vi.stubGlobal("document", { querySelector });
    press(close!);
    await flush();
    expect(querySelector).toHaveBeenCalledWith(".welcome-connect");
    expect(focus).toHaveBeenCalled();
    app.unmount();
  });
});
