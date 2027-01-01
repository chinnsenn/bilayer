// [INPUT]: 字幕设置组件与模拟站点授权。
// [OUTPUT]: 覆盖字幕设置、平级站点列表和逐站授权、启停。
// [POS]: 字幕分组组件回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { Host, createHostRenderer, compileSfc } from "../../../../tests/runtime/helpers/vueHost";
import * as Vue from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSiteAccess } from "../useSiteAccess";
import * as siteRegistry from "../../../../extension/src/siteRegistry";
import { createDefaultSettings } from "../../../../extension/src/settingsDefaults";
import type { StoredSettings } from "../../../../extension/src/settingsTypes";
import * as aboutModel from "../about/aboutModel";
import * as groups from "../groups";
import * as languages from "../ai/languages";
import * as preview from "./subtitlePreview";

afterEach(() => vi.unstubAllGlobals());
const renderer = createHostRenderer(Host);
/* 透传插槽参数：BlSettingRow 会以 { describedBy } 调用 control 插槽 */
const pass = Vue.defineComponent({ setup(_props, { slots }) {
  return () => Vue.h("div", [...(slots.default?.() ?? []), ...(slots.badge?.() ?? []), ...(slots.control?.({}) ?? [])]);
} });
async function activate(node: Host | undefined): Promise<void> {
  const handler = node?.props.onClick;
  if (typeof handler !== "function") throw new Error("Action has no click handler");
  await (handler as () => unknown)();
}
function descendants(node: Host): Host[] {
  return node.children.flatMap((child) => [child, ...descendants(child)]);
}

type SiteAccessResult = { ok: true; sites: Record<string, { granted: boolean; registration: string }> } | { ok: false; errorCode: string };

type FirstSubtitleSnapshot = {
  tabId: number;
  siteId: string;
  status:
    | { state: "on"; lang: string; source: "human" | "asr" | "machine" }
    | { state: "off" }
    | { state: "reading" }
    | { state: "failed" };
};

const { listSites, optionalSiteSpecs } = siteRegistry;

interface Bridge {
  refresh?: () => void;
  revokeResult?: boolean;
  revoked?: string;
  access: SiteAccessResult;
  sync: SiteAccessResult;
  outcome: "granted" | "denied" | "unsupported";
  reads: number;
  syncs: number;
  requests: string[];
  selected: string[];
  firstSubtitle: FirstSubtitleSnapshot | null;
  reloadedFirstSubtitle: FirstSubtitleSnapshot | null;
  firstSubtitleReloads: number;
}
function mount(initial: Partial<StoredSettings> = {}, bridge: Partial<Bridge> = {}) {
  const settings = Vue.ref<StoredSettings>({ ...createDefaultSettings("zh-CN"), ...initial });
  const writes: Partial<StoredSettings>[] = [];
  type Update = Partial<StoredSettings> | ((latest: StoredSettings) => Partial<StoredSettings>);
  const store = { settings, apply: async (patch: Update) => {
    const update = typeof patch === "function" ? patch(settings.value) : patch;
    writes.push(structuredClone(update));
    settings.value = { ...settings.value, ...update };
    return true;
  } };
  const link: Bridge = {
    access: { ok: true, sites: {} }, sync: { ok: true, sites: {} }, outcome: "granted",
    reads: 0, syncs: 0, requests: [], selected: [],
    firstSubtitle: null, reloadedFirstSubtitle: null, firstSubtitleReloads: 0, ...bridge,
  };
  const idFor = (origins: string[]) => [...listSites(), ...optionalSiteSpecs()]
    .find((site) => site.matches[0] === origins[0])?.id ?? "unknown";
  vi.stubGlobal("browser", {
    runtime: {
      async sendMessage({ type }: { type: string }) {
        const sync = type === "BILAYER_SYNC_SITE_ACCESS";
        if (sync) link.syncs += 1;
        else link.reads += 1;
        const result = sync ? link.sync : link.access;
        if (!result.ok) return result;
        return { ok: true, sites: Object.entries(result.sites).map(([siteId, entry]) => ({ siteId, ...entry })) };
      },
    },
    permissions: {
      onAdded: {
        addListener(refresh: () => void) { link.refresh = refresh; },
        removeListener() { delete link.refresh; },
      },
      async request({ origins }: { origins: string[] }) {
        link.requests.push(idFor(origins));
        return link.outcome === "granted";
      },
      async remove({ origins }: { origins: string[] }) {
        link.revoked = idFor(origins);
        return link.revokeResult ?? true;
      },
    },
  });
  const control = Vue.defineComponent({
    props: ["modelValue", "options", "ariaLabel", "disabled"],
    emits: ["update:modelValue"],
    setup(props, { emit }) {
      return () => Vue.h("control", {
        label: props.ariaLabel, "aria-label": props.ariaLabel, value: props.modelValue, options: props.options, disabled: props.disabled,
        choose: (value: string) => emit("update:modelValue", value),
      });
    },
  });
  const actions = Vue.defineComponent({
    props: ["label"],
    setup(props, { slots }) {
      return () => Vue.h("action", {}, [...(slots.default?.() ?? []), String(props.label ?? "")]);
    },
  });
  const filename = new URL("./SubtitlesGroup.vue", import.meta.url).pathname;
  const code = compileSfc(filename);
  const output = { exports: {} as { default: Vue.Component } };
  const load = (id: string): unknown => {
    if (id === "vue") return Vue;
    if (id === "i18next-vue") return { useTranslation: () => ({ t: (key: string) => key, i18next: { language: "en" } }) };
    if (id === "../about/aboutModel") return aboutModel;
    if (id === "../context") return { useSettingsContext: () => ({ store, selectGroup: (value: string) => link.selected.push(value) }) };
    if (id === "../ai/languages") return languages;
    if (id === "../groups") return groups;
    if (id === "./subtitlePreview") return preview;
    if (id === "../useSiteAccess") return { useSiteAccess };
    if (id === "../../../../extension/src/siteRegistry") return siteRegistry;
    if (id === "../settingsBridge") return {
      readFirstSubtitleStatus: async () => link.firstSubtitle,
      reloadFirstSubtitle: async () => {
        link.firstSubtitleReloads += 1;
        return link.reloadedFirstSubtitle ?? link.firstSubtitle ?? { tabId: 1, siteId: "youtube", status: { state: "failed" } };
      },
    };
    if (id.endsWith("BlSelect.vue") || id.endsWith("BlSegmented.vue") || id.endsWith("BlSwitch.vue")) return { __esModule: true, default: control };
    if (id.endsWith("BlButton.vue")) return { __esModule: true, default: actions };
    if (id.endsWith(".vue")) return { __esModule: true, default: pass };
    throw new Error(`Unexpected SFC dependency: ${id}`);
  };
  new Function("require", "module", "exports", code)(load, output, output.exports);
  const app = renderer.createApp(output.exports.default);
  const root = new Host("root");
  app.mount(root);
  /* 受控下拉 / 分段与真实开关都以可访问名称定位；站点开关名称形如「Netflix: 开启」 */
  const find = (label: string) =>
    descendants(root).find((node) => node.tag === "control" && typeof node.props.label === "string" && (node.props.label === label || node.props.label.startsWith(`${label}: `)))
    ?? descendants(root).find((node) => {
      const name = node.props["aria-label"];
      return typeof name === "string" && (name === label || name.startsWith(`${label}: `));
    });
  const choose = async (label: string, value: string | boolean) => {
    const node = find(label);
    expect(node, label).toBeDefined();
    const select = node!.props.choose ?? node!.props["onUpdate:modelValue"];
    if (typeof select !== "function") throw new Error("Control has no selection action");
    select(value);
    await Vue.nextTick();
  };
  /* 展平整棵树的文本：状态标签与分区标题都在文本节点里 */
  const text = () => descendants(root).map((node) => node.text).join(" ");
  const paragraphs = () => descendants(root).filter((node) => node.tag === "p").map((node) => ({
    class: String(node.props.class ?? ""), lang: node.props.lang, content: node.children.map((child) => child.text).join(""),
  }));
  const flush = async () => { for (let i = 0; i < 8; i += 1) { await Vue.nextTick(); await Promise.resolve(); } };
  return { settings, writes, find, choose, text, paragraphs, flush, link, root, dispose: () => app.unmount() };
}

describe("第二字幕共享默认", () => {
  it("界面语言与字幕目标分别保存", async () => {
    const view = mount({ uiLanguage: "auto", myLanguage: "ja" });
    try {
      await view.choose("uiLanguageAria", "zh_CN");
      expect(view.writes).toEqual([{ uiLanguage: "zh_CN" }]);
      expect(view.find("subtitlesMyLanguage")?.props.value).toBe("ja");
      await view.choose("subtitlesMyLanguage", "en");
      expect(view.writes.at(-1)).toEqual({ myLanguage: "en" });
      expect(view.find("uiLanguageAria")?.props.value).toBe("zh_CN");
    } finally { view.dispose(); }
  });

  it("offers and persists four mode-only defaults", async () => {
    const view = mount();
    const modes = ["auto", "native", "ai", "off"] as const;
    try {
      expect(view.find("subtitlesSecondDefault")?.props.options).toEqual([
        { value: "auto", label: "subtitlesSecondAuto" },
        { value: "native", label: "subtitlesSecondNative" },
        { value: "ai", label: "subtitlesSecondAi" },
        { value: "off", label: "subtitlesSecondOff" },
      ]);
      for (const kind of modes) {
        await view.choose("subtitlesSecondDefault", kind);
        expect(view.writes.at(-1)).toEqual({ secondSubtitle: { kind } });
      }
    } finally { view.dispose(); }
  });

  it("keeps a persisted AI default selected as AI", () => {
    const view = mount({ secondSubtitle: { kind: "ai" } });
    try {
      expect(view.find("subtitlesSecondDefault")?.props.value).toBe("ai");
    } finally { view.dispose(); }
  });

  it("stores native-only as a mode and has no independent native-language control", async () => {
    const view = mount();
    try {
      await view.choose("subtitlesSecondDefault", "native");
      expect({
        write: view.writes.at(-1),
        hasNativeLanguageControl: Boolean(view.find("subtitlesNativeLanguage")),
      }).toEqual({
        write: { secondSubtitle: { kind: "native" } },
        hasNativeLanguageControl: false,
      });
    } finally { view.dispose(); }
  });
});

describe("站点授权的逐站状态", () => {
  const sites = (entries: Record<string, boolean>): SiteAccessResult => ({
    ok: true,
    sites: Object.fromEntries(Object.entries(entries).map(([id, granted]) => [id, { granted, registration: "static" }])),
  });

  it.each([
    { id: "ted", name: "TED" }, { id: "vimeo", name: "Vimeo" },
  ])("$name 与其他站点同列，拒绝不写入，授权后启用，撤权不影响其他站点", async ({ id, name }) => {
    const access = sites({ netflix: true, youtube: true, bilibili: true, ted: false, vimeo: false });
    const view = mount({}, { access, outcome: "denied" });
    const action = (key: string) => {
      const row = descendants(view.root).find((node) => node.tag === "div" && node.props.label === name);
      return descendants(row!).find(
        (node) => node.tag === "action" && descendants(node).some((child) => child.text === key),
      );
    };
    try {
      await view.flush();
      const names = ["Netflix", "YouTube", "Bilibili", "TED", "Vimeo"];
      const rows = descendants(view.root).filter((node) => node.tag === "div" && names.includes(String(node.props.label)));
      expect(rows.map((node) => node.props.label)).toEqual(names);
      expect(new Set(rows.map((node) => node.parent)).size).toBe(1);
      await activate(action("subtitlesSiteAllow"));
      await view.flush();
      expect(view.link.requests).toEqual([id]);
      expect(view.writes).toHaveLength(0);
      view.link.outcome = "granted";
      view.link.sync = { ok: true, sites: { [id]: { granted: true, registration: "dynamic" } } };
      await activate(action("subtitlesSiteAllow"));
      await view.flush();
      expect(view.settings.value.sites[id]).toBe(true);
      expect(action("subtitlesSiteRevoke")).toBeUndefined();
      expect(view.text().match(/subtitlesSiteAllowed/g)?.length).toBe(1);
    } finally { view.dispose(); }
  });

  it("增强隐私嵌入排在 YouTube 之后，只申请自己的域名，开关沿用 YouTube", async () => {
    const access = sites({ netflix: true, youtube: true, bilibili: true, "youtube-nocookie": false });
    const view = mount({}, { access, outcome: "denied" });
    const row = () => descendants(view.root).find((node) => node.tag === "div" && node.props.label === "subtitlesPrivacyEmbeds")!;
    const action = () => descendants(row()).find((node) => node.tag === "action");
    try {
      await view.flush();
      const labels = descendants(view.root).filter((node) => node.tag === "div" && node.parent === row().parent).map((node) => node.props.label);
      expect(labels.indexOf("subtitlesPrivacyEmbeds")).toBe(labels.indexOf("YouTube") + 1);
      expect(row().props.hint).toBe("subtitlesPrivacyEmbedsHint");
      await activate(action());
      await view.flush();
      expect(view.link.requests).toEqual(["youtube-nocookie"]);
      expect(view.link.syncs).toBe(0);
      view.link.outcome = "granted";
      view.link.sync = { ok: true, sites: { ...(access.ok ? access.sites : {}), "youtube-nocookie": { granted: true, registration: "dynamic" } } };
      await activate(action());
      await view.flush();
      expect(view.link.syncs).toBe(1);
      expect(descendants(row()).some((node) => node.text === "subtitlesSiteAllowed")).toBe(true);
      expect(descendants(row()).some((node) => node.tag === "control" || node.tag === "action")).toBe(false);
      expect(view.writes).toHaveLength(0);
    } finally { view.dispose(); }
  });

  it("停用保留许可，重新启用和注册失败重试都不重复申请权限", async () => {
    const state = (registration: string): SiteAccessResult => ({
      ok: true, sites: { ted: { granted: true, registration } },
    });
    const view = mount({ sites: { ted: true } }, { access: state("dynamic"), sync: state("disabled") });
    try {
      await view.flush();
      expect(view.text()).toContain("subtitlesSiteAllowed");
      await view.choose("TED", false);
      await view.flush();
      expect(view.settings.value.sites.ted).toBe(false);
      expect(view.text()).toContain("subtitlesSiteAllowed");
      expect(view.link.revoked).toBeUndefined();
      view.link.sync = state("unavailable");
      await view.choose("TED", true);
      await view.flush();
      expect(view.text()).toContain("subtitlesSiteUnavailable");
      expect(view.find("TED")?.props.value).toBe(true);
      view.link.sync = state("dynamic");
      await activate(descendants(view.root).find(
        (node) => node.tag === "action" && descendants(node).some((child) => child.text === "popupRetry"),
      ));
      await view.flush();
      expect(view.text()).toContain("subtitlesSiteAllowed");
      expect(view.link.requests).toEqual([]);
    } finally { view.dispose(); }
  });

  it("设置页不单独渲染撤销按钮，外部撤销权限后自动刷新为待授权并隐藏开关", async () => {
    const access: SiteAccessResult = { ok: true, sites: { ted: { granted: true, registration: "dynamic" } } };
    const view = mount({ sites: { ted: true } }, { access, sync: access });
    try {
      await view.flush();
      expect(descendants(view.root).find(
        (node) => node.tag === "action" && descendants(node).some((child) => child.text === "subtitlesSiteRevoke"),
      )).toBeUndefined();
      expect(view.text()).toContain("subtitlesSiteAllowed");
      expect(view.find("TED")).toBeDefined();
      view.link.access = sites({ ted: false });
      view.link.refresh!();
      await view.flush();
      expect(view.text()).toContain("subtitlesSiteAllow");
      expect(view.find("TED")).toBeUndefined();
    } finally { view.dispose(); }
    expect(view.link.refresh).toBeUndefined();
  });

  it("已授权站点切换开关时，授权徽章保持中性已授权不变", async () => {
    const access: SiteAccessResult = {
      ok: true,
      sites: {
        netflix: { granted: true, registration: "static" },
        ted: { granted: true, registration: "dynamic" },
      },
    };
    const view = mount({ sites: { netflix: true, ted: true } }, { access, sync: access });
    try {
      await view.flush();
      expect(view.text().match(/subtitlesSiteAllowed/g)?.length).toBe(2);
      await view.choose("Netflix", false);
      await view.choose("TED", false);
      await view.flush();
      expect(view.text().match(/subtitlesSiteAllowed/g)?.length).toBe(2);
      expect(view.text()).not.toContain("subtitlesSiteEnabled");
      expect(view.text()).not.toContain("subtitlesSiteDisabled");
      await view.choose("Netflix", true);
      await view.choose("TED", true);
      await view.flush();
      expect(view.text().match(/subtitlesSiteAllowed/g)?.length).toBe(2);
    } finally { view.dispose(); }
  });

  it("读取回包区分已授权、缺条目的未知与未授权，未授权站点隐藏启用开关", async () => {
    const view = mount({ sites: { netflix: true, youtube: false, bilibili: true } }, { access: sites({ netflix: true, bilibili: false }) });
    try {
      await view.flush();
      expect(view.link.reads).toBe(1);
      const text = view.text();
      expect(text).toContain("subtitlesSiteAllowed");
      expect(text).toContain("subtitlesSiteUnknown");
      expect(text).toContain("subtitlesSiteDenied");
      expect(view.find("Netflix")?.props.disabled).toBeUndefined();
      expect(view.find("YouTube")).toBeUndefined();
      expect(view.find("Bilibili")).toBeUndefined();
      // 可访问名称与原型一致：站点 + 开关状态（状态另有 aria-checked）
      expect(view.find("Netflix")?.props["aria-label"]).toBe("Netflix: subtitlesSiteSwitchOn");
    } finally { view.dispose(); }
  });

  it("未授权站点不展示开关，仅提供统一授权入口", async () => {
    const view = mount({}, { access: sites({ netflix: true, youtube: false, bilibili: false }) });
    try {
      await view.flush();
      expect(view.find("Netflix")).toBeDefined();
      expect(view.find("YouTube")).toBeUndefined();
      expect(view.find("Bilibili")).toBeUndefined();
      expect(view.text().match(/subtitlesSiteAllow/g)?.length).toBeGreaterThanOrEqual(2);
    } finally { view.dispose(); }
  });

  it("读取失败时所有站点都显示读取失败，并保留授权与重新读取入口", async () => {
    const view = mount({}, { access: { ok: false, errorCode: "permission_unavailable" } });
    try {
      await view.flush();
      expect(view.text()).not.toContain("subtitlesSiteAllowed");
      expect(view.text().match(/subtitlesSiteReadFailure/g)?.length).toBe(listSites().length + 1);
      expect(view.text()).toContain("subtitlesSiteReread");
    } finally { view.dispose(); }
  });

  it("未获许可时复核当前权限，不触发主动同步", async () => {
    const view = mount({}, { access: sites({ netflix: false, youtube: true, bilibili: true }), outcome: "denied" });
    try {
      await view.flush();
      const netflix = descendants(view.root).find(
        (node) => node.tag === "action" && descendants(node).some((child) => child.text.includes("subtitlesSiteAllow")),
      )!;
      await activate(netflix);
      await view.flush();
      expect(view.link.requests).toEqual(["netflix"]);
      expect(view.link.syncs).toBe(0);
      expect(view.text()).toContain("subtitlesSiteDenied");
      expect(view.find("Netflix")).toBeUndefined();
    } finally { view.dispose(); }
  });

  it("授权成功后按后台重读结果刷新为已授权", async () => {
    const view = mount({}, {
      access: sites({ netflix: false, youtube: true, bilibili: true }),
      sync: sites({ netflix: true, youtube: true, bilibili: true }),
    });
    try {
      await view.flush();
      const netflix = descendants(view.root).find(
        (node) => node.tag === "action" && descendants(node).some((child) => child.text.includes("subtitlesSiteAllow")),
      )!;
      await activate(netflix);
      await view.flush();
      expect(view.link.syncs).toBe(1);
      expect(view.text().match(/subtitlesSiteAllowed/g)?.length).toBe(3);
      expect(view.find("Netflix")?.props.disabled).toBeUndefined();
    } finally { view.dispose(); }
  });
});

describe("字幕画板与 AI 入口", () => {
  it("第二字幕在上时画板先第一行后第二行，只显示译文时只剩第二行", async () => {
    const view = mount({ myLanguage: "ja", firstSubtitleOnTop: false });
    try {
      const lines = view.paragraphs().filter((entry) => entry.class.includes("bl2-subtitle"));
      expect(lines.map((entry) => entry.class)).toEqual(["bl2-subtitle-lower", "bl2-subtitle-upper"]);
      expect(lines[0].lang).toBe("ja");
      await view.choose("subtitlesTranslationOnly", "true");
      const only = view.paragraphs().filter((entry) => entry.class.includes("bl2-subtitle"));
      expect(only.map((entry) => entry.class)).toEqual(["bl2-subtitle-lower"]);
    } finally { view.dispose(); }
  });

  it("默认预览保持真正双语，开启日语注音后渲染真实 ruby 读音", async () => {
    const view = mount({ myLanguage: "zh-Hans", aiJapaneseRuby: false });
    try {
      const lines = view.paragraphs().filter((entry) => entry.class.includes("bl2-subtitle"));
      expect(lines.map((entry) => entry.lang)).toEqual(["ja", "zh-Hans"]);
      expect(descendants(view.root).filter((node) => node.tag === "ruby")).toHaveLength(0);

      await view.choose("subtitlesRubyRow", true);
      const rubies = descendants(view.root).filter((node) => node.tag === "ruby");
      const readings = descendants(view.root).filter((node) => node.tag === "rt");
      expect(rubies.length).toBeGreaterThan(0);
      expect(readings.length).toBe(rubies.length);
    } finally { view.dispose(); }
  });

  it("第二字幕关闭时禁用显示顺序分段并在仅译文空预览时显示空状态说明", async () => {
    const view = mount({ secondSubtitle: { kind: "off" }, translationOnly: true });
    try {
      await view.flush();
      expect(view.find("subtitlesOrder")?.props.disabled).toBe(true);
      expect(view.paragraphs().filter((entry) => entry.class.includes("bl2-subtitle"))).toHaveLength(0);
      expect(view.text()).toContain("subtitlesPreviewEmpty");
      expect(view.text()).toContain("subtitlesOffTranslationOnlyHint");
      await view.choose("subtitlesTranslationOnly", false);
      const lines = view.paragraphs().filter((entry) => entry.class.includes("bl2-subtitle"));
      expect(lines).toHaveLength(1);
      expect(lines[0]?.class).toBe("bl2-subtitle-upper");
      expect(view.text()).not.toContain("subtitlesPreviewEmpty");
      expect(view.text()).not.toContain("subtitlesOffTranslationOnlyHint");
    } finally { view.dispose(); }
  });

  it("AI 入口把当前组切换到 AI 翻译组且保持浮起卡片层级", async () => {
    const view = mount();
    try {
      const link = descendants(view.root).find(
        (node) => (node.tag === "button" || node.tag === "action") && String(node.props.class).includes("ai-link"),
      );
      expect(link, "ai-link").toBeDefined();
      expect(String(link?.props.class)).not.toContain("bl2-well");
      await activate(link);
      expect(view.link.selected).toEqual(["ai"]);
    } finally { view.dispose(); }
  });
});

describe("AI 目标覆盖芯片与第一字幕只读四态", () => {
  it("AI 分组入口显示跟随语言或显式覆盖", () => {
    const inherited = mount({ myLanguage: "zh-Hans", aiTargetLanguage: "inherit" });
    try {
      expect(inherited.text()).toContain("aiTargetLanguageInheritOption");
      expect(inherited.text()).not.toContain("aiTargetLanguageChip");
    } finally { inherited.dispose(); }

    const overridden = mount({ myLanguage: "zh-Hans", aiTargetLanguage: "en" });
    try {
      expect(overridden.text()).toContain("aiTargetLanguageChip");
    } finally { overridden.dispose(); }
  });

  it.each([
    [{ state: "on" as const, lang: "ja", source: "human" as const }, "subtitlesFirstSubtitleOn"],
    [{ state: "off" as const }, "subtitlesFirstSubtitleOff"],
    [{ state: "reading" as const }, "subtitlesFirstSubtitleReading"],
    [{ state: "failed" as const }, "subtitlesFirstSubtitleFailed"],
  ])("存在来源播放页时显示第一字幕四态: %j", async (status, expectedKey) => {
    const view = mount({}, {
      firstSubtitle: { tabId: 7, siteId: "youtube", status },
      reloadedFirstSubtitle: { tabId: 7, siteId: "youtube", status: { state: "on", lang: "ja", source: "human" } },
    });
    try {
      await view.flush();
      expect(view.text()).toContain("subtitlesFirstSubtitle");
      expect(view.text()).toContain(expectedKey);
      if (status.state === "failed") {
        const retry = descendants(view.root).find(
          (node) => node.tag === "action" && descendants(node).some((child) => child.text.includes("subtitlesFirstSubtitleFailed")),
        );
        expect(retry, "failed retry button").toBeDefined();
        await activate(retry);
        await view.flush();
        expect(view.link.firstSubtitleReloads).toBe(1);
        expect(view.text()).toContain("subtitlesFirstSubtitleOn");
      }
    } finally { view.dispose(); }
  });

  it("独立设置页无播放来源时不渲染第一字幕状态行", async () => {
    const view = mount({}, { firstSubtitle: null });
    try {
      await view.flush();
      expect(view.text()).not.toContain("subtitlesFirstSubtitleOn");
      expect(view.text()).not.toContain("subtitlesFirstSubtitleOff");
      expect(view.text()).not.toContain("subtitlesFirstSubtitleReading");
      expect(view.text()).not.toContain("subtitlesFirstSubtitleFailed");
    } finally { view.dispose(); }
  });
});
