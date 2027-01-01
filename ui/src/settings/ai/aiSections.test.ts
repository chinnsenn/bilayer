// [INPUT]: 依赖Vue 挂载环境和设置默认值。
// [OUTPUT]: 验证AI 设置分区交互。
// [POS]: 设置页回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { createHostRenderer, compileSfc } from "../../../../tests/runtime/helpers/vueHost";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { setImmediate } from "node:timers/promises";
import * as Vue from "vue";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { DEFAULT_TRANSLATION_PROMPT, resolveTranslationStyleGuide } from "../../../../extension/src/settingsDefaults";
import * as counts from "./counts";
import * as languages from "./languages";
import * as styleGuide from "./styleGuide";
import { styleBytes } from "./styleGuide";
import * as subtitleSourcePolicy from "../../../../extension/src/subtitleSourcePolicy";
import * as glossary from "../../../../extension/src/glossary";
import * as permissions from "../services/permissions";
import * as glossaryEditor from "./glossaryEditor";
import * as glossaryPermission from "./useGlossaryPermission";
import * as glossarySources from './glossarySources';
import * as runtime from '../../lib/runtime';
class Host {
  props: Record<string, any> = {};
  children: Host[] = [];
  parent: Host | null = null;
  text = "";
  focus() { /* 本文件不断言焦点 */ }
  querySelector(selector: string) {
    const attribute = selector.slice(1, -1);
    return descendants(this).find((node) => Object.hasOwn(node.props, attribute));
  }
  constructor(public tag: string) {
    Vue.markRaw(this);
  }
}
function descendants(node: Host): Host[] {
  return node.children.flatMap((child) => [child, ...descendants(child)]);
}
function text(node: Host): string {
  return node.text + node.children.map(text).join("");
}
const renderer = createHostRenderer(Host);

const card = Vue.defineComponent({
  setup(_props, { slots }) { return () => Vue.h("section", slots.default?.()); },
});
const row = Vue.defineComponent({
  props: ["label", "hint"],
  setup(props, { slots }) {
    return () => Vue.h("div", [
      Vue.h("span", props.label),
      slots.badge?.(),
      props.hint ? Vue.h("p", props.hint) : null,
      slots.control?.({ describedBy: "described-by" }),
    ]);
  },
});
// 与现有 appearance 交互测试一样，保留默认关闭/触发器翻转的折叠合同；不模拟 Reka 的 DOM 动画。
const collapsedDisclosure = Vue.defineComponent({
  props: ["label", "hint", "defaultOpen"],
  setup(props, { attrs, slots }) {
    const open = Vue.ref(props.defaultOpen === true);
    return () => Vue.h("section", attrs, [
      Vue.h("button", {
        type: "button", "aria-expanded": open.value,
        onClick: () => { open.value = !open.value; },
      }, [props.label, props.hint, slots.summary?.()]),
      open.value ? Vue.h("div", slots.default?.()) : null,
    ]);
  },
});
const disclosure = Vue.defineComponent({
  props: ["label", "hint", "open"], emits: ["update:open"],
  setup(props, { attrs, slots, emit }) {
    return () => Vue.h("section", attrs, [
      Vue.h("button", { onClick: () => emit("update:open", !props.open) }, [props.label, slots.summary?.()]),
      props.hint ? Vue.h("span", props.hint) : null,
      slots.default?.(),
    ]);
  },
});
const select = Vue.defineComponent({
  props: ["modelValue", "options"],
  emits: ["update:modelValue"],
  inheritAttrs: false,
  setup(props, { attrs, emit }) {
    return () => Vue.h("select", {
      ...attrs,
      value: props.modelValue,
      onChange: (event: { target: { value: string } }) => emit("update:modelValue", event.target.value),
    }, (props.options as { value: string; label: string }[]).map((option) => Vue.h("option", { value: option.value }, option.label)));
  },
});
const slider = Vue.defineComponent({
  props: ["modelValue", "min", "max", "step"],
  emits: ["update:modelValue", "valueCommit"],
  inheritAttrs: false,
  setup(props, { attrs, emit }) {
    return () => Vue.h("input", {
      ...attrs,
      type: "range",
      value: props.modelValue,
      min: props.min,
      max: props.max,
      step: props.step,
      onInput: (event: { target: { value: string } }) => emit("update:modelValue", Number(event.target.value)),
      onChange: (event: { target: { value: string } }) => emit("valueCommit", Number(event.target.value)),
    });
  },
});
const switchControl = Vue.defineComponent({
  props: ["modelValue"],
  emits: ["update:modelValue"],
  inheritAttrs: false,
  setup(props, { attrs, emit }) {
    return () => Vue.h("button", {
      ...attrs,
      role: "switch",
      "aria-checked": String(props.modelValue),
      onClick: () => emit("update:modelValue", !props.modelValue),
    });
  },
});
const textarea = Vue.defineComponent({
  props: { modelValue: { type: String, default: "" } },
  emits: ["update:modelValue"],
  inheritAttrs: false,
  setup(props, { attrs, emit }) {
    return () => Vue.h("textarea", {
      ...attrs,
      value: props.modelValue,
      onInput: (event: { target: { value: string } }) => emit("update:modelValue", event.target.value),
    });
  },
});
const credentialInput = Vue.defineComponent({
  props: ['modelValue'], emits: ['update:modelValue'],
  setup(props, { attrs, emit }) {
    return () => Vue.h('input', { ...attrs, value: props.modelValue, onInput: (value: string) => emit('update:modelValue', value) });
  },
});
const field = Vue.defineComponent({
  props: ['label', 'hint', 'error'],
  setup(props, { slots }) { return () => Vue.h('label', [props.label, props.hint, props.error, slots.default?.({ control: {} })]); },
});
const button = Vue.defineComponent({
  inheritAttrs: false,
  setup(_props, { attrs, slots }) { return () => Vue.h("button", attrs, slots.default?.()); },
});
const tag = Vue.defineComponent({
  props: ["variant"],
  setup(props, { slots }) { return () => Vue.h("span", { "data-variant": props.variant }, slots.default?.()); },
});
const INTERPOLATED_KEYS: Readonly<Record<string, (args: Record<string, string>) => string>> = {
  aiSourcePrefer: (args) => `prefer ${args.p1}`,
  aiTargetLanguageInheritOption: (args) => `inherit ${args.p1}`,
  aiTargetLanguageHintInherit: (args) => `hint inherit ${args.p1}`,
  aiTargetLanguageHintOverride: (args) => `hint override ${args.p1}`,
  aiStyleBytes: (args) => `${args.p1} / 2000 bytes`,
  aiStyleTooLong: (args) => `too long: ${args.p1}`,
  aiGlossarySourceToggle: (args) => `Use ${args.p1}`,
  aiGlossaryPermissionPartial: (args) => `aiGlossaryPermissionPartial ${args.p1}`,
  aiGlossaryAuthorizedCount: (args) => `aiGlossaryAuthorizedCount ${args.p1}`,
  aiGlossaryLibrarySummary: (args) => `aiGlossaryLibrarySummary ${args.p1} ${args.p2}`,
  aiGlossaryWorkCount: (args) => args.p1,
  glossaryEntryCount: (args) => args.p1,
  aiGlossaryPendingCount: (args) => `aiGlossaryPendingCount ${args.p1}`,
};
const i18n = {
  useTranslation: () => ({
    i18next: { language: "en" },
    t: (key: string, args: Record<string, string> = {}) => {
      const render = INTERPOLATED_KEYS[key];
      if (render) return render(args);
      return key;
    },
  }),
};
const require = createRequire(import.meta.url);
function component(path: string, modules: Record<string, unknown>): Vue.Component {
  const filename = fileURLToPath(new URL(path, import.meta.url));
  const code = compileSfc(filename);
  const output = { exports: {} as { default: Vue.Component } };
  const load = (id: string) => {
    let value: unknown;
    if (id in modules) value = modules[id];
    else if (id.endsWith(".vue")) {
      value = { default: component(new URL(id, `file://${filename}`).pathname, modules) };
    } else value = require(id);
    return value && typeof value === "object" && "default" in value ? { __esModule: true, ...value } : value;
  };
  new Function("require", "module", "exports", code)(load, output, output.exports);
  return output.exports.default;
}

let store: { settings: Vue.Ref<Record<string, unknown> | null>; providers: Vue.Ref<Record<string, unknown>[]>; apply: Mock };
let drawerAppearance = false;
const openGlossary = vi.fn();
const glossaryList = vi.fn(async () => ({ ok: true, works: [] as Array<{ pendingInferenceCount?: number; entryCount?: number }> }));
const modules: Record<string, unknown> = {
  vue: Vue,
  "i18next-vue": i18n,
  "@/components/soft/BlButton.vue": { default: button },
  "@/components/soft/BlNotice.vue": { default: Vue.defineComponent({ props: ['message'], setup(props, { slots }) { return () => Vue.h('div', [Vue.h('p', { role: 'status' }, props.message), slots.action?.()]); } }) },
  "../ai/AiGlossaryPage.vue": { default: Vue.defineComponent({ setup() { return () => null; } }) },
  "./glossaryEditor": { ...glossaryEditor, requestGlossary: glossaryList },
  "./useGlossaryPermission": glossaryPermission,
  '../../lib/runtime': runtime,
  '../../assets/tmdb-logo.svg?url': { __esModule: true, default: 'fixture://tmdb-logo.svg' },
  '@/components/soft/BlField.vue': { default: field },
  '@/components/soft/BlInput.vue': { default: credentialInput },
  '@/components/soft/BlConfirmDialog.vue': { default: Vue.defineComponent({
    props: ['open', 'title', 'confirmLabel'], emits: ['confirm'],
    setup(props, { emit }) {
      return () => props.open ? Vue.h('div', { role: 'alertdialog' }, [props.title, Vue.h('button', { onClick: () => emit('confirm') }, props.confirmLabel)]) : null;
    },
  }) },
  './glossarySources': glossarySources,
  "@/components/soft/BlCard.vue": { default: card },
  "@/components/soft/BlDisclosure.vue": { default: disclosure },
  "@/components/soft/BlSettingRow.vue": { default: row },
  "@/components/soft/BlSelect.vue": { default: select },
  "@/components/soft/BlSlider.vue": { default: slider },
  "@/components/soft/BlSwitch.vue": { default: switchControl },
  "@/components/soft/BlTag.vue": { default: tag },
  "@/components/soft/BlTextarea.vue": { default: textarea },
  "../context": { useSettingsContext: () => ({ store, drawerAppearance, openGlossary }) },
  "../GroupHeader.vue": { default: card },
  "../cache/CacheSettings.vue": { default: card },
  "../cache/useCacheStats": { useCacheStats: () => ({}) },
  "../usage/DailyUsageSummary.vue": { default: card },
  "../services/ServiceSettings.vue": { default: card },
  "../services/presets": { providerCostInfo: () => ({ kind: "none", pricingUrl: "https://modelpricing.ai/compare" }) },
  "../services/providerOps": { selectedProvider: () => null },
  "../ai/styleGuide": styleGuide,
  "../../../../extension/src/subtitleSourcePolicy": subtitleSourcePolicy,
  "../../../../extension/src/glossary": glossary,
  "../../../../extension/src/settingsDefaults": { resolveTranslationStyleGuide },
  "../services/permissions": permissions,
  "./counts": counts,
  "./languages": languages,
  "./styleGuide": styleGuide,
};
const inputSection = component("./AiInputSection.vue", modules);
const scheduleSection = component("./AiScheduleSection.vue", modules);
const styleSection = component("./AiStyleSection.vue", modules);
const glossarySection = component("./AiGlossarySection.vue", modules);
const defaultGlossaryOrigins = glossary.GLOSSARY_DEFAULT_SOURCES.flatMap((source) => glossary.GLOSSARY_SOURCE_ORIGINS[source]);
const emptyTmdbStatus = { ok: true, configured: false, authorized: false, enabled: false };
const unconfiguredTmdbRuntime = {
  sendMessage(message: { type: string; action?: string }, done?: (result: typeof emptyTmdbStatus) => void) {
    if (message.type !== 'BILAYER_TMDB_CREDENTIAL' || message.action !== 'status') {
      throw new Error(`Unexpected runtime message ${message.type}`);
    }
    if (done) { done(emptyTmdbStatus); return; }
    return Promise.resolve(emptyTmdbStatus);
  },
};
const collapsedAiGroup = component("../groups/AiGroup.vue", {
  ...modules, "@/components/soft/BlDisclosure.vue": { default: collapsedDisclosure },
});
const mounted: Vue.App[] = [];
function mount(render: () => Vue.VNode): Host {
  const root = new Host("root");
  const app = renderer.createApp({ render });
  app.mount(root);
  mounted.push(app);
  return root;
}
function byProp(root: Host, key: string, value?: unknown): Host | undefined {
  return descendants(root).find((node) => key in node.props && (value === undefined || node.props[key] === value));
}
async function flush(): Promise<void> {
  await Vue.nextTick();
  await Vue.nextTick();
}
beforeEach(() => {
  store = { settings: Vue.ref<Record<string, unknown> | null>(null), providers: Vue.ref<Record<string, unknown>[]>([]), apply: vi.fn(async () => true) };
  drawerAppearance = false;
  glossaryList.mockResolvedValue({ ok: true, works: [] });
});
afterEach(() => {
  mounted.splice(0).forEach((app) => app.unmount());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("AI source select", () => {
  it("offers follow-first plus the 13 target languages in one control", () => {
    store.settings.value = { aiSource: { kind: "first" } };
    const root = mount(() => Vue.h(inputSection));
    const control = byProp(root, "aria-label", "aiSourceLabel")!;
    expect(control.tag).toBe("select");
    expect(control.props.value).toBe("first");
    const options = descendants(control).filter((node) => node.tag === "option");
    expect(options).toHaveLength(14);
    expect(options[0].props.value).toBe("first");
    expect(options.map((option) => option.props.value).slice(1)).toEqual([
      "language:zh-Hans", "language:zh-Hant", "language:ja", "language:ko", "language:en", "language:es",
      "language:fr", "language:de", "language:it", "language:pt-BR", "language:ru", "language:ar", "language:hi",
    ]);
  });

  it("writes the chosen language and follows the first subtitle again", async () => {
    store.settings.value = { aiSource: { kind: "first" } };
    const root = mount(() => Vue.h(inputSection));
    const control = byProp(root, "aria-label", "aiSourceLabel")!;
    const change = control.props.onChange;
    change({ target: { value: "language:ko" } });
    await flush();
    expect(store.apply).toHaveBeenCalledWith({ aiSource: { kind: "language", language: "ko" } });
    change({ target: { value: "first" } });
    await flush();
    expect(store.apply).toHaveBeenCalledWith({ aiSource: { kind: "first" } });
  });

  it("offers aiTargetLanguage default inherit plus 13 languages, deduplicates hints, and shows badge only when overridden", async () => {
    store.settings.value = { myLanguage: "zh-Hans", aiTargetLanguage: "inherit", aiSource: { kind: "first" } };
    const root = mount(() => Vue.h(inputSection));
    expect(text(root)).toContain("aiInputSectionHint");
    expect(text(root)).not.toContain("aiTargetLanguageBadge");
    expect(text(root)).toContain("hint inherit langZhHans");
    const control = byProp(root, "aria-label", "aiTargetLanguage")!;
    expect(control.tag).toBe("select");
    expect(control.props.value).toBe("inherit");
    const options = descendants(control).filter((node) => node.tag === "option");
    expect(options).toHaveLength(14);
    expect(options[0].props.value).toBe("inherit");

    control.props.onChange({ target: { value: "en" } });
    await flush();
    expect(store.apply).toHaveBeenCalledWith({ aiTargetLanguage: "en" });

    store.settings.value = { myLanguage: "zh-Hans", aiTargetLanguage: "en", aiSource: { kind: "first" } };
    await flush();
    expect(text(root)).toContain("aiTargetLanguageBadge");
    expect(text(root)).toContain("hint override langEn");

    control.props.onChange({ target: { value: "inherit" } });
    await flush();
    expect(store.apply).toHaveBeenCalledWith({ aiTargetLanguage: "inherit" });
  });
});

describe("scheduling advanced", () => {
  it("binds context subtitles to a 0–4 slider and persists the committed step", async () => {
    store.settings.value = { aiContextCount: 2, aiWaitForFirstSubtitle: true };
    const root = mount(() => Vue.h(scheduleSection));
    const control = byProp(root, "aria-label", "aiContextCount")!;
    expect(control.props.min).toBe(0);
    expect(control.props.max).toBe(4);
    expect(control.props.step).toBe(1);
    expect(control.props.value).toBe(2);
    control.props.onInput({ target: { value: "4" } });
    await flush();
    expect(byProp(root, "aria-label", "aiContextCount")!.props.value).toBe(4);
    expect(store.apply).not.toHaveBeenCalled();
    control.props.onChange({ target: { value: "4" } });
    await flush();
    expect(store.apply).toHaveBeenCalledExactlyOnceWith({ aiContextCount: 4 });
  });

  it("keeps the first-subtitle wait on by default and writes the toggle", async () => {
    store.settings.value = { aiContextCount: 2, aiWaitForFirstSubtitle: true };
    const root = mount(() => Vue.h(scheduleSection));
    const toggle = descendants(root).find((node) => node.tag === "button" && node.props.role === "switch")!;
    expect(toggle.props["aria-checked"]).toBe("true");
    toggle.props.onClick();
    await flush();
    expect(store.apply).toHaveBeenCalledWith({ aiWaitForFirstSubtitle: false });
  });

  it("exposes only the context slider and the wait switch, with no free-form count input", () => {
    store.settings.value = { aiContextCount: 2, aiWaitForFirstSubtitle: true };
    const root = mount(() => Vue.h(scheduleSection));
    expect(descendants(root).filter((node) => node.tag === "input")).toHaveLength(1);
    expect(descendants(root).some((node) => node.tag === "input" && node.props.type === "number")).toBe(false);
    expect(descendants(root).filter((node) => node.props.role === "switch")).toHaveLength(1);
  });
});

describe("work glossary optional permissions", () => {
  function toggle(root: Host): Host {
    return byProp(root, "aria-label", "aiGlossaryLabel")!;
  }
  function persistUpdates(): void {
    store.apply.mockImplementation(async (update: Record<string, unknown>) => {
      Object.assign(store.settings.value!, update);
      return true;
    });
  }

  it.each([false, true])("keeps one usable glossary row visible with AI preferences collapsed (drawer=%s)", async (drawer) => {
    drawerAppearance = drawer;
    const request = vi.fn(async () => true);
    vi.stubGlobal("browser", { runtime: unconfiguredTmdbRuntime, permissions: { request } });
    store.settings.value = { aiStyleGuide: "" };
    persistUpdates();
    const root = mount(() => Vue.h(collapsedAiGroup));
    const input = buttonNamed(root, "aiSourceLabel");
    const advanced = buttonNamed(root, "aiSchedulingAdvanced");
    const control = toggle(root);
    expect(input.props["aria-expanded"]).toBe(false);
    expect(advanced.props["aria-expanded"]).toBe(false);
    expect(control.props["aria-checked"]).toBe("false");
    expect(descendants(root).filter((node) => node.props["aria-label"] === "aiGlossaryLabel")).toHaveLength(1);
    expect(control.props["aria-describedby"]).toContain("ai-glossary-disclosure");
    expect(text(byProp(root, "id", "ai-glossary-disclosure")!)).toBe("aiGlossaryPermissionSummary");
    expect(byProp(root, "id", "ai-style-guide")).toBeUndefined();
    const nodes = descendants(root);
    expect(nodes.indexOf(control)).toBeLessThan(nodes.indexOf(input));
    expect(nodes.indexOf(control)).toBeLessThan(nodes.indexOf(advanced));

    control.props.onClick();
    // 浏览器授权必须仍在同一个点击调用栈内开始，不能先等待设置写入或其它异步工作。
    expect(request).toHaveBeenCalledExactlyOnceWith({ origins: [...defaultGlossaryOrigins] });
    await setImmediate();
    await Vue.nextTick();
    expect(store.apply).toHaveBeenCalledExactlyOnceWith({ aiGlossaryEnabled: true });
    expect(toggle(root).props["aria-checked"]).toBe("true");

    advanced.props.onClick();
    await flush();
    expect(byProp(root, "id", "ai-style-guide")).toBeDefined();
    expect(descendants(root).filter((node) => node.props["aria-label"] === "aiGlossaryLabel")).toHaveLength(1);
    advanced.props.onClick();
    await flush();
    expect(byProp(root, "id", "ai-style-guide")).toBeUndefined();
    expect(toggle(root).props["aria-checked"]).toBe("true");
    expect(byProp(root, "id", "ai-glossary-disclosure")).toBeDefined();
  });

  it.each(["denied", "rejected"])("keeps the switch off when optional permissions are %s", async (outcome) => {
    const request = vi.fn(async () => {
      if (outcome === "rejected") throw new Error("permission request rejected");
      return false;
    });
    vi.stubGlobal("browser", { runtime: unconfiguredTmdbRuntime, permissions: { request } });
    store.settings.value = { aiStyleGuide: "", aiGlossaryEnabled: false };
    persistUpdates();
    const root = mount(() => Vue.h(glossarySection));
    toggle(root).props.onClick();
    await setImmediate();
    await flush();
    expect(request).toHaveBeenCalledExactlyOnceWith({ origins: [...defaultGlossaryOrigins] });
    expect(store.apply).not.toHaveBeenCalled();
    expect(store.settings.value.aiGlossaryEnabled).toBe(false);
    expect(toggle(root).props["aria-checked"]).toBe("false");
    expect(toggle(root).props.disabled).toBe(false);
    expect(text(byProp(root, "role", "alert")!)).toContain("aiGlossaryPermissionDenied");
  });

  it.each(["browser", "chrome"])("persists the grant using %s permissions and updates the mounted switch", async (runtimeName) => {
    const request = vi.fn(async () => true);
    vi.stubGlobal("browser", undefined);
    vi.stubGlobal("chrome", undefined);
    vi.stubGlobal(runtimeName, { runtime: unconfiguredTmdbRuntime, permissions: { request } });
    store.settings.value = { aiStyleGuide: "", aiGlossaryEnabled: false };
    persistUpdates();
    const root = mount(() => Vue.h(glossarySection));
    toggle(root).props.onClick();
    await setImmediate();
    await Vue.nextTick();
    expect(request).toHaveBeenCalledExactlyOnceWith({ origins: [...defaultGlossaryOrigins] });
    expect(store.apply).toHaveBeenCalledExactlyOnceWith({ aiGlossaryEnabled: true });
    expect(store.settings.value.aiGlossaryEnabled).toBe(true);
    expect(toggle(root).props["aria-checked"]).toBe("true");
    expect(toggle(root).props.disabled).toBe(false);
    expect(byProp(root, "role", "alert")).toBeUndefined();
  });

  it("keeps the enabled glossary and saved data when permission is revoked, and reauthorizes without rewriting the preference", async () => {
    let allowed = true;
    let removed: (() => void) | undefined;
    const request = vi.fn(async () => { allowed = true; return true; });
    vi.stubGlobal("browser", { runtime: unconfiguredTmdbRuntime, permissions: {
      request,
      contains: async () => allowed,
      onRemoved: { addListener: (listener: () => void) => { removed = listener; }, removeListener: vi.fn() },
      onAdded: { addListener: vi.fn(), removeListener: vi.fn() },
    } });
    store.settings.value = { aiStyleGuide: "", aiGlossaryEnabled: true };
    const root = mount(() => Vue.h(glossarySection));
    await setImmediate(); await flush();
    allowed = false; removed?.(); await setImmediate(); await flush();
    expect(text(root)).toContain("aiGlossaryPermissionRevoked");
    expect(store.settings.value.aiGlossaryEnabled).toBe(true);
    const authorize = descendants(root).find((node) => node.tag === "button" && text(node) === "glossaryReauthorize")!;
    authorize.props.onClick(); await setImmediate(); await flush();
    expect(request).toHaveBeenCalledExactlyOnceWith({ origins: [...defaultGlossaryOrigins] });
    expect(store.apply).not.toHaveBeenCalled();
    expect(text(root)).not.toContain("aiGlossaryPermissionRevoked");
  });

  it('shows retained works and pending suggestions while paused, and counts only authorized active sources', async () => {
    const request = vi.fn(async () => true);
    const allowed = ['https://query.wikidata.org/*', 'https://www.wikidata.org/*'];
    vi.stubGlobal('browser', { runtime: unconfiguredTmdbRuntime, permissions: {
      request, contains: async ({ origins }: { origins: string[] }) => origins.every((origin) => allowed.includes(origin)),
    } });
    glossaryList.mockResolvedValue({ ok: true, works: [{ pendingInferenceCount: 2, entryCount: 5 }, {}] });
    store.settings.value = { aiGlossaryEnabled: false, aiGlossarySources: ['wikidata', 'tvmaze', 'tmdb'], aiGlossaryInferenceEnabled: true };
    persistUpdates();
    const root = mount(() => Vue.h(glossarySection)); await setImmediate(); await flush();
    expect(text(root)).toContain('aiGlossaryPaused');
    expect(text(root)).toContain('aiGlossaryLibrarySummary 2 5');
    expect(text(root)).toContain('aiGlossaryPendingCount 2');
    expect(text(root)).not.toContain('aiGlossaryAuthorizedCount');
    byProp(root, 'data-glossary-manage')!.props.onClick();
    expect(openGlossary).toHaveBeenCalledTimes(1);
    const inference = byProp(root, 'aria-label', 'aiGlossaryInferenceLabel')!;
    const plot = byProp(root, 'aria-label', 'aiGlossaryPlotLabel')!;
    const paused = byProp(root, 'id', 'ai-glossary-enhancements-paused')!;
    expect(text(paused)).toBe('aiGlossaryEnhancementsPaused');
    for (const preference of [inference, plot]) {
      expect(preference.props['aria-describedby'].split(' ')).toEqual(['described-by', paused.props.id]);
    }
    expect(inference.props['aria-checked']).toBe('true');
    inference.props.onClick(); await flush();
    expect(store.apply).toHaveBeenCalledExactlyOnceWith({ aiGlossaryInferenceEnabled: false });
    expect(request).not.toHaveBeenCalled();
    store.settings.value.aiGlossaryEnabled = true; await flush();
    expect(text(root)).toContain('aiGlossaryAuthorizedCount 1');
    expect(byProp(root, 'id', 'ai-glossary-enhancements-paused')).toBeUndefined();
    for (const preference of [inference, plot]) expect(preference.props['aria-describedby']).toBe('described-by');
  });

  it('enables subtitle suggestions separately without granting public source access', async () => {
    const request = vi.fn(async () => true);
    vi.stubGlobal('browser', { runtime: unconfiguredTmdbRuntime, permissions: { request } });
    store.settings.value = { aiGlossaryEnabled: true };
    persistUpdates();
    const root = mount(() => Vue.h(glossarySection));
    const inference = byProp(root, 'aria-label', 'aiGlossaryInferenceLabel')!;
    expect(inference.props['aria-checked']).toBe('false');
    expect(text(root)).toContain('aiGlossaryInferenceHint');
    inference.props.onClick();
    await flush();
    expect(store.apply).toHaveBeenCalledExactlyOnceWith({ aiGlossaryInferenceEnabled: true });
    expect(inference.props['aria-checked']).toBe('true');
    expect(request).not.toHaveBeenCalled();
  });

  it('distinguishes credential, host access, activation, and connection checks; confirms removal', async () => {
    const url = 'https://api.themoviedb.org/*';
    const key = '123456789abcdeffedcba98765432100';
    let configured = false;
    let enabled = false;
    let permitted = false;
    let requestAccepted = false;
    let checkCount = 0;
    let lastCheck: { outcome: string; at: number } | undefined;
    const request = vi.fn(async () => { permitted = requestAccepted; return permitted; });
    store.settings.value = { aiGlossaryEnabled: true, aiGlossarySources: ['wikidata'] };
    const sendMessage = vi.fn(async (message: { action: string; key?: string }) => {
      if (message.action === 'save') { configured = true; enabled = false; }
      if (message.action === 'enable') {
        enabled = true;
        store.settings.value!.aiGlossarySources = ['wikidata', 'tmdb'];
      }
      if (message.action === 'remove') {
        configured = enabled = permitted = false;
        lastCheck = undefined;
        store.settings.value!.aiGlossarySources = ['wikidata'];
      }
      if (message.action === 'retry') lastCheck = { outcome: ++checkCount === 1 ? 'invalid_key' : 'valid', at: checkCount };
      return { ok: true, configured, enabled, authorized: permitted, lastCheck };
    });
    vi.stubGlobal('browser', { runtime: { sendMessage }, permissions: { request, contains: async ({ origins }: { origins: string[] }) => !origins.includes(url) || permitted } });
    const root = mount(() => Vue.h(glossarySection)); await setImmediate(); await flush();
    expect(text(root)).toContain('aiTmdbNeedsKey');
    buttonNamed(root, 'aiTmdbSetupAction').props.onClick(); await flush();
    const field = descendants(root).find((node) => node.tag === 'input' && node.props.autocomplete === 'off')!;
    field.props.onInput(key); await flush();
    buttonNamed(root, 'aiTmdbSaveKey').props.onClick(); await setImmediate(); await flush();
    expect(sendMessage).toHaveBeenCalledWith({ type: 'BILAYER_TMDB_CREDENTIAL', action: 'save', key });
    expect(field.props.value).toBe('');
    expect(text(root)).toContain('aiTmdbAccessNeeded');
    expect(request).not.toHaveBeenCalled();
    buttonNamed(root, 'aiTmdbAuthorizeAction').props.onClick();
    expect(request).toHaveBeenCalledExactlyOnceWith({ origins: [url] });
    await setImmediate(); await flush();
    expect(text(root)).toContain('aiTmdbPermissionDenied');
    expect(sendMessage).not.toHaveBeenCalledWith({ type: 'BILAYER_TMDB_CREDENTIAL', action: 'enable' });
    requestAccepted = true;
    buttonNamed(root, 'aiTmdbAuthorizeAction').props.onClick(); await setImmediate(); await flush();
    expect(text(root)).toContain('aiTmdbReadyToEnable');
    expect(sendMessage).not.toHaveBeenCalledWith({ type: 'BILAYER_TMDB_CREDENTIAL', action: 'enable' });
    buttonNamed(root, 'aiTmdbEnableAction').props.onClick(); await setImmediate(); await flush();
    expect(text(root)).toContain('aiTmdbEnabledUnchecked');
    expect(text(root)).toContain('aiTmdbAttribution');
    expect(checkCount).toBe(0);
    buttonNamed(root, 'aiTmdbCheckAction').props.onClick(); await setImmediate(); await flush();
    expect(text(root)).toContain('aiTmdbKeyRejected');
    buttonNamed(root, 'aiTmdbRetryAction').props.onClick(); await setImmediate(); await flush();
    expect(text(root)).toContain('aiTmdbConnectionVerified');
    buttonNamed(root, 'aiTmdbManageAction').props.onClick(); await flush();
    expect(descendants(root).find((node) => node.tag === 'input' && node.props.autocomplete === 'off')!.props.value).toBe('');
    const remove = buttonNamed(root, 'aiTmdbRemoveKey');
    remove.props.onClick({ currentTarget: remove }); await flush();
    expect(byProp(root, 'role', 'alertdialog')).toBeDefined();
    expect(sendMessage).not.toHaveBeenCalledWith({ type: 'BILAYER_TMDB_CREDENTIAL', action: 'remove' });
    buttonNamed(root, 'aiTmdbConfirmRemoveAction').props.onClick(); await setImmediate(); await flush();
    expect(text(root)).toContain('aiTmdbNeedsKey');
    expect(text(root)).not.toContain('aiTmdbConnectionVerified');
  });

  it('opts into plot background independently of inference and of host permissions', async () => {
    const request = vi.fn(async () => true);
    vi.stubGlobal('browser', { runtime: unconfiguredTmdbRuntime, permissions: { request } });
    store.settings.value = { aiGlossaryEnabled: true, aiGlossaryInferenceEnabled: true };
    persistUpdates();
    const root = mount(() => Vue.h(glossarySection));
    const plot = byProp(root, 'aria-label', 'aiGlossaryPlotLabel')!;
    expect(plot.props['aria-checked']).toBe('false');
    expect(text(root)).toContain('aiGlossaryPlotHint');
    plot.props.onClick(); await flush();
    expect(store.apply).toHaveBeenCalledExactlyOnceWith({ aiGlossaryPlotEnabled: true });
    expect(request).not.toHaveBeenCalled();
  });

  it('authorizes only a newly enabled source and retains the selection on denial', async () => {
    const request = vi.fn(async () => false);
    vi.stubGlobal('browser', { runtime: unconfiguredTmdbRuntime, permissions: { request } });
    store.settings.value = { aiGlossaryEnabled: true, aiGlossarySources: ['wikidata'] };
    persistUpdates();
    const root = mount(() => Vue.h(glossarySection));
    byProp(root, 'aria-label', 'Use glossarySourceTvmaze')!.props.onClick();
    expect(request).toHaveBeenCalledExactlyOnceWith({ origins: glossary.GLOSSARY_SOURCE_ORIGINS.tvmaze });
    await setImmediate(); await flush();
    expect(store.settings.value.aiGlossarySources).toEqual(['wikidata']);
    expect(store.apply).not.toHaveBeenCalled();
    request.mockResolvedValue(true);
    byProp(root, 'aria-label', 'Use glossarySourceTvmaze')!.props.onClick();
    await setImmediate(); await flush();
    expect(store.apply).toHaveBeenCalledWith({ aiGlossarySources: ['wikidata', 'tvmaze'] });
    byProp(root, 'aria-label', 'Use glossarySourceTvmaze')!.props.onClick();
    await flush();
    expect(request).toHaveBeenCalledTimes(2);
    expect(store.settings.value.aiGlossarySources).toEqual(['wikidata']);
  });

  it('keeps a successful grant when the permission-added event arrives before the request resolves', async () => {
    let added: (() => void) | undefined;
    let allowed = false;
    const request = vi.fn(async () => { allowed = true; added?.(); return true; });
    vi.stubGlobal('browser', { runtime: unconfiguredTmdbRuntime, permissions: { request, contains: async () => allowed,
      onAdded: { addListener: (listener: () => void) => { added = listener; }, removeListener: vi.fn() },
      onRemoved: { addListener: vi.fn(), removeListener: vi.fn() },
    } });
    store.settings.value = { aiGlossaryEnabled: false, aiGlossarySources: ['tvmaze'] };
    persistUpdates();
    const root = mount(() => Vue.h(glossarySection)); await setImmediate(); await flush();
    toggle(root).props.onClick(); await setImmediate(); await flush();
    expect(request).toHaveBeenCalledExactlyOnceWith({ origins: glossary.GLOSSARY_SOURCE_ORIGINS.tvmaze });
    expect(store.settings.value.aiGlossaryEnabled).toBe(true);
    expect(text(root)).not.toContain('aiGlossaryPermissionDenied');
  });

  it('warns about a revoked source without disabling authorized sources or local entries', async () => {
    let removed: (() => void) | undefined;
    let tvmazeAllowed = true;
    const contains = vi.fn(async ({ origins }: { origins: string[] }) => !origins.includes('https://api.tvmaze.com/*') || tvmazeAllowed);
    vi.stubGlobal('browser', { runtime: unconfiguredTmdbRuntime, permissions: { contains,
      onRemoved: { addListener: (listener: () => void) => { removed = listener; }, removeListener: vi.fn() },
      onAdded: { addListener: vi.fn(), removeListener: vi.fn() },
    } });
    store.settings.value = { aiGlossaryEnabled: true, aiGlossarySources: ['wikidata', 'tvmaze'] };
    const root = mount(() => Vue.h(glossarySection)); await setImmediate(); await flush();
    tvmazeAllowed = false; removed?.(); await setImmediate(); await flush();
    expect(text(root)).toContain('aiGlossaryPermissionPartial glossarySourceTvmaze');
    expect(text(root)).not.toContain('aiGlossaryPermissionRevoked');
    expect(store.settings.value.aiGlossaryEnabled).toBe(true);
    expect(store.apply).not.toHaveBeenCalled();
  });

  it("turns the glossary off without requesting optional permissions", async () => {
    const request = vi.fn(async () => true);
    vi.stubGlobal("browser", { runtime: unconfiguredTmdbRuntime, permissions: { request } });
    store.settings.value = { aiStyleGuide: "", aiGlossaryEnabled: true };
    persistUpdates();
    const root = mount(() => Vue.h(glossarySection));
    toggle(root).props.onClick();
    await flush();
    expect(request).not.toHaveBeenCalled();
    expect(store.apply).toHaveBeenCalledExactlyOnceWith({ aiGlossaryEnabled: false });
    expect(store.settings.value.aiGlossaryEnabled).toBe(false);
    expect(toggle(root).props["aria-checked"]).toBe("false");
    expect(byProp(root, "role", "alert")).toBeUndefined();
  });
});

describe("translation style prompt", () => {
  function editor(root: Host): Host {
    return byProp(root, "id", "ai-style-guide")!;
  }

  it("shows the effective default text and its UTF-8 byte count while storage is empty", () => {
    store.settings.value = { aiStyleGuide: "" };
    const root = mount(() => Vue.h(styleSection));
    expect(editor(root).props.value).toBe(DEFAULT_TRANSLATION_PROMPT);
    expect(text(root)).toContain(`${styleBytes(DEFAULT_TRANSLATION_PROMPT)} / 2000 bytes`);
  });

  it("saves a custom prompt on blur and restores the default", async () => {
    store.settings.value = { aiStyleGuide: "" };
    const root = mount(() => Vue.h(styleSection));
    editor(root).props.onInput({ target: { value: "更口语一点" } });
    await flush();
    editor(root).props.onBlur();
    await flush();
    expect(store.apply).toHaveBeenCalledWith({ aiStyleGuide: "更口语一点" });
    buttonNamed(root, "aiStyleRestore").props.onClick();
    await flush();
    expect(store.apply).toHaveBeenLastCalledWith({ aiStyleGuide: "" });
    expect(editor(root).props.value).toBe(DEFAULT_TRANSLATION_PROMPT);
  });

  it("restores the displayed default after the user clears the editor", async () => {
    store.settings.value = { aiStyleGuide: "" };
    const root = mount(() => Vue.h(styleSection));
    editor(root).props.onInput({ target: { value: "   " } });
    await flush();
    editor(root).props.onBlur();
    await flush();
    expect(store.apply).not.toHaveBeenCalled();
    expect(editor(root).props.value).toBe(DEFAULT_TRANSLATION_PROMPT);
  });

  it("commits an unblurred prompt before Escape closes the drawer", async () => {
    store.settings.value = { aiStyleGuide: "" };
    const root = mount(() => Vue.h(styleSection));
    editor(root).props.onInput({ target: { value: "Escape-save me" } });
    await flush();
    const section = byProp(root, "class", "ai-disclosure ai-prompt")!;
    (section.props.onKeydown as (event: { key: string; preventDefault(): void; stopPropagation(): void }) => void)({
      key: "Escape", preventDefault() {}, stopPropagation() {},
    });
    await flush();
    expect(store.apply).toHaveBeenCalledWith({ aiStyleGuide: "Escape-save me" });
  });
  it("rejects 2001 bytes of Chinese text in place and writes nothing", async () => {
    store.settings.value = { aiStyleGuide: "" };
    const root = mount(() => Vue.h(styleSection));
    editor(root).props.onInput({ target: { value: "字".repeat(667) } });
    await flush();
    editor(root).props.onBlur();
    await flush();
    expect(store.apply).not.toHaveBeenCalled();
    expect(text(root)).toContain("too long: 2000");
    expect(text(root)).toContain("2001 / 2000 bytes");
    const section = byProp(root, "class", "ai-disclosure ai-prompt")!;
    let prevented = false;
    (section.props.onKeydown as (event: { key: string; preventDefault(): void; stopPropagation(): void }) => void)({
      key: "Escape", preventDefault: () => { prevented = true; }, stopPropagation() {},
    });
    expect(prevented).toBe(true);
    expect(store.apply).not.toHaveBeenCalled();
  });

  it("hides source tags while paused and shows them when enabled", async () => {
    store.settings.value = { aiGlossaryEnabled: false, aiStyleGuide: "" };
    let root = mount(() => Vue.h(glossarySection)); await setImmediate(); await flush();
    expect(byProp(root, "class", "ai-glossary-source-tags")).toBeUndefined();
    mounted.splice(0).forEach((app) => app.unmount());
    store.settings.value = { aiGlossaryEnabled: true, aiStyleGuide: "" };
    root = mount(() => Vue.h(glossarySection)); await setImmediate(); await flush();
    expect(byProp(root, "class", "ai-glossary-source-tags")).toBeDefined();
  });
});

function buttonNamed(root: Host, label: string): Host {
  return descendants(root).find((node) => node.tag === "button" && text(node).includes(label))!;
}
