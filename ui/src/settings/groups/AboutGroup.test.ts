// [INPUT]: 关于面板、语言包、WXT 配置。
// [OUTPUT]: 关于面板渲染与行为测试。
// [POS]: 核对浏览器下限与设置入口。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { createHostRenderer, compileSfc } from "../../../../tests/runtime/helpers/vueHost";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import { createInstance } from "i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as aboutModel from "../about/aboutModel";
import * as glossarySources from '../ai/glossarySources';
import type { UpdateResult } from "../about/updateCheck";
import type { GlossarySource } from "../../../../extension/src/glossary";
import { isRegisteredLocale, LOCALE_ENTRIES } from "../../../../extension/src/localeRegistry";

const setLanguage = vi.hoisted(() => vi.fn<(code: string) => boolean>());
let contextSettings: Vue.Ref<{ uiLanguage: string; aiGlossarySources?: GlossarySource[] }>;

const checkForUpdate = vi.fn<(current: string) => Promise<UpdateResult>>();
vi.mock("../../../../extension/src/i18n", async () => {
  const { isRegisteredLocale: checkRegistered } = await import("../../../../extension/src/localeRegistry");
  return { isRegisteredLocale: checkRegistered, translator: { setLanguage } };
});

let mirror: Map<string, string>;
let mirrorWrites: Array<[string, string]>;
beforeEach(() => {
  mirror = new Map();
  mirrorWrites = [];
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => mirror.get(key) ?? null,
    setItem: (key: string, value: string) => {
      mirrorWrites.push([key, value]);
      mirror.set(key, value);
    },
  });
  setLanguage.mockImplementation((code) => ["auto", "en", "zh_CN"].includes(code));
  contextSettings = Vue.ref({ uiLanguage: "auto" });
  checkForUpdate.mockResolvedValue({ status: "latest" });
});
afterEach(() => {
  vi.unstubAllGlobals();
  setLanguage.mockReset();
  checkForUpdate.mockReset();
});

class Host {
  props: Record<string, unknown> = {};
  children: Host[] = [];
  parent: Host | null = null;
  text = "";

  constructor(public tag: string) {}
}

const renderer = createHostRenderer(Host);

const pass = Vue.defineComponent({
  setup(_props, { slots }) {
    return () => Vue.h("div", slots.default?.({ control: { describedBy: undefined } }));
  },
});
/** 设置行替身：把 control 插槽渲染出来，行内控件才是被测对象。 */
const settingRowStub = Vue.defineComponent({
  props: ["label"],
  setup(props, { slots }) {
    return () => Vue.h("div", { "data-part": "row" }, [props.label ? Vue.h("span", props.label) : null, slots.control?.({ describedBy: undefined })]);
  },
});
/** 选择器替身：暴露收到的选项与选中值，并把 emit 交给用例模拟一次用户选择。 */
const selectEmits: Array<(value: string) => void> = [];
const selectStub = Vue.defineComponent({
  props: ["modelValue", "options", "ariaLabel"],
  emits: ["update:modelValue"],
  setup(props, { emit }) {
    selectEmits.push((value: string) => emit("update:modelValue", value));
    return () => Vue.h("div", {
      "data-part": "select",
      "data-value": props.modelValue,
      "data-options": JSON.stringify(props.options),
      "aria-label": props.ariaLabel,
    });
  },
});

const require = createRequire(import.meta.url);
function aboutGroup(useTranslationImpl?: () => unknown): Vue.Component {
  const filename = fileURLToPath(new URL("./AboutGroup.vue", import.meta.url));
  const code = compileSfc(filename);
  const output = { exports: {} as { default: Vue.Component } };
  const load = (id: string): unknown => {
    if (id === "vue") return Vue;
    if (id === "i18next-vue") {
      return {
        useTranslation: useTranslationImpl ?? (() => ({
          t: (key: string) => key,
          i18next: { language: "zh_CN" },
        })),
      };
    }
    if (id === "../../../../extension/src/i18n") {
      return { isRegisteredLocale, translator: { setLanguage } };
    }
    if (id === "../context") return { useSettingsContext: () => ({ store: { settings: contextSettings } }) };
    if (id === "../about/aboutModel") {
      return aboutModel;
    }
    if (id === "../about/updateCheck") return { checkForUpdate };
    if (id === '../ai/glossarySources' || id === './glossarySources') return glossarySources;
    if (id === '../../assets/tmdb-logo.svg?url') return { __esModule: true, default: 'fixture://tmdb-logo.svg' };
    if (id.endsWith('GlossaryAttribution.vue')) {
      const output = { exports: {} as { default: Vue.Component } };
      new Function('require', 'module', 'exports', compileSfc(new URL('../ai/GlossaryAttribution.vue', import.meta.url).pathname))(load, output, output.exports);
      return { __esModule: true, default: output.exports.default };
    }
    if (id.endsWith("BlSettingRow.vue")) {
      return { __esModule: true, default: settingRowStub };
    }
    if (id.endsWith("BlSelect.vue")) {
      return { __esModule: true, default: selectStub };
    }
    if (id.endsWith(".vue")) {
      return { __esModule: true, default: pass };
    }
    return require(id);
  };
  new Function("require", "module", "exports", code)(load, output, output.exports);
  return output.exports.default;
}

function descendants(node: Host): Host[] {
  return node.children.flatMap((child) => [child, ...descendants(child)]);
}

async function mountAbout(): Promise<{ root: Host; select: () => Host; dispose: () => void }> {
  selectEmits.length = 0;
  const app = renderer.createApp(aboutGroup());
  const root = new Host("root");
  app.mount(root);
  for (let index = 0; index < 5; index += 1) await Vue.nextTick();
  return {
    root,
    select: () => {
      const node = descendants(root).find((child) => child.props["data-part"] === "select");
      expect(node, "the about group must render the language select").toBeDefined();
      return node!;
    },
    dispose: () => app.unmount(),
  };
}

function createRealTranslation(locale: "zh_CN" | "en", overrideBundle?: Record<string, string>) {
  const zhPath = fileURLToPath(new URL("../../../../extension/locales/zh_CN.json", import.meta.url));
  const enPath = fileURLToPath(new URL("../../../../extension/locales/en.json", import.meta.url));
  const zh = JSON.parse(readFileSync(zhPath, "utf-8"));
  const en = JSON.parse(readFileSync(enPath, "utf-8"));
  if (overrideBundle) {
    if (locale === "zh_CN") {
      Object.assign(zh, overrideBundle);
    } else {
      Object.assign(en, overrideBundle);
    }
  }
  const instance = createInstance();
  void instance.init({
    lng: locale,
    resources: {
      zh_CN: { translation: zh },
      en: { translation: en },
    },
    interpolation: {
      escapeValue: false,
      prefix: "{{",
      suffix: "}}",
    },
  });
  return () => ({
    t: (key: string, options?: Record<string, unknown>) => instance.t(key, options),
    i18next: instance,
  });
}

async function mountAboutWith(useTranslationImpl?: () => unknown) {
  selectEmits.length = 0;
  const app = renderer.createApp(aboutGroup(useTranslationImpl));
  const root = new Host("root");
  app.mount(root);
  for (let index = 0; index < 5; index += 1) {
    await Vue.nextTick();
  }
  return {
    root,
    text: () => descendants(root).map((node) => node.text).join(" "),
    dispose: () => app.unmount(),
  };
}

describe('Glossary source attribution localization', () => {
  it.each(['en', 'zh_CN'] as const)('attributes enabled sources and licenses in %s', async locale => {
    contextSettings.value = { uiLanguage: locale, aiGlossarySources: ['tvmaze', 'anilist', 'tmdb'] };
    const about = await mountAboutWith(createRealTranslation(locale));
    try {
      const links = descendants(about.root).filter(node => node.tag === 'a');
      expect(links.some(node => node.props.href === 'https://www.tvmaze.com/')).toBe(true);
      expect(links.some(node => node.props.href === 'https://anilist.co/')).toBe(true);
      expect(links.some(node => node.props.href === 'https://www.themoviedb.org/')).toBe(true);
      expect(descendants(about.root).some(node => node.tag === 'img' && node.props.alt === 'TMDB')).toBe(true);
      expect(about.text()).toContain('This product uses the TMDB API but is not endorsed or certified by TMDB.');
      expect(links.some(node => node.props.href === 'https://creativecommons.org/licenses/by-sa/4.0/')).toBe(true);
      expect(links.some(node => node.props.href === 'https://www.wikidata.org/')).toBe(false);
      expect(about.text()).toContain('CC BY-SA 4.0');
      expect(about.text()).toContain(locale === 'en' ? 'Noncommercial use' : '非商用免费');
      expect(about.text()).not.toContain('aiGlossaryAnilistTerms');
    } finally { about.dispose(); }
  });
});

describe("AboutGroup language preference", () => {
  it("选项来自共享语言表，选中值取启动镜像，选择委派给 translator.setLanguage", async () => {
    // 0.8.1 i18n.test.mjs:361
    mirror.set("bilayer.uiLanguage", "zh_CN");
    contextSettings.value = { uiLanguage: "zh_CN" };
    const about = await mountAbout();
    try {
      const select = about.select();
      expect(JSON.parse(String(select.props["data-options"]))).toEqual([
        { value: "auto", label: "uiLanguageAuto" },
        ...LOCALE_ENTRIES.map((entry) => ({
          value: entry.id,
          label: entry.machineTranslated ? `${entry.autonym} (uiLanguageMachineTranslated)` : entry.autonym,
        })),
      ]);
      expect(select.props["data-value"]).toBe("zh_CN");
      expect(select.props["aria-label"]).toBe("uiLanguageAria");

      selectEmits[0]("en");
      await Vue.nextTick();
      expect(setLanguage).toHaveBeenCalledWith("en");
      expect(about.select().props["data-value"]).toBe("en");
    } finally {
      about.dispose();
    }
  });

  it("界面语言选中值跟随设置加载和导入的最新值，不依赖启动镜像", async () => {
    mirror.set("bilayer.uiLanguage", "en");
    contextSettings.value.uiLanguage = "auto";
    const about = await mountAbout();
    try {
      expect(about.select().props["data-value"]).toBe("auto");
      contextSettings.value = { uiLanguage: "zh_CN" };
      await Vue.nextTick();
      expect(about.select().props["data-value"]).toBe("zh_CN");
      contextSettings.value = { uiLanguage: "en" };
      await Vue.nextTick();
      expect(about.select().props["data-value"]).toBe("en");
    } finally {
      about.dispose();
    }
  });

  it("镜像缺失或非法时回到 auto，非法选择把控件恢复为原值", async () => {
    mirror.set("bilayer.uiLanguage", "fr");
    setLanguage.mockImplementation(() => false);
    const about = await mountAbout();
    try {
      expect(about.select().props["data-value"]).toBe("auto");
      selectEmits[0]("zh_CN");
      await Vue.nextTick();
      expect(setLanguage).toHaveBeenCalledWith("zh_CN");
      expect(about.select().props["data-value"]).toBe("auto");
    } finally {
      about.dispose();
    }
  });

  it("切换界面语言只委派 translator，不写我的语言、本片覆盖或本地镜像", async () => {
    const storageSet = vi.fn();
    vi.stubGlobal("chrome", { runtime: { getManifest: () => ({ version: "0.1.1" }) }, storage: { local: { set: storageSet } } });
    mirror.set("bilayer.uiLanguage", "zh_CN");
    contextSettings.value = { uiLanguage: "zh_CN" };
    const about = await mountAbout();
    try {
      selectEmits[0]("en");
      await Vue.nextTick();
      expect(setLanguage).toHaveBeenCalledExactlyOnceWith("en");
      expect(storageSet).not.toHaveBeenCalled();
      expect(mirrorWrites).toEqual([]);
      expect(about.select().props["data-value"]).toBe("en");
    } finally {
      about.dispose();
    }
  });

  it("重新打开欢迎页只开 onboarding 标签页，不写任何设置", async () => {
    const sendMessage = vi.fn((_message: unknown, reply: (result: unknown) => void) => reply({ ok: true }));
    const fallbackOpen = vi.fn();
    const storageSet = vi.fn();
    vi.stubGlobal("open", fallbackOpen);
    vi.stubGlobal("chrome", {
      runtime: { getManifest: () => ({ version: "0.1.1" }), getURL: (path: string) => `ext://${path}`, sendMessage },
      storage: { local: { set: storageSet } },
    });
    const view = await mountAboutWith(createRealTranslation("en"));
    try {
      const reopen = descendants(view.root).find((node) => node.props.onClick
        && descendants(node).some((child) => child.text === "Reopen welcome"));
      expect(reopen).toBeDefined();
      (reopen!.props.onClick as () => void)();
      await Vue.nextTick();
      expect(sendMessage).toHaveBeenCalledExactlyOnceWith({ type: "BILAYER_OPEN_ONBOARDING" }, expect.any(Function));
      expect(fallbackOpen).not.toHaveBeenCalled();
      expect(storageSet).not.toHaveBeenCalled();
      expect(mirrorWrites).toEqual([]);
    } finally { view.dispose(); }
  });

});

describe("AboutGroup compatibility statement (UI-06)", () => {
  it("中文真实翻译接线下显示 Safari 18、Chrome 111 与 Firefox 140 下限", async () => {
    const configPath = fileURLToPath(new URL("../../../../wxt.config.ts", import.meta.url));
    const wxtConfigText = readFileSync(configPath, "utf-8");
    const about = await mountAboutWith(createRealTranslation("zh_CN"));
    try {
      const rendered = about.text();
      expect(rendered).toContain("桌面浏览器：Safari 18（macOS 13.3+）、Chrome / Edge 111+、Firefox 140+。");
      expect(rendered).toContain("Netflix、桌面版 YouTube（/watch、/live）、Bilibili 普通 BV/av 视频、TED 演讲和 Vimeo（vimeo.com、player.vimeo.com）。");
      expect(rendered).toContain("YouTube（含增强隐私模式）和 Vimeo 的嵌入播放器仅支持平台字幕。");
      expect(rendered).toContain("直播和 Bilibili 剧集不在支持范围内。");
      expect(rendered).not.toContain("16.4");

      expect(wxtConfigText).toContain(`minimum_chrome_version: "${aboutModel.BROWSER_MIN_VERSIONS.chrome.version}"`);
      expect(wxtConfigText).toContain(`strict_min_version: "${aboutModel.BROWSER_MIN_VERSIONS.firefox.version}.0"`);
      expect(wxtConfigText).toContain(`safari${aboutModel.BROWSER_MIN_VERSIONS.safari.version}`);
      expect(wxtConfigText).toContain(`chrome${aboutModel.BROWSER_MIN_VERSIONS.chrome.version}`);
      expect(wxtConfigText).toContain(`firefox${aboutModel.BROWSER_MIN_VERSIONS.firefox.version}`);
    } finally {
      about.dispose();
    }
  });

  it("英文真实翻译接线下显示 Safari 18、Chrome 111 与 Firefox 140 下限", async () => {
    const configPath = fileURLToPath(new URL("../../../../wxt.config.ts", import.meta.url));
    const wxtConfigText = readFileSync(configPath, "utf-8");
    const about = await mountAboutWith(createRealTranslation("en"));
    try {
      const rendered = about.text();
      expect(rendered).toContain("Desktop browsers: Safari 18 (macOS 13.3+), Chrome / Edge 111+, Firefox 140+.");
      expect(rendered).not.toContain("16.4");

      expect(wxtConfigText).toContain(`minimum_chrome_version: "${aboutModel.BROWSER_MIN_VERSIONS.chrome.version}"`);
      expect(wxtConfigText).toContain(`strict_min_version: "${aboutModel.BROWSER_MIN_VERSIONS.firefox.version}.0"`);
      expect(wxtConfigText).toContain(`safari${aboutModel.BROWSER_MIN_VERSIONS.safari.version}`);
      expect(wxtConfigText).toContain(`chrome${aboutModel.BROWSER_MIN_VERSIONS.chrome.version}`);
      expect(wxtConfigText).toContain(`firefox${aboutModel.BROWSER_MIN_VERSIONS.firefox.version}`);
    } finally {
      about.dispose();
    }
  });

  it("退回旧版硬编码 16.4 locale 时组件显示旧文案，证明测试可捕获旧文案假绿", async () => {
    const legacyZh = {
      aboutCompatSupported: "桌面浏览器：Safari 16.4 及以上、Chrome 111 及以上、Firefox 140 及以上。",
    };
    const about = await mountAboutWith(createRealTranslation("zh_CN", legacyZh));
    try {
      const rendered = about.text();
      expect(rendered).toContain("Safari 16.4");
      expect(rendered).not.toContain("Safari 18");
    } finally {
      about.dispose();
    }
  });
});

describe("AboutGroup update checks", () => {
  function extensionVersion() {
    vi.stubEnv("BILAYER_VERSION_NAME", "0.1.0+20261101.0812.4c8a31f");
    vi.stubGlobal("chrome", { runtime: { getManifest: () => ({ version: "0.1.0" }) } });
  }
  afterEach(() => vi.unstubAllEnvs());

  it("checks once on mount with the plain manifest version, and rechecks on click", async () => {
    extensionVersion();
    const view = await mountAboutWith(createRealTranslation("en"));
    try {
      expect(checkForUpdate).toHaveBeenCalledExactlyOnceWith("0.1.0");
      expect(view.text()).toContain("Up to date");
      const button = descendants(view.root).find((node) => node.props.onClick && descendants(node).some((child) => child.text === "Check updates"));
      expect(button).toBeDefined();
      (button!.props.onClick as () => void)();
      await Vue.nextTick();
      expect(checkForUpdate).toHaveBeenCalledTimes(2);
      expect(checkForUpdate).toHaveBeenLastCalledWith("0.1.0", undefined, { force: true });
    } finally { view.dispose(); }
  });

  it("labels the installed build as the current version, not an available release", async () => {
    extensionVersion();
    const view = await mountAboutWith(createRealTranslation("en"));
    try {
      expect(view.text()).toContain("Current version");
      expect(view.text()).not.toContain("Available version");
    } finally { view.dispose(); }
  });

  it("renders an available release as a safe external link", async () => {
    extensionVersion();
    checkForUpdate.mockResolvedValue({ status: "available", version: "0.2.0", url: "https://github.com/chinnsenn/bilayer/releases/tag/v0.2.0" });
    const view = await mountAboutWith(createRealTranslation("en"));
    try {
      const link = descendants(view.root).find((node) => node.tag === "a" && node.props.href === "https://github.com/chinnsenn/bilayer/releases/tag/v0.2.0");
      expect(link).toBeDefined();
      expect(link!.props).toMatchObject({ target: "_blank", rel: "noopener noreferrer" });
      expect(view.text()).toContain("Version 0.2.0 available");
    } finally { view.dispose(); }
  });

  it("shows pending state and disables rechecking until the current request settles", async () => {
    extensionVersion();
    const { promise, resolve: finish } = Promise.withResolvers<UpdateResult>();
    checkForUpdate.mockReturnValue(promise);
    const view = await mountAboutWith(createRealTranslation("en"));
    try {
      expect(view.text()).toContain("Checking…");
      const button = descendants(view.root).find((node) => node.props.onClick && node.props.disabled === true);
      expect(button).toBeDefined();
      finish({ status: "unavailable" });
      await Vue.nextTick();
      await Vue.nextTick();
      expect(view.text()).toContain("Update check failed. Try again.");
      const statusEl = descendants(view.root).find((node) => String(node.props.class ?? "").includes("about-status"));
      expect(String(statusEl?.props.class ?? "")).toContain("is-error");
      expect(button!.props.disabled).toBe(false);
    } finally { view.dispose(); }
  });

  it("keeps manual retry available after a failed check and reports success", async () => {
    extensionVersion();
    checkForUpdate.mockResolvedValue({ status: "unavailable" });
    const view = await mountAboutWith(createRealTranslation("en"));
    try {
      expect(view.text()).toContain("Update check failed. Try again.");
      checkForUpdate.mockResolvedValue({ status: "latest" });
      const button = descendants(view.root).find((node) => node.props.onClick && descendants(node).some((child) => child.text === "Check updates"));
      expect(button!.props.disabled).toBe(false);
      (button!.props.onClick as () => void)();
      await Vue.nextTick();
      await Vue.nextTick();
      expect(checkForUpdate).toHaveBeenCalledTimes(2);
      expect(checkForUpdate).toHaveBeenLastCalledWith("0.1.0", undefined, { force: true });
      expect(view.text()).toContain("Up to date");
      expect(view.text()).not.toContain("Update check failed. Try again.");
    } finally { view.dispose(); }
  });

  it("reports missing version metadata honestly and never fakes an update result", async () => {
    const view = await mountAboutWith(createRealTranslation("en"));
    try {
      expect(view.text()).toContain("Version metadata unavailable");
      expect(view.text()).not.toContain("Up to date");
      expect(view.text()).not.toContain("Version 0.");
      expect(checkForUpdate).not.toHaveBeenCalled();
      const button = descendants(view.root).find((node) => node.props.onClick && descendants(node).some((child) => child.text === "Check updates"));
      expect(button!.props.disabled).toBe(true);
    } finally { view.dispose(); }
  });

  it("shows the manifest build name in the version row while comparing only the plain version", async () => {
    vi.stubEnv("BILAYER_VERSION_NAME", "");
    vi.stubGlobal("chrome", { runtime: { getManifest: () => ({ version: "0.1.1", version_name: "0.1.1+20261103.1317.b3ea3e8" }) } });
    const view = await mountAboutWith(createRealTranslation("en"));
    try {
      expect(view.text()).toContain("0.1.1 (0.1.1+20261103.1317.b3ea3e8)");
      expect(checkForUpdate).toHaveBeenCalledWith("0.1.1");
    } finally { view.dispose(); }
  });

  it("falls back to the plain version when no build name exists", async () => {
    vi.stubEnv("BILAYER_VERSION_NAME", "");
    vi.stubGlobal("chrome", { runtime: { getManifest: () => ({ version: "0.1.1" }) } });
    const view = await mountAboutWith(createRealTranslation("en"));
    try {
      expect(view.text()).toContain("0.1.1");
      expect(view.text()).not.toContain("0.1.1 (");
    } finally { view.dispose(); }
  });

});

describe("AboutGroup settings backup placement", () => {
  it("places the backup card after application information and before supported scope", () => {
    const source = readFileSync(fileURLToPath(new URL("./AboutGroup.vue", import.meta.url)), "utf8");
    const updateCheck = source.indexOf('data-about="update-check"');
    const transfer = source.indexOf("<SettingsTransferCard />");
    const supported = source.indexOf('aria-labelledby="about-supported-label"');
    expect(updateCheck).toBeGreaterThanOrEqual(0);
    expect(transfer).toBeGreaterThan(updateCheck);
    expect(supported).toBeGreaterThan(transfer);
  });

  it("converts Setext markdown underlines in third-party notices into structured headings", async () => {
    const app = renderer.createApp(aboutGroup());
    const root = new Host("root");
    const vm = app.mount(root) as unknown as {
      parseNoticePre: (raw: string) => Array<{ kind: string; text?: string }>;
    };
    try {
      const blocks = vm.parseNoticePre([
        "Library dependencies",
        "====================",
        "",
        "* mecab-ipadic",
        "",
        "mecab-ipadic-2.7.0",
        "------------------",
        "",
        "Copyright 2000 NAIST.",
      ].join("\n"));
      expect(blocks).toEqual([
        { kind: "h3", text: "Library dependencies" },
        { kind: "pre", text: "* mecab-ipadic" },
        { kind: "h4", text: "mecab-ipadic-2.7.0" },
        { kind: "pre", text: "Copyright 2000 NAIST." },
      ]);
      expect(blocks.some((block) => (block.text ?? "").includes("===="))).toBe(false);
    } finally {
      app.unmount();
    }
  });
});
