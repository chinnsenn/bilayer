// [INPUT]: 引导页组件、站点访问桥与模拟浏览器权限。
// [OUTPUT]: 覆盖语言优先引导、平级站点列表与批量授权范围。
// [POS]: 欢迎页交互测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import * as Vue from "vue";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import * as aboutModel from "../settings/about/aboutModel";
import * as preview from "../settings/groups/subtitlePreview";
import * as locales from "../../../extension/src/localeRegistry";
import { onSettingsChanged } from "../lib/storage";
import { useSiteAccess } from "../settings/useSiteAccess";
import * as settingsBridge from "../settings/settingsBridge";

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
  writeSettings?: (update: unknown) => Promise<void>;
  changeLanguage?: (value: string) => Promise<void>;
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
    hasSiteAccess: harness.hasSiteAccess ?? (() => Promise.resolve(true)),
    requestSiteAccess: harness.requestSiteAccess ?? (() => Promise.resolve(true)),
    readWelcomeLanguage: harness.readWelcomeLanguage ?? (() => Promise.resolve("zh-Hans")),
  };

  const load = (id: string): unknown => {
    if (id === "vue") return Vue;
    if (id === "i18next-vue") {
      return {
        useTranslation: () => ({
          t: (key: string, options?: Record<string, unknown>) => {
            if (key === "welcomeProgress") return `Step ${String(options?.p1)} of 2`;
            if (key === "welcomeAllowSite") return `Allow ${String(options?.p1)}`;
            return key;
          },
          i18next: { language: "zh_CN" },
        }),
      };
    }
    if (id.endsWith("/i18n")) return { translator: { preference: "auto", changeLanguage: harness.changeLanguage ?? vi.fn() } };
    if (id.endsWith("/localeRegistry")) return locales;
    if (id.endsWith("/aboutModel")) return aboutModel;
    if (id.endsWith("/subtitlePreview")) return preview;
    if (id === "./environment") return mockEnv;
    if (id === "../settings/useSiteAccess") return { useSiteAccess };
    if (id === "../settings/settingsBridge") return settingsBridge;
    if (id === "./exit") return { returnToSettings: harness.returnToSettings ?? vi.fn() };
    if (id.includes("completion")) {
      return {
        completeWelcome: harness.completeWelcome ?? vi.fn().mockResolvedValue(true),
        saveWelcomeLanguage: harness.saveWelcomeLanguage ?? vi.fn().mockResolvedValue(true),
        welcomeLanguage: () => "zh-Hans",
      };
    }
    if (id.includes("settingsDefaults")) {
      return { TARGET_LANGUAGE_CODES: ["zh-Hans", "en", "ja"] };
    }
    if (id.includes("languages")) {
      return { languageLabelKey: (k: string) => k };
    }
    if (id.includes("storage")) {
      return { writeSettings: harness.writeSettings ?? vi.fn(), onSettingsChanged };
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

async function goToSites(root: Host) {
  press(byText(root, "button", "commonContinue")!);
  await flush();
}

function selects(root: Host) {
  return descendants(root).filter((node) => node.tag === "select");
}

async function choose(node: Host, value: string) {
  (node.props.onChange as (value: string) => void)(value);
  await flush();
}

describe("欢迎页语言与站点", () => {
  it.each(["Safari", "Firefox", "Chrome", "Edg"])("%s 先选语言，下一步显示全部站点并聚焦标题", async (userAgent) => {
    vi.stubGlobal("navigator", { userAgent, language: "ja-JP" });
    const hasSiteAccess = vi.fn(async () => true);
    const { app, root } = await mount({ hasSiteAccess });
    expect(headerText(root)).toContain("Step 1 of 2");
    expect(selects(root).map((s) => s.props.value)).toEqual(["auto", "zh-Hans"]);
    expect(hasSiteAccess).not.toHaveBeenCalled();
    await goToSites(root);
    expect(headerText(root)).toContain("Step 2 of 2");
    const lists = descendants(root).filter((node) => String(node.props.class).includes("permission-list"));
    expect(lists).toHaveLength(1);
    expect(descendants(lists[0]!).filter((node) => node.tag === "b").map(nodeText))
      .toEqual(["Netflix", "YouTube", "Bilibili", "TED", "Vimeo"]);
    expect(nodeText(root)).toContain("welcomeAiIntro");
    expect(byText(root, "button", "welcomeAllowAllSites")).toBeDefined();
    expect(byText(root, "h1", "welcomeAccessTitle")?.focused).toBe(true);
    press(byText(root, "button", "commonBack")!);
    await flush();
    expect(byText(root, "h1", "welcomeHeadline")?.focused).toBe(true);
    app.unmount();
  });

  it("界面语言即时单独保存，字幕样本与返回后的选择互相独立", async () => {
    const writeSettings = vi.fn();
    const changeLanguage = vi.fn();
    const { app, root, mocks } = await mount({ writeSettings, changeLanguage });
    const [ui, subtitle] = selects(root);
    await choose(ui, "ja");
    expect(writeSettings).toHaveBeenCalledWith({ uiLanguage: "ja" });
    expect(changeLanguage).toHaveBeenCalledWith("ja");
    expect(subtitle.props.value).toBe("zh-Hans");
    expect(nodeText(root)).toContain("火车六点半出发。");
    await choose(subtitle, "en");
    expect(writeSettings).toHaveBeenCalledOnce();
    expect(nodeText(root)).not.toContain("火车六点半出发。");
    await goToSites(root);
    press(byText(root, "button", "commonBack")!);
    await flush();
    expect(selects(root).map((s) => s.props.value)).toEqual(["ja", "en"]);
    await goToSites(root);
    press(byText(root, "button", "welcomeLater")!);
    await flush();
    expect(mocks.completeWelcome).toHaveBeenCalledWith(expect.anything(), { language: "en", skipped: true });
    app.unmount();
  });

  it("界面语言写入失败保留原显示，允许重试", async () => {
    const writeSettings = vi.fn().mockRejectedValueOnce(new Error("failed")).mockResolvedValueOnce(undefined);
    const changeLanguage = vi.fn();
    const { app, root } = await mount({ writeSettings, changeLanguage });
    await choose(selects(root)[0], "ja");
    expect(changeLanguage).not.toHaveBeenCalled();
    expect(selects(root)[0].props.value).toBe("auto");
    expect(nodeText(root)).toContain("commonActionFailed");
    await choose(selects(root)[0], "ja");
    expect(selects(root)[0].props.value).toBe("ja");
    expect(nodeText(root)).not.toContain("commonActionFailed");
    app.unmount();
  });

  it("语言读取中只显示品牌和加载状态，失败后可重试", async () => {
    const { promise, reject } = Promise.withResolvers<string>();
    const readWelcomeLanguage = vi.fn().mockReturnValueOnce(promise).mockResolvedValue("ja");
    const { app, root } = await mount({ readWelcomeLanguage });
    expect(nodeText(root)).toContain("commonLoading");
    expect(nodeText(root)).not.toContain("welcomeHeadline");
    expect(headerText(root)).toBe("Bilayer");
    reject(new Error("read failed"));
    await flush();
    press(byText(root, "button", "popupRetry")!);
    await flush();
    expect(selects(root)[1].props.value).toBe("ja");
    app.unmount();
  });

  it("权限读取失败仍展示全部站点，可以重读或直接完成", async () => {
    const hasSiteAccess = vi.fn().mockRejectedValueOnce(new Error("failed")).mockResolvedValue(true);
    const { app, root } = await mount({ hasSiteAccess });
    await goToSites(root);
    expect(nodeText(root)).toContain("welcomeReadAccessFailed");
    expect(nodeText(root)).toContain("TED");
    expect(nodeText(root)).toContain("Netflix");
    expect(nodeText(root)).toContain("Vimeo");
    expect(byText(root, "button", "welcomeLater")?.props["data-disabled"]).toBe(false);
    press(byText(root, "button", "welcomeRereadAccess")!);
    await flush();
    expect(nodeText(root)).not.toContain("welcomeReadAccessFailed");
    expect(nodeText(root)).toContain("subtitlesSiteAllowed");
    app.unmount();
  });

  it("部分授权后逐站显示已授权与未授权，并说明各站独立", async () => {
    const hasSiteAccess = vi.fn().mockImplementation((id: string) => Promise.resolve(id === "netflix"));
    const { app, root } = await mount({ hasSiteAccess });
    await goToSites(root);
    press(byText(root, "button", "welcomeAllowAllSites")!);
    await flush();
    const text = nodeText(root);
    expect(text).toContain("subtitlesSiteAllowed");
    expect(text.split("welcomeDenied")).toHaveLength(3);
    expect(text).toContain("welcomePartialAccess");
    expect(byText(root, "button", "commonContinue")).toBeUndefined();
    expect(headerText(root)).toContain("Step 2 of 2");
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
    await goToSites(root);
    const siteButton = byText(root, "button", "Allow YouTube");
    expect(siteButton).toBeDefined();
    press(siteButton!);
    await flush();
    expect(requestSiteAccess).toHaveBeenCalledWith("youtube");
    expect(byText(root, "button", "Allow YouTube")).toBeUndefined();
    expect(byText(root, "button", "Allow Bilibili")).toBeDefined();
    expect(nodeText(root)).not.toContain("welcomeDenied");
    app.unmount();
  });

  it("一键授权所有网站会同时请求全部站点并启用可选站点，全部完成后隐藏批量按钮", async () => {
    const granted = new Set<string>();
    const sites: Record<string, boolean> = { netflix: true, youtube: true, bilibili: true };
    const requestSiteAccess = vi.fn(async (id?: string) => {
      if (!id) {
        for (const siteId of ["netflix", "youtube", "bilibili", "ted", "vimeo"]) granted.add(siteId);
      }
      return true;
    });
    const set = vi.fn(async (update: { sites: Record<string, boolean> }) => {
      Object.assign(sites, update.sites);
    });
    vi.stubGlobal("browser", {
      runtime: {
        async sendMessage() {
          return {
            ok: true,
            sites: ["netflix", "youtube", "bilibili", "ted", "vimeo"].map((siteId) => ({
              siteId,
              granted: granted.has(siteId),
              registration: !granted.has(siteId)
                ? "permission_denied"
                : siteId === "ted" || siteId === "vimeo"
                  ? (sites[siteId] ? "dynamic" : "disabled")
                  : "static",
            })),
          };
        },
      },
      storage: { local: { get: async () => ({ sites }), set } },
      permissions: { request: vi.fn(async () => true) },
    });
    const { app, root } = await mount({
      hasSiteAccess: (id) => Promise.resolve(granted.has(id)),
      requestSiteAccess,
    });
    try {
      await goToSites(root);
      press(byText(root, "button", "welcomeAllowAllSites")!);
      await vi.waitFor(() => {
        expect(nodeText(root)).not.toContain("welcomeChecking");
        expect(byText(root, "button", "welcomeAllowAllSites")).toBeUndefined();
      });
      await flush();
      expect(requestSiteAccess).toHaveBeenCalledWith(undefined);
      expect(sites.ted).toBe(true);
      expect(sites.vimeo).toBe(true);
      expect(byText(root, "button", "welcomeAllowAllSites")).toBeUndefined();
      expect(nodeText(root)).not.toContain("welcomeDenied");
    } finally { app.unmount(); }
  });

  it("授权忙态显示检查文案且按钮不可用", async () => {
    const { promise } = Promise.withResolvers<boolean>();
    const { app, root } = await mount({
      hasSiteAccess: () => Promise.resolve(false),
      requestSiteAccess: () => promise,
    });
    await goToSites(root);
    press(byText(root, "button", "welcomeAllowAllSites")!);
    await flush();
    const busy = byText(root, "button", "welcomeChecking");
    expect(nodeText(root)).not.toContain("welcomeDenied");
    expect(busy).toBeDefined();
    expect(busy!.props["data-busy"]).toBe(true);
    app.unmount();
  });
});

describe.each([
  { siteId: "ted", name: "TED", origins: ["https://www.ted.com/*"] },
  { siteId: "vimeo", name: "Vimeo", origins: ["https://vimeo.com/*", "https://www.vimeo.com/*", "https://player.vimeo.com/*"] },
])("欢迎页逐站授权 $name", ({ siteId, name, origins }) => {
  const row = (root: Host) => byText(root, "b", name)!.parent!;
  function optionalSite(initiallyGranted = false, allow = false) {
    let granted = initiallyGranted;
    let sites: Record<string, boolean> = { youtube: false };
    const request = vi.fn(async () => (granted = allow));
    const set = vi.fn(async (update: { sites: Record<string, boolean> }) => { sites = update.sites; });
    vi.stubGlobal("browser", {
      runtime: {
        async sendMessage() {
          const registration = !granted ? "permission_denied" : sites[siteId] ? "dynamic" : "disabled";
          return { ok: true, sites: [{ siteId, granted, registration }] };
        },
      },
      storage: { local: { get: async () => ({ sites }), set } },
      permissions: { request },
    });
    return { request, set };
  }

  it.each([false, true])("批量授权范围内的站点已授权 %s，仍可单独申请、拒绝和跳过", async (allowed) => {
    const { request, set } = optionalSite();
    const { app, root, mocks } = await mount({ hasSiteAccess: async () => allowed });
    try {
      await goToSites(root);
      expect(nodeText(row(root))).toContain("welcomeNeedsAccess");
      expect(request).not.toHaveBeenCalled();
      press(byText(row(root), "button", `Allow ${name}`)!);
      expect(request).toHaveBeenCalledWith({ origins });
      await flush();
      expect(nodeText(root)).toContain("welcomeDenied");
      expect(set).not.toHaveBeenCalled();
      press(byText(root, "button", "welcomeLater")!);
      await flush();
      expect(mocks.completeWelcome).toHaveBeenCalledOnce();
    } finally { app.unmount(); }
  });

  it.each([false, true])("仅在缺少许可时申请权限，已授权时无多余启用按钮（原许可 %s）", async (granted) => {
    const { request, set } = optionalSite(granted, true);
    const { app, root } = await mount({});
    await goToSites(root);
    try {
      if (!granted) {
        press(byText(row(root), "button", `Allow ${name}`)!);
        await flush();
      } else {
        await flush();
        expect(byText(row(root), "button", "subtitlesSiteEnable")).toBeUndefined();
      }
      expect(request).toHaveBeenCalledTimes(granted ? 0 : 1);
      expect(set).toHaveBeenCalledWith({ sites: { netflix: true, youtube: false, bilibili: true, [siteId]: true } });
      expect(nodeText(row(root))).toContain("subtitlesSiteAllowed");
    } finally { app.unmount(); }
  });
});

describe("欢迎页完成与服务连接", () => {
  it("语言保存失败留在当前屏并报告未保存，不离开页面", async () => {
    const saveWelcomeLanguage = vi.fn().mockResolvedValue(false);
    const { app, root, mocks } = await mount({ saveWelcomeLanguage });
    await goToSites(root);
    press(byText(root, "button", "welcomeConnect")!);
    await flush();
    expect(nodeText(root)).toContain("commonActionFailed");
    expect(nodeText(root)).toContain("welcomeAccessTitle");
    expect(mocks.saveWelcomeLanguage).toHaveBeenCalled();
    expect(mocks.returnToSettings).not.toHaveBeenCalled();
    app.unmount();
  });

  it("以后再说保存所选语言并完成欢迎，不打开服务对话框", async () => {
    const completeWelcome = vi.fn().mockResolvedValue(true);
    const { app, root, mocks } = await mount({ completeWelcome });
    await goToSites(root);
    press(byText(root, "button", "welcomeLater")!);
    await flush();
    expect(mocks.completeWelcome).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ skipped: true, language: "zh-Hans" }),
    );
    expect(mocks.returnToSettings).toHaveBeenCalled();
    expect(descendants(root).some((n) => n.props["data-dialog"] !== undefined)).toBe(false);
    app.unmount();
  });

  it("服务保存成功但完成欢迎失败时提供不重新连接的直接重试", async () => {
    const completeWelcome = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const saveWelcomeLanguage = vi.fn().mockResolvedValue(true);
    const { app, root, mocks } = await mount({ completeWelcome, saveWelcomeLanguage });
    await goToSites(root);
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

  it("关闭服务对话框后焦点回到连接按钮", async () => {
    const { app, root } = await mount({});
    await goToSites(root);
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
