// [INPUT]: 依赖Vue 挂载环境和服务请求头合同。
// [OUTPUT]: 验证服务表单、模型发现与错误恢复。
// [POS]: 设置页回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { createHostRenderer, compileSfc } from "../../../../tests/runtime/helpers/vueHost";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { HEADER_LIMITS, normalizeModelParameters, normalizeProviderHeaders } from "../../../../extension/src/providerHeaders";
import * as controller from "./serviceDialog";
import * as providerOps from "./providerOps";
import * as presets from "./presets";
import * as diagnostics from "./diagnostics";
import type { Provider, ProviderHeader } from "../../../../extension/src/settingsTypes";
import { createProviderMutations, type ProviderMutations } from "../../../../extension/src/background/provider_mutations";

let focused: Host | null = null;
class Host {
  props: Record<string, any> = {};
  children: Host[] = [];
  parent: Host | null = null;
  text = "";
  selectionStart = 0;
  selectionEnd = 0;
  selectionDirection = "none";
  validity = { badInput: false };
  value = "";
  get isConnected(): boolean { return this.parent !== null || this.tag === "root"; }
  constructor(public tag: string) {
    Vue.markRaw(this);
  }
  get ownerDocument() {
    return { activeElement: focused, addEventListener() {}, removeEventListener() {} };
  }
  focus() { focused = this; }
  getAttribute(name: string) { return this.props[name] ?? null; }
  getBoundingClientRect() { return { x: 0, y: 0, width: 100, height: 40 }; }
  setSelectionRange(start: number, end: number) { this.selectionStart = start; this.selectionEnd = end; }
  querySelector(selector: string): Host | undefined { return this.querySelectorAll(selector)[0]; }
  querySelectorAll(selector: string): Host[] {
    const match = selector.match(/^\[([^=\]]+)(?:=['"]([^'"]*)['"])?\]$/)!;
    return descendants(this).filter((node) => match[1] in node.props
      && (match[2] === undefined || String(node.props[match[1]]) === match[2]));
  }
}
function descendants(node: Host): Host[] {
  return node.children.flatMap((child) => [child, ...descendants(child)]);
}
const renderer = createHostRenderer(Host);
const button = Vue.defineComponent({
  inheritAttrs: false,
  setup(_props, { attrs, slots }) { return () => Vue.h("button", attrs, slots.default?.()); },
});
const disclosure = Vue.defineComponent({
  props: { open: { type: Boolean, default: undefined }, label: String },
  emits: ["update:open"],
  setup(props, { emit, slots }) {
    const local = Vue.ref(false);
    const expanded = Vue.computed(() => props.open ?? local.value);
    return () => Vue.h("section", [
      Vue.h("button", {
        "aria-expanded": expanded.value,
        onClick: () => {
          const next = !expanded.value;
          local.value = next;
          emit("update:open", next);
        },
      }, props.label),
      expanded.value ? slots.default?.() : null,
    ]);
  },
});
const dialog = Vue.defineComponent({
  props: ["open"],
  emits: ["update:open", "escapeKeyDown", "closeAutoFocus"],
  setup(props, { emit, slots }) {
    return () => props.open ? Vue.h("section", {
      role: "dialog",
      onKeydown: (event: { key: string }) => {
        if (event.key === "Escape") {
          emit("escapeKeyDown", event);
          emit("update:open", false);
        }
      },
    }, [slots.default?.(), slots.footer?.()]) : null;
  },
});
const confirmDialog = Vue.defineComponent({
  props: ["open", "title", "confirmLabel", "busy"],
  emits: ["confirm"],
  setup(props, { emit }) {
    return () => props.open ? Vue.h("section", { role: "alertdialog" }, [
      Vue.h("h2", props.title),
      Vue.h("button", { disabled: props.busy, onClick: () => emit("confirm") }, props.confirmLabel),
    ]) : null;
  },
});
const notice = Vue.defineComponent({
  props: ["message"],
  setup(props, { slots }) { return () => Vue.h("p", { role: "status" }, [props.message, slots.action?.()]); },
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
const INTERPOLATED_KEYS: Readonly<Record<string, (args: Record<string, string | number>) => string>> = {
  serviceAdvancedSummary: (args) => `Advanced · ${args.p1} · ${args.p2}`,
  serviceAdvancedHeaders_one: () => "1 header",
  serviceAdvancedHeaders_other: (args) => `${args.count} headers`,
  serviceAdvancedParameters_one: () => "1 model parameter",
  serviceAdvancedParameters_other: (args) => `${args.count} model parameters`,
  serviceStep: (args) => `Step ${args.p1} / 3`,
  serviceDeleteTitle: (args) => `删除「${args.p1}」？`,
  providerLatencySuitable: (args) => `首行 ${args.p1} 秒 · 适合字幕翻译`,
  providerLatencySlow: (args) => `首行 ${args.p1} 秒 · 偏慢，但在 20 秒窗口内`,
  providerLatencyTooSlow: (args) => `首行 ${args.p1} 秒 · 超过 20 秒首行窗口，实际翻译会失败`,
};
const i18n = {
  useTranslation: () => ({
    t: (key: string, args: Record<string, string | number> = {}) => {
      const plural = typeof args.count === "number" ? `${key}_${args.count === 1 ? "one" : "other"}` : "";
      const render = INTERPOLATED_KEYS[plural] ?? INTERPOLATED_KEYS[key];
      if (render) return render(args);
      return args.p1 === undefined ? key : `${key} ${args.p1}`;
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
const input = component("../../components/soft/BlInput.vue", { vue: Vue, "./BlButton.vue": { default: button } });
const field = component("../../components/soft/BlField.vue", { vue: Vue });
const headers = component("./ServiceHeaders.vue", {
  vue: Vue, "i18next-vue": i18n,
  "../../../../extension/src/providerHeaders": { HEADER_LIMITS, normalizeProviderHeaders, normalizeModelParameters },
  "@/components/soft/BlButton.vue": { default: button },
  "@/components/soft/BlInput.vue": { default: input },
  "@/components/soft/BlNotice.vue": { default: notice },
  "@/components/soft/BlField.vue": { default: field },
});
const testResult = component("./ServiceTestResult.vue", {
  vue: Vue, "i18next-vue": i18n,
  "@/components/soft/BlButton.vue": { default: button },
  "@/components/soft/BlDisclosure.vue": { default: disclosure },
  "./services/diagnostics": diagnostics,
});

const tag = Vue.defineComponent({
  props: ["variant"],
  setup(_props, { slots }) { return () => Vue.h("span", slots.default?.()); },
});
const card = Vue.defineComponent({
  setup(_props, { slots }) { return () => Vue.h("section", slots.default?.()); },
});
const serviceModules = {
  vue: Vue, "i18next-vue": i18n,
  "@/components/soft/BlButton.vue": { default: button },
  "@/components/soft/BlInput.vue": { default: input },
  "@/components/soft/BlSelect.vue": { default: select },
  "@/components/soft/BlNotice.vue": { default: notice },
  "@/components/soft/BlDialog.vue": { default: dialog },
  "@/components/soft/BlDisclosure.vue": { default: disclosure },
  "@/components/soft/BlField.vue": { default: field },
  "@/components/soft/BlTag.vue": { default: tag },
  "@/components/soft/BlCard.vue": { default: card },
  "@/components/soft/BlSettingRow.vue": { default: field },
  "@/components/soft/BlSwitch.vue": { default: Vue.defineComponent({ props: ["modelValue"], emits: ["update:modelValue"], setup: (props, { emit }) => () => Vue.h("button", { type: "button", role: "switch", "aria-checked": props.modelValue, onClick: () => emit("update:modelValue", !props.modelValue) }) }) },
  "@/lib/storage": {
    readStoredSettings: vi.fn(async () => ({ aiCacheMode: "local" })),
    writeSettings: vi.fn(async () => {}),
  },
  "./ServiceHeaders.vue": { default: headers },
  "./ServiceTestResult.vue": { default: testResult },
  "./serviceDialog": controller, "./providerOps": providerOps, "./presets": presets, "./diagnostics": diagnostics, "./services/diagnostics": diagnostics,
};
const serviceEditView = component("./ServiceEditView.vue", serviceModules);
const serviceDialog = component("./ServiceDialog.vue", serviceModules);
let settingsStore: {
  providers: Vue.Ref<Provider[]>;
  settings: Vue.Ref<{ aiProviderId: string }>;
  reload: () => Promise<void>;
  selectProvider: Mock;
};
const serviceSettings = component("./ServiceSettings.vue", {
  ...serviceModules,
  "@/components/soft/BlConfirmDialog.vue": { default: confirmDialog },
  "../context": { useSettingsContext: () => ({ store: settingsStore }) },
});
const mounted: Vue.App[] = [];
function mount(render: () => Vue.VNode) {
  const root = new Host("root");
  const app = renderer.createApp({ render });
  app.mount(root);
  mounted.push(app);
  return root;
}
function named(root: Host, label: string) {
  return descendants(root).find((node) => node.tag === "button" && text(node).includes(label))!;
}
function text(node: Host): string { return node.text + node.children.map(text).join(""); }
async function click(node: Host) {
  if (node.props.disabled || node.props.busy) return;
  const handler = node.props.onClick;
  const event = { currentTarget: node, target: node };
  if (Array.isArray(handler)) handler.forEach((fn) => fn(event));
  else handler(event);
  await Vue.nextTick();
  await Vue.nextTick();
}
async function choose(node: Host, value: string): Promise<void> {
  node.value = value;
  const handler = node.props.onChange;
  handler({ target: node });
  await Vue.nextTick();
  await Vue.nextTick();
}
async function enter(node: Host, value: string): Promise<void> {
  node.value = value;
  const handlers = node.props.onInput;
  for (const handler of Array.isArray(handlers) ? handlers : [handlers]) handler({ target: node });
  await Vue.nextTick();
}
async function blur(node: Host): Promise<void> {
  const handlers = node.props.onBlur;
  if (handlers) {
    for (const handler of Array.isArray(handlers) ? handlers : [handlers]) handler({ target: node });
    await Vue.nextTick();
  }
}
async function escape(node: Host): Promise<void> {
  const handlers = node.props.onKeydown;
  if (handlers) {
    for (const handler of Array.isArray(handlers) ? handlers : [handlers]) handler({ key: "Escape" });
    await Vue.nextTick();
    await Vue.nextTick();
  }
}
async function keydown(node: Host, key: string): Promise<void> {
  const handlers = node.props.onKeydown;
  if (handlers) {
    for (const handler of Array.isArray(handlers) ? handlers : [handlers]) {
      handler({ key, preventDefault() {}, stopPropagation() {} });
    }
    await Vue.nextTick();
    await Vue.nextTick();
  }
}
afterEach(() => {
  mounted.splice(0).forEach((app) => app.unmount());
  focused = null;
});

function savedProvider(): Provider {
  return {
    ...presets.draftFromTemplate(presets.templateList()[0]), id: "saved-service", credential: "private-key", headers: [], model: "gpt-4o-mini",
    apiKind: "chat_completions", streamMode: "auto",
    modelParameters: { temperature: 0.2, top_p: null, max_tokens: null },
  };
}

it("keeps focus on the password toggle for keyboard activation and restores input selection otherwise", async () => {
  vi.stubGlobal("HTMLInputElement", Host);
  const root = mount(() => Vue.h(input, { type: "password", modelValue: "secret", showLabel: "Show", hideLabel: "Hide" }));
  const field = descendants(root).find((node) => node.props["data-bl2-part"] === "input")!;
  const toggle = descendants(root).find((node) => node.tag === "button")!;
  field.selectionStart = 2;
  field.selectionEnd = 4;
  field.focus();
  await click(toggle);
  expect(focused).toBe(field);
  expect(field.selectionStart).toBe(2);
  expect(field.selectionEnd).toBe(4);

  toggle.focus();
  await click(toggle);
  expect(focused).toBe(toggle);
});

it("appends and removes header rows with next-name/add-button focus and accessible password reveal", async () => {
  vi.stubGlobal("HTMLInputElement", Host);
  const rows = Vue.ref<ProviderHeader[]>([]);
  const root = mount(() => Vue.h(headers, {
    headers: rows.value, parameters: { temperature: "0.2", top_p: "", max_tokens: "" },
    headerValidation: normalizeProviderHeaders(rows.value),
    parameterValidation: normalizeModelParameters({}), safariUaRow: -1, browser: "other",
    onHeaders: (value: ProviderHeader[]) => { rows.value = value; },
  }));
  await click(named(root, "serviceHeaderAdd"));
  expect(focused?.props.id).toBe("service-header-name-0");
  await click(named(root, "serviceHeaderAdd"));
  expect(focused?.props.id).toBe("service-header-name-1");
  const value = descendants(root).find((node) => node.props.id === "service-header-value-0")!;
  expect(value.props.type).toBe("password");
  await click(named(root, "serviceHeaderShow"));
  expect(value.props.type).toBe("text");
  // 行号只进可访问名，可见文字与原型一致
  expect(named(root, "serviceHeaderHide").props["aria-label"]).toBe("serviceHeaderHide 1");
  expect(text(named(root, "serviceHeaderHide"))).toBe("serviceHeaderHide");
  await click(descendants(root).find((node) => node.tag === "button" && node.props["aria-label"] === "serviceHeaderRemove")!);
  expect(focused?.props.id).toBe("service-header-name-0");
  const remainingValue = descendants(root).find((node) => node.props.id === "service-header-value-0")!;
  expect(remainingValue.props.type).toBe("password");
  await click(descendants(root).find((node) => node.tag === "button" && node.props["aria-label"] === "serviceHeaderRemove")!);
  expect(focused?.props["data-header-add"]).toBeDefined();
  await click(named(root, "serviceHeaderAdd"));
  expect(rows.value).toEqual([{ name: "", value: "" }]);
});

describe("required details disclosure", () => {
  // 模板选择屏的标签由同一个 i18n 替身翻译：未知键回显键名，自定义模板即 "presetCustom"
  const customLabel = "presetCustom";
  const presetLabel = presets.templateList()[1].label;
  it("hoists endpoint and model into the primary form for the custom template while keeping details collapsed", async () => {
    vi.stubGlobal("HTMLInputElement", Host);
    const root = mount(() => Vue.h(serviceDialog, { open: true, browser: "other" }));
    await click(named(root, customLabel));
    expect(named(root, "serviceDialogDetails").props["aria-expanded"]).toBe(false);
    const endpoint = descendants(root).find((node) => node.props.type === "url")!;
    expect(endpoint.props.value).toBe("");
    expect(endpoint.props.placeholder).toBeUndefined();
    const model = descendants(root).find((node) => node.props.id === "service-model")!;
    expect(model.props.value).toBe("");
    expect(descendants(root).some((node) => node.props.id === "service-model-error")).toBe(false);
    expect(descendants(root).some((node) => node.props["aria-labelledby"] === "service-api-kind-label")).toBe(false);
    await click(named(root, "serviceDialogDetails"));
    expect(descendants(root).some((node) => node.props["aria-labelledby"] === "service-api-kind-label")).toBe(true);
    expect(descendants(root).some((node) => node.props["aria-labelledby"] === "service-stream-mode-label")).toBe(true);
  });
  it("keeps the details section collapsed while a preset model is still blank", async () => {
    vi.stubGlobal("HTMLInputElement", Host);
    const root = mount(() => Vue.h(serviceDialog, { open: true, browser: "other" }));
    await click(named(root, presetLabel));
    expect(named(root, "serviceDialogDetails").props["aria-expanded"]).toBe(false);
    expect(descendants(root).some((node) => node.props.type === "url")).toBe(false);
    await click(named(root, "commonBack"));
    // OpenAI 模板端点为官方默认空串：解析结果为有效，不因此展开
    await click(named(root, presets.templateList()[0].label));
    expect(named(root, "serviceDialogDetails").props["aria-expanded"]).toBe(false);
    const summary = descendants(root).find((node) => node.props["data-preset-summary"] !== undefined);
    expect(summary).toBeDefined();
    expect(text(summary!)).toContain("servicePresetSummary");
    await click(named(root, "serviceDialogDetails"));
    expect(descendants(root).some((node) => node.props["data-preset-summary"] !== undefined)).toBe(false);
  });
  it("re-evaluates hoisted fields and details when switching between preset and custom templates", async () => {
    vi.stubGlobal("HTMLInputElement", Host);
    const root = mount(() => Vue.h(serviceDialog, { open: true, browser: "other" }));
    await click(named(root, presetLabel));
    expect(named(root, "serviceDialogDetails").props["aria-expanded"]).toBe(false);
    expect(descendants(root).some((node) => node.props.type === "url")).toBe(false);
    await click(named(root, "commonBack"));
    await click(named(root, customLabel));
    expect(named(root, "serviceDialogDetails").props["aria-expanded"]).toBe(false);
    expect(descendants(root).some((node) => node.props.type === "url")).toBe(true);
    expect(descendants(root).some((node) => node.props.id === "service-model")).toBe(true);
    await click(named(root, "commonBack"));
    await click(named(root, presetLabel));
    expect(named(root, "serviceDialogDetails").props["aria-expanded"]).toBe(false);
    expect(descendants(root).some((node) => node.props.type === "url")).toBe(false);
  });
  it("does not reopen the details section after the user collapses it and edits the draft", async () => {
    vi.stubGlobal("HTMLInputElement", Host);
    const root = mount(() => Vue.h(serviceDialog, { open: true, browser: "other" }));
    await click(named(root, customLabel));
    await click(named(root, "serviceDialogDetails"));
    expect(named(root, "serviceDialogDetails").props["aria-expanded"]).toBe(true);
    await click(named(root, "serviceDialogDetails"));
    expect(named(root, "serviceDialogDetails").props["aria-expanded"]).toBe(false);
    const name = descendants(root).find((node) => node.props["data-service-name"] !== undefined)!;
    await enter(name, "My endpoint");
    expect(named(root, "serviceDialogDetails").props["aria-expanded"]).toBe(false);
  });
  it("leaves the custom template without aria-invalid initially, shows model error after touch, and keeps endpoint label neutral", async () => {
    vi.stubGlobal("HTMLInputElement", Host);
    vi.stubGlobal("document", { get activeElement() { return focused; } });
    const root = mount(() => Vue.h(serviceDialog, { open: true, browser: "other" }));
    await click(named(root, customLabel));
    expect(named(root, "serviceDialogDetails").props["aria-expanded"]).toBe(false);

    // PA-01 / PA-02: 首次进入无 aria-invalid，且端点 label 不含 OpenAI
    expect(descendants(root).some((node) => node.props["aria-invalid"] === true)).toBe(false);
    expect(descendants(root).some((node) => node.props.id === "service-model-error")).toBe(false);
    const endpointLabel = descendants(root).find((node) => node.props.id === "service-endpoint-label")!;
    expect(text(endpointLabel)).not.toContain("OpenAI");
    expect(descendants(root).some((node) => node.props.id === "service-endpoint-hint")).toBe(false);

    const modelInput = descendants(root).find((node) => node.props.id === "service-model")!;
    await blur(modelInput);
    expect(modelInput.props["aria-invalid"]).not.toBe(true);
    expect(descendants(root).some((node) => node.props.id === "service-model-error")).toBe(false);
    await enter(modelInput, "invalid model");
    expect(modelInput.props["aria-invalid"]).toBe(true);
    expect(text(root)).toContain("providerModelInvalid");
  });
  it("advances with focus to the first invalid element when clicking next in custom template", async () => {
    vi.stubGlobal("HTMLInputElement", Host);
    vi.stubGlobal("document", { get activeElement() { return focused; } });
    const root = mount(() => Vue.h(serviceDialog, { open: true, browser: "other" }));
    await click(named(root, customLabel));
    const key = descendants(root).find((node) => node.tag === "input" && node.props.type === "password")!;
    await enter(key, "sk-test-key");

    // 主动下一步：出现模型错误并聚焦首个错误（即 service-model）
    await click(named(root, "serviceNext"));
    const modelInput = descendants(root).find((node) => node.props.id === "service-model")!;
    expect(modelInput.props["aria-invalid"]).toBe(true);
    expect(focused?.props.id).toBe("service-model");
  });
  it("shows the OpenAI base URL as a placeholder and keeps the default endpoint empty", async () => {
    vi.stubGlobal("HTMLInputElement", Host);
    const root = mount(() => Vue.h(serviceDialog, { open: true, browser: "other" }));
    await click(named(root, presets.templateList()[0].label));
    await click(named(root, "serviceDialogDetails"));
    const endpointLabel = descendants(root).find((node) => node.props.id === "service-endpoint-label")!;
    expect(text(endpointLabel)).not.toContain("OpenAI");
    const endpointHint = descendants(root).find((node) => node.props.id === "service-endpoint-hint")!;
    expect(text(endpointHint)).toBe("providerEndpointHint_openai");
    const endpoint = descendants(root).find((node) => node.props.id === "service-endpoint")!;
    expect(endpoint.props.value).toBe("");
    expect(endpoint.props.placeholder).toBe("https://api.openai.com/v1");
    await enter(endpoint, "https://proxy.example/v1");
    expect(endpoint.props.value).toBe("https://proxy.example/v1");
    expect(descendants(root).some((node) => node.props.id === "service-endpoint-hint")).toBe(false);
    await enter(endpoint, "");
    expect(endpoint.props.value).toBe("");
    expect(endpoint.props.placeholder).toBe("https://api.openai.com/v1");
    expect(text(root)).toContain("providerEndpointHint_openai");
  });
});

describe("shared service advanced fields", () => {
  function mountEditor() {
    const provider = { ...savedProvider(), credential: "private", headers: [{ name: "X-Key", value: "secret" }] };
    return mount(() => Vue.h(serviceEditView, { provider, browser: "other" }));
  }
  it("collapsed summary contains only counts and preserves invalid raw input across collapse", async () => {
    vi.stubGlobal("HTMLInputElement", Host);
    const root = mountEditor();
    const summary = named(root, "Advanced");
    expect(text(summary)).toBe("Advanced · 1 header · 1 model parameter");
    expect(text(root)).not.toContain("secret");
    await click(summary);
    const parameter = descendants(root).find((node) => node.props.id === "service-parameter-top_p")!;
    await enter(parameter, "0");
    expect(parameter.props["aria-invalid"]).toBe(true);
    expect(descendants(root).some((node) => node.props.role === "alert")).toBe(true);
    await click(summary);
    await click(summary);
    const restored = descendants(root).find((node) => node.props.id === "service-parameter-top_p")!;
    expect(restored.props.value).toBe("0");
    expect(restored.props["aria-invalid"]).toBe(true);
  });
  it("keeps a malformed native number empty instead of backfilling NaN", async () => {
    vi.stubGlobal("HTMLInputElement", Host);
    const sent: Record<string, any>[] = [];
    vi.stubGlobal("browser", undefined);
    vi.stubGlobal("chrome", {
      runtime: { sendMessage(message: Record<string, unknown>, reply: (response: unknown) => void) { sent.push(message); reply({ ok: true }); } },
      permissions: { request: () => Promise.resolve(true) },
    });
    const root = mountEditor();
    await click(named(root, "Advanced"));
    const parameter = descendants(root).find((node) => node.props.id === "service-parameter-temperature")!;
    parameter.validity.badInput = true;
    await enter(parameter, "");
    expect(parameter.props.value).toBe("");
    expect(parameter.props["aria-invalid"]).toBeUndefined();
    await click(named(root, "Advanced"));
    await click(named(root, "providerTest"));
    await Vue.nextTick();
    await Promise.resolve();
    expect(sent[0]?.target?.provider?.modelParameters?.temperature).toBeNull();
  });
  it("exposes exact numeric parameter bounds on the inputs and their accessible hints", async () => {
    vi.stubGlobal("HTMLInputElement", Host);
    const root = mountEditor();
    await click(named(root, "Advanced"));
    const input = (field: string) => descendants(root).find((node) => node.props.id === `service-parameter-${field}`)!;
    expect(input("temperature").props).toMatchObject({ min: 0, max: 2, step: "any" });
    expect(input("temperature").props["aria-describedby"]).toContain("service-parameter-temperature-hint");
    expect(input("top_p").props).toMatchObject({ max: 1, step: "any" });
    expect(input("top_p").props.min).toBeUndefined();
    expect(input("max_tokens").props).toMatchObject({ min: 1, step: 1 });
  });
  it("counts only header rows with both non-empty name and value in the advanced summary", async () => {
    vi.stubGlobal("HTMLInputElement", Host);
    const provider = { ...savedProvider(), credential: "private", headers: [] };
    const root = mount(() => Vue.h(serviceEditView, { provider, browser: "other" }));
    const summary = () => named(root, "Advanced");
    expect(text(summary())).toBe("Advanced · 0 headers · 1 model parameter");
    await click(summary());
    await click(named(root, "serviceHeaderAdd"));
    expect(text(summary())).toBe("Advanced · 0 headers · 1 model parameter");
    const nameInput = descendants(root).find((node) => node.props.id === "service-header-name-0")!;
    await enter(nameInput, "X-Partial");
    expect(text(summary())).toBe("Advanced · 0 headers · 1 model parameter");
    const valueInput = descendants(root).find((node) => node.props.id === "service-header-value-0")!;
    await enter(valueInput, "secret-value");
    expect(text(summary())).toBe("Advanced · 1 header · 1 model parameter");
  });
  it("test submission expands the closed advanced section and focuses its first invalid field", async () => {
    const provider = {
      ...savedProvider(), credential: "private", headers: [{ name: "Authorization", value: "secret" }],
    };
    const root = mount(() => Vue.h(serviceEditView, { provider, browser: "other" }));
    expect(named(root, "Advanced").props["aria-expanded"]).toBe(false);
    await click(named(root, "providerTest"));
    expect(named(root, "Advanced").props["aria-expanded"]).toBe(true);
    expect(focused?.props.id).toBe("service-header-name-0");
  });
});

describe("saved service inline editing", () => {
  let data: { providers: Provider[]; aiProviderId: string };
  let writes: Mock;
  let pending: { message: Record<string, any>; reply: (response: unknown) => void }[];
  let mutations: ProviderMutations;
  let saveDeferred = false;
  let saveReplies: (() => void)[] = [];
  let permissionDeferred = false;
  let permissionReplies: ((allowed: boolean) => void)[] = [];

  function installBrowser(fails = () => false, holdWrite = false): void {
    let writeError = false;
    function finishWrite(update: Partial<typeof data>, reply: () => void): void {
      if (!fails()) { writes(update, reply); return; }
      writeError = true;
      reply();
      writeError = false;
    }
    vi.stubGlobal("browser", undefined);
    vi.stubGlobal("chrome", {
      runtime: { sendMessage(message: Record<string, unknown>, reply: (response: unknown) => void) {
        if (message.type === "BILAYER_MUTATE_PROVIDER") {
          void mutations.handle(message, {}).then(reply).catch(() => reply({ ok: false, errorCode: "storage_unavailable" }));
        } else pending.push({ message, reply });
      }, get lastError() { return writeError ? { message: "synthetic write failure" } : undefined; } },
      permissions: { request: () => new Promise<boolean>((resolve) => {
        if (permissionDeferred) permissionReplies.push(resolve);
        else resolve(true);
      }) },
      storage: { local: {
        get: (_keys: unknown, reply: (value: unknown) => void) => reply(data),
        set: holdWrite || saveDeferred ? (update: Partial<typeof data>, reply: () => void) => {
          const commit = () => finishWrite(update, reply);
          if (saveDeferred) saveReplies.push(commit);
          else if (!holdWrite) commit();
        } : finishWrite,
      } },
    });
    mutations = createProviderMutations({ runtime: globalThis.chrome, isAllowedSender: () => true });
  }

  beforeEach(() => {
    saveDeferred = false;
    saveReplies = [];
    permissionDeferred = false;
    permissionReplies = [];
    vi.stubGlobal("HTMLInputElement", Host);
    data = { providers: [{ ...savedProvider(), name: "Saved service" }], aiProviderId: "saved-service" };
    vi.useFakeTimers();
    pending = [];
    writes = vi.fn((update: Partial<typeof data>, reply: () => void) => {
      Object.assign(data, update);
      reply();
    });
    settingsStore = {
      providers: Vue.ref(structuredClone(data.providers)),
      settings: Vue.ref({ aiProviderId: data.providers[0].id }),
      reload: async () => {
        settingsStore.providers.value = structuredClone(data.providers);
        settingsStore.settings.value = { aiProviderId: data.aiProviderId };
      },
      selectProvider: vi.fn(async (id: string) => {
        data.aiProviderId = id;
        settingsStore.settings.value = { aiProviderId: data.aiProviderId };
        return true;
      }),
    };
    installBrowser();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function openEditor() {
    const root = mount(() => Vue.h(serviceSettings));
    await click(named(root, "serviceEdit"));
    return root;
  }

  function inlineHeading(root: Host) {
    return descendants(root).find((node) => node.tag === "h2" && text(node).includes("serviceDialogEditTitle"));
  }

  async function settle() {
    await vi.advanceTimersByTimeAsync(0);
    await Vue.nextTick();
  }

  it.each(presets.templateList().filter((template) => !template.isCustom))(
    "adds $id with an explicit catalog selection and closed connection details", async (template) => {
      const root = mount(() => Vue.h(serviceSettings));
      await click(named(root, "providerAdd"));
      await click(named(root, template.label));
      const model = root.querySelector("[id='service-model']")!;
      expect(model.props.value).toBe("");
      expect(named(root, "serviceDialogDetails").props["aria-expanded"]).toBe(false);
      const credential = root.querySelector("[type='password']");
      if (template.id === "ollama") expect(credential?.props.value).toBe("");
      else await enter(credential!, "provider-key");
      expect(root.querySelector("[id='service-model-error']")).toBeUndefined();

      await click(named(root, "providerModelFetch"));
      await settle();
      expect(pending[0].message).toMatchObject({
        type: "BILAYER_LIST_MODELS", target: { provider: { endpoint: template.endpoint, model: "" } },
      });
      pending[0].reply({ ok: true, models: ["candidate-model", "second-model"], partial: false });
      await settle();
      expect(model.props.value).toBe("");
      expect(root.querySelector("[id='service-model-search']")?.props["aria-activedescendant"]).toBeUndefined();
      expect(root.querySelectorAll("[role='option']").every((option) => option.props["aria-selected"] === false)).toBe(true);
      await click(named(root, "candidate-model"));
      expect(model.props.value).toBe("candidate-model");
      await click(named(root, "serviceNext"));
      await click(named(root, "providerTest"));
      await settle();
      expect(pending[1].message).toMatchObject({
        type: "BILAYER_TEST_PROVIDER", target: { provider: { endpoint: template.endpoint, model: "candidate-model" } },
      });
      pending[1].reply({ ok: true, latencyMs: 900 });
      await settle();
      await click(named(root, "serviceFinish"));
      await settle();
      expect(data.providers).toContainEqual(expect.objectContaining({
        endpoint: template.endpoint, model: "candidate-model",
      }));
    },
  );

  it("preserves a saved model through failed and partial catalogs, and tests explicit replacements", async () => {
    const root = await openEditor();
    const original = data.providers[0].model;
    const model = root.querySelector("[id='service-model']")!;
    await click(named(root, "providerModelFetch"));
    await settle();
    pending[0].reply({ ok: false, errorCode: "auth" });
    await settle();
    expect(text(root)).toContain("providerModelManualHint");
    expect(text(root)).not.toContain("providerModelMissingFromCatalog");

    const models = Array.from({ length: 350 }, (_, index) => `provider/model-${String(index).padStart(3, "0")}`);
    await click(named(root, "providerModelFetch"));
    await settle();
    pending[1].reply({ ok: true, models, partial: true });
    await settle();
    expect(text(root)).toContain("providerModelsPartial");
    expect(text(root)).not.toContain("providerModelMissingFromCatalog");
    expect(root.querySelectorAll("[role='option']")).toHaveLength(100);
    await click(named(root, "providerModelsShowMore"));
    expect(root.querySelectorAll("[role='option']")).toHaveLength(200);
    await enter(root.querySelector("[id='service-model-search']")!, models.at(-1)!);
    expect(root.querySelectorAll("[role='option']").map(text)).toEqual([models.at(-1)]);

    await click(named(root, "providerModelFetch"));
    await settle();
    pending[2].reply({ ok: true, models, partial: false });
    await settle();
    expect(text(root)).toContain("providerModelMissingFromCatalog");
    expect(model.props.value).toBe(original);
    expect(writes).not.toHaveBeenCalled();
    await click(named(root, "providerTest"));
    await settle();
    pending[3].reply({ ok: false, errorCode: "model_not_found" });
    await settle();
    expect(text(root)).toContain("providerErrorModelNotFound");
    expect(model.props.value).toBe(original);
    expect(writes).not.toHaveBeenCalled();

    await enter(model, "private/custom-model");
    expect(named(root, "commonSave").props.disabled).toBe(true);
    await click(named(root, "providerTest"));
    await settle();
    expect(pending[4].message.target.provider.model).toBe("private/custom-model");
    pending[4].reply({ ok: true, latencyMs: 900 });
    await settle();
    await click(named(root, "commonSave"));
    await settle();
    expect(data.providers[0].model).toBe("private/custom-model");
  });

  it("renders only the add entry when empty, selects the first saved service and deletes back to empty", async () => {
    data.providers = [];
    data.aiProviderId = "";
    await settingsStore.reload();
    const root = mount(() => Vue.h(serviceSettings));
    expect(descendants(root).filter((node) => node.tag === "li")).toEqual([]);
    expect(descendants(root).filter((node) => node.tag === "button" && text(node).includes("providerAdd"))).toHaveLength(1);
    expect(named(root, "providerAdd")).toBeDefined();
    expect(named(root, "serviceEdit")).toBeUndefined();

    await click(named(root, "providerAdd"));
    await click(named(root, presets.templateList()[0].label));
    const key = descendants(root).find((node) => node.tag === "input" && node.props.type === "password")!;
    await enter(key, "user-key");
    await enter(descendants(root).find((node) => node.props.id === "service-model")!, "manual-model");
    await click(named(root, "serviceNext"));
    await click(named(root, "providerTest"));
    await settle();
    pending[0].reply({ ok: true, latencyMs: 900 });
    await settle();
    await click(named(root, "serviceFinish"));
    await settle();
    expect(data.providers).toEqual([expect.objectContaining({ credential: "user-key" })]);
    expect(data.aiProviderId).toBe(data.providers[0].id);
    expect(text(root)).toContain("serviceCurrent");

    const remove = named(root, "serviceDelete");
    expect(remove.props.disabled).not.toBe(true);
    await click(remove);
    const confirmation = descendants(root).find((node) => node.props.role === "alertdialog")!;
    expect(text(confirmation)).toContain("删除「OpenAI」？");
    await click(named(confirmation, "serviceDelete"));
    await settle();
    expect(data.providers).toEqual([]);
    expect(data.aiProviderId).toBe("");
    expect(descendants(root).filter((node) => node.tag === "li")).toEqual([]);
    expect(descendants(root).filter((node) => node.tag === "button" && text(node).includes("providerAdd"))).toHaveLength(1);
    expect(named(root, "providerAdd")).toBeDefined();
    expect(named(root, "serviceEdit")).toBeUndefined();
  });

  it("switches current service optimistically without a transient no-active-provider state", async () => {
    let finishSelection: () => void = () => {};
    const second = { ...savedProvider(), id: "second-service", name: "Second service" };
    data.providers = [data.providers[0], second];
    settingsStore.providers.value = structuredClone(data.providers);
    settingsStore.selectProvider = vi.fn((id: string) => new Promise<boolean>((resolve) => {
      finishSelection = () => {
        data.aiProviderId = id;
        settingsStore.settings.value = { aiProviderId: data.aiProviderId };
        resolve(true);
      };
    }));
    const root = mount(() => Vue.h(serviceSettings));
    const useButton = named(root, "serviceUse");
    await click(useButton);
    // 提交尚未完成时即刻将目标标记为当前服务，避免双卡同时无“当前”徽章的闪烁
    const cards = descendants(root).filter((node) => node.tag === "li");
    expect(text(cards[0])).not.toContain("serviceCurrent");
    expect(text(cards[1])).toContain("serviceCurrent");
    expect(settingsStore.selectProvider).toHaveBeenCalledWith("second-service");
    finishSelection();
    await settle();
    expect(text(cards[1])).toContain("serviceCurrent");
  });
  it("saves a name-only edit without requiring a new connection test", async () => {
    const original = structuredClone(data.providers[0]);
    const root = await openEditor();
    const name = descendants(root).find((node) => node.props["data-service-name"] !== undefined)!;
    await enter(name, "Renamed service");
    expect(named(root, "commonSave").props.disabled).toBeFalsy();
    expect(pending).toHaveLength(0);
    await click(named(root, "commonSave"));
    await settle();
    expect(data.providers[0]).toMatchObject({ ...original, name: "Renamed service" });
    expect(pending).toHaveLength(0);
  });
  it("shows explicit testing copy in the inline editor while the request is pending", async () => {
    const root = await openEditor();
    await click(named(root, "providerTest"));
    await settle();
    const testing = named(root, "serviceTesting");
    expect(text(testing)).toBe("serviceTesting");
    expect(testing.props["aria-live"]).toBe("polite");
    expect(pending[0].message.type).toBe("BILAYER_TEST_PROVIDER");
  });
  it("shows the saved model clearly and marks service deletion as dangerous", () => {
    const root = mount(() => Vue.h(serviceSettings));
    expect(text(root)).toContain(data.providers[0].model);
    expect(named(root, "serviceDelete").props.variant).toBe("danger-text");
  });
  it("opens a prefilled inline editor without dialog/progress and focuses its heading with the key masked", async () => {
    const root = await openEditor();
    expect(descendants(root).some((node) => node.props.role === "dialog")).toBe(false);
    expect(text(root)).not.toMatch(/[123] \/ 3/);
    expect(text(inlineHeading(root)!)).toContain("Saved service");
    expect(focused).toBe(inlineHeading(root));
    expect(named(root, "providerAdd")).toBeUndefined();
    const inputs = descendants(root).filter((node) => node.tag === "input");
    expect(inputs.find((node) => node.props.value === "Saved service")).toBeDefined();
    expect(inputs.find((node) => node.props.value === "private-key")?.props.type).toBe("password");
    expect(named(root, "serviceDialogDetails").props["aria-expanded"]).toBe(false);
    expect(named(root, "Advanced").props["aria-expanded"]).toBe(false);
    await click(named(root, "serviceDialogDetails"));
    expect(descendants(root).some((node) => node.props.value === data.providers[0].model)).toBe(true);
    expect(descendants(root).some((node) => node.props.value === data.providers[0].endpoint)).toBe(true);
  });

  it("opens a model-only dialog from the service card and preserves concurrent changes to other fields", async () => {
    const root = mount(() => Vue.h(serviceSettings));
    const original = data.providers[0];
    await click(named(root, "serviceChangeModel"));
    await settle();
    const quick = descendants(root).find((node) => node.props.role === "dialog")!;
    const modelInput = descendants(quick).find((node) => node.props.id === "service-model")!;
    expect(modelInput.props.value).toBe(original.model);
    expect(focused).toBe(modelInput);
    expect(descendants(quick).some((node) => node.props.type === "password" || node.props.type === "url")).toBe(false);
    expect(named(root, "serviceEdit")).toBeDefined();
    await click(named(quick, "providerModelFetch"));
    await settle();
    pending[0].reply({ ok: true, models: [original.model, "replacement-model"] });
    await settle();
    const search = descendants(quick).find((node) => node.props.id === "service-model-search")!;
    await enter(search, "replacement");
    expect(modelInput.props.value).toBe(original.model);
    await keydown(search, "ArrowDown");
    await keydown(search, "Enter");
    expect(modelInput.props.value).toBe("replacement-model");
    await click(named(quick, "providerTest"));
    await settle();
    pending[1].reply({ ok: true, latencyMs: 900 });
    await settle();
    data.providers = [{ ...original, name: "Renamed elsewhere" }];
    await click(named(quick, "commonSave"));
    await settle();
    expect(data.providers[0]).toMatchObject({ name: "Renamed elsewhere", model: "replacement-model", credential: original.credential });
    expect(descendants(root).some((node) => node.props.role === "dialog")).toBe(false);
    expect(focused).toBe(named(root, "serviceChangeModel"));
  });

  it("opens a service saved before headers existed and writes the full shape back", async () => {
    const legacy = { id: "legacy", name: "Legacy service", model: "legacy-model", endpoint: "", credential: "legacy-key" };
    data.providers = [legacy as unknown as Provider];
    settingsStore.providers.value = structuredClone(data.providers);
    settingsStore.settings.value = { aiProviderId: "legacy" };
    const root = mount(() => Vue.h(serviceSettings));
    await click(named(root, "serviceEdit"));
    expect(inlineHeading(root)).toBeDefined();
    expect(focused).toBe(inlineHeading(root));
    expect(text(named(root, "Advanced"))).toBe("Advanced · 0 headers · 1 model parameter");
    await click(named(root, "Advanced"));
    expect(descendants(root).some((node) => node.props["data-header-name"] !== undefined)).toBe(false);
    const temperature = descendants(root).find((node) => node.props.id === "service-parameter-temperature")!;
    expect(temperature.props.value).toBe("0.2");
    await click(named(root, "providerTest"));
    await settle();
    expect(pending[0].message.target.provider).toMatchObject({
      headers: [], modelParameters: { temperature: 0.2, top_p: null, max_tokens: null },
    });
    pending[0].reply({ ok: true, latencyMs: 900 });
    await settle();
    await click(named(root, "commonSave"));
    await settle();
    expect(data.providers).toEqual([{
      ...legacy, headers: [], modelParameters: { temperature: 0.2, top_p: null, max_tokens: null },
      apiKind: "chat_completions", streamMode: "auto",
    }]);
    expect(focused).toBe(named(root, "serviceEdit"));
  });

  it("expands the details section when editing a stored service with unusable endpoint and model", async () => {
    const broken = { ...data.providers[0], endpoint: "ftp://example.com", model: "" };
    data.providers = [broken];
    settingsStore.providers.value = structuredClone(data.providers);
    const root = await openEditor();
    expect(inlineHeading(root)).toBeDefined();
    expect(named(root, "serviceDialogDetails").props["aria-expanded"]).toBe(true);
    const endpoint = descendants(root).find((node) => node.tag === "input" && node.props.type === "url")!;
    expect(endpoint.props.value).toBe("ftp://example.com");
    expect(endpoint.props["aria-invalid"]).toBe(true);
    expect(root.querySelector("[id='service-model-error']")).toBeUndefined();
    await click(named(root, "providerTest"));
    expect(text(root)).toContain("providerModelRequired");
  });

  it("renders the API type and streaming selects and persists both after a passing test", async () => {
    data.providers = [{ ...savedProvider(), name: "Saved service", apiKind: "responses", streamMode: "always" }];
    settingsStore.providers.value = structuredClone(data.providers);
    const root = await openEditor();
    await click(named(root, "serviceDialogDetails"));
    const apiKind = descendants(root).find((node) => node.props["aria-labelledby"] === "service-api-kind-label")!;
    expect(apiKind.tag).toBe("select");
    expect(apiKind.props.value).toBe("responses");
    expect(text(apiKind)).toBe("providerApiKindChatCompletionsproviderApiKindResponses");
    expect(text(root)).toContain("providerApiKindHint");
    const stream = descendants(root).find((node) => node.props["aria-labelledby"] === "service-stream-mode-label")!;
    expect(stream.props.value).toBe("always");
    expect(text(stream)).toBe("providerStreamAutoproviderStreamAlwaysproviderStreamNever");
    expect(text(root)).toContain("providerStreamModeHint");

    await choose(apiKind, "chat_completions");
    await choose(stream, "never");
    await click(named(root, "providerTest"));
    await settle();
    expect(pending[0].message.target).toMatchObject({ provider: { apiKind: "chat_completions", streamMode: "never" } });
    pending[0].reply({ ok: true, latencyMs: 900 });
    await settle();
    await click(named(root, "commonSave"));
    await settle();
    expect(data.providers[0]).toMatchObject({ apiKind: "chat_completions", streamMode: "never" });
  });

  it("reports an endpoint that belongs to the other API type and blocks testing until it is fixed", async () => {
    const endpoint = "https://api.openai.com/v1/chat/completions";
    data.providers = [{ ...savedProvider(), endpoint }];
    settingsStore.providers.value = structuredClone(data.providers);
    const root = await openEditor();
    await click(named(root, "serviceDialogDetails"));
    const apiKind = descendants(root).find((node) => node.props["aria-labelledby"] === "service-api-kind-label")!;
    const field = descendants(root).find((node) => node.props.type === "url")!;
    expect(field.props["aria-invalid"]).toBeUndefined();
    expect(field.props["aria-describedby"]).toBeUndefined();

    await choose(apiKind, "responses");
    expect(descendants(root).some((node) => node.props.id === "service-endpoint-error")).toBe(true);
    expect(text(root)).toContain("providerApiKindMismatch");
    expect(field.props["aria-invalid"]).toBe(true);
    expect(field.props["aria-describedby"]).toBe("service-endpoint-error");
    await click(named(root, "providerTest"));
    await settle();
    expect(pending).toEqual([]);
    expect(focused?.props.type).toBe("url");

    await choose(apiKind, "chat_completions");
    expect(descendants(root).some((node) => node.props.id === "service-endpoint-error")).toBe(false);
    expect(field.props["aria-invalid"]).toBeUndefined();
    expect(field.props["aria-describedby"]).toBeUndefined();
  });

  it("requires a current successful model test before saving and preserves services added by another window", async () => {
    const original = structuredClone(data.providers[0]);
    const root = await openEditor();
    expect(inlineHeading(root)).toBeDefined();
    await click(named(root, "serviceDialogDetails"));
    const model = descendants(root).find((node) => node.tag === "input" && node.props.value === original.model)!;
    await enter(model, "changed-model");
    expect(named(root, "commonSave").props.disabled).toBe(true);
    expect(writes).not.toHaveBeenCalled();
    await click(named(root, "providerTest"));
    await settle();
    expect(pending[0].message.target.provider.model).toBe("changed-model");
    pending[0].reply({ ok: true, latencyMs: 900 });
    await settle();
    expect(named(root, "commonSave").props.disabled).toBe(false);
    await enter(model, "final-model");
    expect(named(root, "commonSave").props.disabled).toBe(true);
    await click(named(root, "providerTest"));
    await settle();
    pending[1].reply({ ok: true, latencyMs: 900 });
    await settle();
    const concurrent = { ...original, id: "concurrent", name: "Other window" };
    data.providers.push(concurrent);
    await click(named(root, "commonSave"));
    await settle();
    expect(data.providers).toEqual([{ ...original, model: "final-model" }, concurrent]);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(settingsStore.selectProvider).not.toHaveBeenCalled();
    expect(focused).toBe(named(root, "serviceEdit"));
    expect(inlineHeading(root)).toBeUndefined();
  });

  it.each(["commonCancel", "commonBack"])(
    "%s discards the draft and restores focus to the same service edit button",
    async (action) => {
      const other = { ...data.providers[0], id: "other", name: "Second service" };
      data.providers.push(other);
      settingsStore.providers.value = structuredClone(data.providers);
      const original = structuredClone(data.providers);
      const root = mount(() => Vue.h(serviceSettings));
      const edits = descendants(root).filter((node) => node.tag === "button" && text(node) === "serviceEdit");
      await click(edits[1]);
      expect(inlineHeading(root)).toBeDefined();
      const name = descendants(root).find((node) => node.tag === "input" && node.props.value === "Second service")!;
      await enter(name, "Unsaved name");
      await click(named(root, action));
      expect(data.providers).toEqual(original);
      expect(writes).not.toHaveBeenCalled();
      const restored = descendants(root).filter((node) => node.tag === "button" && text(node) === "serviceEdit");
      expect(focused).toBe(restored[1]);
      await click(restored[1]);
      expect(descendants(root).some((node) => node.props.value === "Second service")).toBe(true);
      expect(descendants(root).some((node) => node.props.value === "Unsaved name")).toBe(false);
    },
  );

  it.each(["providerTest", "providerModelFetch"])("discards late %s results after cancel and reopen", async (action) => {
    const root = await openEditor();
    await click(named(root, "serviceDialogDetails"));
    await click(named(root, action));
    await settle();
    expect(pending[0].message.type).toBe(action === "providerTest" ? "BILAYER_TEST_PROVIDER" : "BILAYER_LIST_MODELS");
    await click(named(root, "commonCancel"));
    expect(focused).toBe(named(root, "serviceEdit"));
    await click(named(root, "serviceEdit"));
    await click(named(root, "serviceDialogDetails"));
    const credential = descendants(root).find((node) => node.tag === "input" && node.props.type === "password")!;
    await enter(credential, "sk-new-untested-key");
    expect(named(root, "commonSave").props.disabled).toBe(true);
    pending[0].reply({ ok: true, latencyMs: 900, models: ["stale-discovered-model"] });
    await settle();
    expect(named(root, "commonSave").props.disabled).toBe(true);
    expect(text(root)).not.toContain("stale-discovered-model");
    expect(writes).not.toHaveBeenCalled();

  });

  it("shows the failed test trace and keeps save gated until a passing test", async () => {
    const root = await openEditor();
    await click(named(root, "providerTest"));
    await settle();
    pending[0].reply({
      ok: false, errorCode: "invalid_response", requestCount: 1, status: 200, detail: "raw event dump", detailTotal: 9000,
      contentType: "text/event-stream", stream: true, events: ["response.created", "response.in_progress"],
      text: "connection 你好。", textLength: 14,
    });
    await settle();
    expect(text(root)).toContain("providerErrorInvalidResponse");
    expect(text(root)).toContain("serviceTestHint");
    expect(named(root, "commonSave").props.disabled).toBe(true);
    const panel = descendants(root).find((node) => node.props.class === "service-failure-log");
    expect(panel).toBeDefined();
    let log = text(panel!);
    expect(log).toContain("serviceTestLog");
    expect(log).toContain("response.created → response.in_progress");
    expect(log).toContain("serviceTestLogTextNotAccepted");
    expect(log).toContain("connection 你好。");
    expect(log).toContain("serviceTestLogRaw");
    await click(named(root, "serviceTestLogRaw"));
    log = text(panel!);
    expect(log).toContain("raw event dump");
    expect(log).toContain("serviceTestLogTruncated");
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await click(named(root, "serviceTestLogCopy"));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('"errorCode": "invalid_response"'));
    expect(text(root)).toContain("serviceTestLogCopied");
  });

  it("shows the model discovery failure log with the provider trace", async () => {
    const root = await openEditor();
    await click(named(root, "serviceDialogDetails"));
    await click(named(root, "providerModelFetch"));
    await settle();
    pending[0].reply({ ok: false, errorCode: "auth", requestCount: 1, status: 401, detail: "bad model key" });
    await settle();
    expect(text(root)).toContain("providerErrorAuth");
    const panel = descendants(root).find((node) => node.props.class === "service-failure-log");
    expect(panel).toBeDefined();
    let log = text(panel!);
    expect(log).toContain("serviceTestLog");
    expect(log).toContain("401");
    await click(named(root, "serviceTestLogRaw"));
    log = text(panel!);
    expect(log).toContain("bad model key");
  });

  it("allows advancing without an API key and only requires a model ID", async () => {
    vi.stubGlobal("HTMLInputElement", Host);
    const root = mount(() => Vue.h(serviceDialog, { open: true, browser: "other" }));
    await click(named(root, presets.templateList()[0].label));
    expect(text(root)).not.toContain("serviceRequired");
    await click(named(root, "serviceNext"));
    expect(text(root)).not.toContain("serviceRequired");
    expect(text(root)).toContain("providerModelRequired");
    expect(focused?.props.id).toBe("service-model");
    await enter(descendants(root).find((node) => node.props.id === "service-model")!, "manual-model");
    await click(named(root, "serviceNext"));
    expect(focused?.props["data-test-connection"]).toBeDefined();
    await click(named(root, "providerTest"));
    await settle();
    expect(pending[0].message).toMatchObject({
      type: "BILAYER_TEST_PROVIDER",
      target: { kind: "draft", provider: { credential: "", model: "manual-model" } },
    });
  });

  it("focuses the service name when the credentials step opens", async () => {
    vi.stubGlobal("HTMLInputElement", Host);
    const root = mount(() => Vue.h(serviceDialog, { open: true, browser: "other" }));
    await click(named(root, presets.templateList()[0].label));
    await Vue.nextTick();
    expect(focused?.props["data-service-name"]).toBeDefined();
  });

  it("focuses the connection test section when the third step opens and shows busy text while testing", async () => {
    vi.stubGlobal("HTMLInputElement", Host);
    const root = mount(() => Vue.h(serviceDialog, { open: true, browser: "other" }));
    await click(named(root, presets.templateList()[0].label));
    const key = descendants(root).find((node) => node.tag === "input" && node.props.type === "password")!;
    await enter(key, "private-key");
    await enter(descendants(root).find((node) => node.props.id === "service-model")!, "manual-model");
    await click(named(root, "serviceNext"));
    expect(focused?.props["data-test-connection"]).toBeDefined();
    await click(named(root, "providerTest"));
    await settle();
    expect(text(root)).toContain("serviceTesting");
    expect(pending[0].message.type).toBe("BILAYER_TEST_PROVIDER");
  });

  it("keeps the dialog on the third step and retries a failed save in place", async () => {
    vi.stubGlobal("HTMLInputElement", Host);
    data.providers = [];
    data.aiProviderId = "";
    settingsStore.providers.value = [];
    settingsStore.settings.value = { aiProviderId: "" };
    const root = mount(() => Vue.h(serviceSettings));
    await click(named(root, "providerAdd"));
    await click(named(root, presets.templateList()[0].label));
    const key = descendants(root).find((node) => node.tag === "input" && node.props.type === "password")!;
    await enter(key, "user-key");
    await enter(descendants(root).find((node) => node.props.id === "service-model")!, "manual-model");
    await click(named(root, "serviceNext"));
    await click(named(root, "providerTest"));
    await settle();
    pending[0].reply({ ok: true, latencyMs: 900 });
    await settle();

    let failWrites = true;
    installBrowser(() => failWrites);
    await click(named(root, "serviceFinish"));
    await settle();
    expect(text(root)).toContain("Step 3 / 3");
    expect(text(root)).toContain("providerWriteFailed");
    const retry = named(root, "serviceRetrySave");
    expect(retry).toBeDefined();

    failWrites = false;
    await click(retry);
    await settle();
    expect(descendants(root).some((node) => node.props.role === "dialog")).toBe(false);
    expect(data.providers).toHaveLength(1);
  });

  it("keeps addition in the three-step dialog after returning from inline editing", async () => {
    const root = await openEditor();
    expect(inlineHeading(root)).toBeDefined();
    await click(named(root, "commonBack"));
    await click(named(root, "providerAdd"));
    expect(descendants(root).some((node) => node.props.role === "dialog")).toBe(true);
    expect(text(root)).toContain("Step 1 / 3");
    await click(named(root, presets.templateList()[0].label));
    expect(text(root)).toContain("Step 2 / 3");
    const key = descendants(root).find((node) => node.tag === "input" && node.props.type === "password")!;
    expect(key).toBeDefined();
    await enter(key, "user-key");
    await enter(descendants(root).find((node) => node.props.id === "service-model")!, "manual-model");
    await click(named(root, "serviceNext"));
    expect(text(root)).toContain("Step 3 / 3");
    await click(named(root, "providerTest"));
    await settle();
    pending[0].reply({ ok: true, latencyMs: 7800 });
    await settle();
    expect(text(root)).toContain("首行 7.8 秒 · 适合字幕翻译");
    expect(named(root, "serviceFinish")).toBeDefined();
    expect(inlineHeading(root)).toBeUndefined();
    expect(writes).not.toHaveBeenCalled();
  });

  it("keeps an inline save failure in place and retries without testing again", async () => {
    const root = await openEditor();
    await click(named(root, "providerTest"));
    await settle();
    pending[0].reply({ ok: true, latencyMs: 900 });
    await settle();
    let failWrites = true;
    installBrowser(() => failWrites);
    const requests = pending.length;
    await click(named(root, "commonSave"));
    await settle();
    expect(text(root)).toContain("providerWriteFailed");
    expect(named(root, "serviceRetrySave")).toBeDefined();
    expect(inlineHeading(root)).toBeDefined();
    expect(data.providers[0]).toMatchObject({ id: "saved-service" });

    failWrites = false;
    await click(named(root, "serviceRetrySave"));
    await settle();
    expect(pending).toHaveLength(requests);
    expect(inlineHeading(root)).toBeUndefined();
    expect(focused).toBe(named(root, "serviceEdit"));
  });

  it("locks the inline editor while saving", async () => {
    const root = await openEditor();
    await click(named(root, "providerTest"));
    await settle();
    pending[0].reply({ ok: true, latencyMs: 900 });
    await settle();
    installBrowser(() => false, true);
    await click(named(root, "commonSave"));
    await settle();
    const save = named(root, "serviceSaving");
    expect(save.props.disabled).toBe(true);
    expect(save.props.busy).toBe(true);
    expect(named(root, "commonCancel").props.disabled).toBe(true);
  });

  it.each([
    [1200, "首行 1.2 秒 · 适合字幕翻译"],
    [4100, "首行 4.1 秒 · 适合字幕翻译"],
    [12000, "首行 12.0 秒 · 偏慢，但在 20 秒窗口内"],
  ])("renders the measured first line %i in the inline edit view and keeps save enabled", async (latencyMs, expected) => {
    const root = await openEditor();
    await click(named(root, "providerTest"));
    await settle();
    pending[0].reply({ ok: true, latencyMs });
    await settle();
    expect(text(root)).toContain(expected);
    expect(named(root, "commonSave").props.disabled).toBe(false);
    expect(writes).not.toHaveBeenCalled();
  });

  it("blocks saving when the measured first line exceeds the 20s window", async () => {
    const root = await openEditor();
    await click(named(root, "providerTest"));
    await settle();
    pending[0].reply({ ok: true, latencyMs: 25000 });
    await settle();
    expect(text(root)).toContain("首行 25.0 秒 · 超过 20 秒首行窗口，实际翻译会失败");
    expect(named(root, "commonSave").props.disabled).toBe(true);
    expect(writes).not.toHaveBeenCalled();
  });

  it("keeps the current model intact while searching candidates and changes it only on selection", async () => {
    const root = await openEditor();
    await click(named(root, "serviceDialogDetails"));
    expect(text(root)).toContain("providerModelsNotFetched");
    await click(named(root, "providerModelFetch"));
    await settle();
    expect(text(root)).toContain("providerModelsRefreshing");
    const twelveModels = [
      "gpt-4.1", "gpt-4.1-mini", "gpt-4.1-nano", "gpt-4o", "gpt-4o-mini",
      "o3", "o3-mini", "o4-mini", "deepseek-chat", "deepseek-reasoner",
      "claude-3-7-sonnet", "qwen-max",
    ];
    pending[0].reply({ ok: true, models: twelveModels });
    await settle();

    const modelInput = descendants(root).find((node) => node.props.id === "service-model")!;
    const searchInput = () => descendants(root).find((node) => node.props.id === "service-model-search")!;
    expect(modelInput.props.value).toBe(data.providers[0].model);
    expect(searchInput().props.role).toBe("combobox");
    expect(searchInput().props["aria-expanded"]).toBe(true);
    expect(focused).toBe(searchInput());

    const options = () => descendants(root).filter((node) => node.props.role === "option");
    const countNode = () => descendants(root).find((node) => "data-model-count" in node.props)!;
    expect(options().map(text)).toEqual(twelveModels);
    expect(text(countNode())).toBe("12");

    await enter(searchInput(), "deepseek");
    expect(options().map(text)).toEqual(["deepseek-chat", "deepseek-reasoner"]);
    expect(text(countNode())).toBe("2 / 12");
    expect(modelInput.props.value).toBe(data.providers[0].model);

    expect(searchInput().props["aria-activedescendant"]).toBeUndefined();
    await keydown(searchInput(), "ArrowDown");
    await keydown(searchInput(), "ArrowDown");
    expect(options()[1].props["data-highlighted"]).toBe(true);
    await keydown(searchInput(), "Enter");
    expect(modelInput.props.value).toBe("deepseek-reasoner");
    expect(descendants(root).some((node) => "data-model-popover" in node.props)).toBe(false);
    expect(text(root)).not.toContain("providerModelsNotFetched");
    const nameInput = descendants(root).find((node) => node.props["data-service-name"] !== undefined)!;
    await enter(nameInput, "Renamed after fetch");
    expect(text(root)).not.toContain("providerModelsNotFetched");

    const toggle = descendants(root).find((node) => "data-model-toggle" in node.props)!;
    await click(toggle);
    expect(searchInput().props["aria-expanded"]).toBe(true);
    expect(options()).toHaveLength(12);
    expect(text(countNode())).toBe("12");
    const selectedOption = options().find((node) => text(node) === "deepseek-reasoner")!;
    expect(selectedOption.props["aria-selected"]).toBe(true);

    await click(named(root, "o3-mini"));
    expect(modelInput.props.value).toBe("o3-mini");
    expect(descendants(root).some((node) => "data-model-popover" in node.props)).toBe(false);

    await click(toggle);
    await enter(searchInput(), "unlikely-model-search");
    expect(options()).toHaveLength(0);
    expect(text(countNode())).toBe("0 / 12");
    expect(text(root)).toContain("providerModelNoMatch");
    expect(modelInput.props.value).toBe("o3-mini");
    await keydown(searchInput(), "Escape");
    expect(descendants(root).some((node) => "data-model-popover" in node.props)).toBe(false);
    expect(modelInput.props.value).toBe("o3-mini");
    expect(focused).toBe(modelInput);
  });
  it.each(["providerTest", "providerModelFetch"])("requests host access during the %s click", async (action) => {
    const root = await openEditor();
    await click(named(root, "serviceDialogDetails"));
    const endpoint = descendants(root).find((node) => node.props.type === "url")!;
    await enter(endpoint, "https://provider.example/v1");
    permissionDeferred = true;
    const clicked = click(named(root, action));
    expect(permissionReplies).toHaveLength(1);
    permissionReplies[0](false);
    await clicked;
    await settle();
    expect(pending).toHaveLength(0);
  });

  it("keeps fetch focus and a single permission request while authorization waits", async () => {
    const root = await openEditor();
    await click(named(root, "serviceDialogDetails"));
    const endpoint = descendants(root).find((node) => node.props.type === "url")!;
    await enter(endpoint, "https://provider.example/v1");
    permissionDeferred = true;
    const fetch = named(root, "providerModelFetch");
    fetch.focus();
    const firstHandler = fetch.props.onClick as (event: unknown) => unknown;
    const secondHandler = fetch.props.onClick as (event: unknown) => unknown;
    firstHandler({ currentTarget: fetch, target: fetch });
    await settle();
    expect(text(fetch)).toContain("providerFetchingShort");
    expect(fetch.props.disabled).toBeUndefined();
    expect(focused).toBe(fetch);
    secondHandler({ currentTarget: fetch, target: fetch });
    await settle();
    expect(permissionReplies).toHaveLength(1);
    expect(focused).toBe(fetch);
    permissionReplies[0](true);
    await settle();
    expect(pending.filter(({ message }) => message.type === "BILAYER_LIST_MODELS")).toHaveLength(1);
    pending[0].reply({ ok: true, models: ["current-model"] });
    await settle();
    expect(focused?.props.id).toBe("service-model-search");
  });
  it("shares a pending model request, retries failure, and ignores a late reply after fields change", async () => {
    const root = await openEditor();
    await click(named(root, "serviceDialogDetails"));
    const fetch = named(root, "providerModelFetch");
    fetch.focus();
    const handler = fetch.props.onClick as (event: unknown) => void;
    handler({ currentTarget: fetch, target: fetch });
    await settle();
    expect(pending).toHaveLength(1);
    expect(text(fetch)).toContain("providerFetchingShort");
    handler({ currentTarget: fetch, target: fetch });
    await settle();
    expect(pending).toHaveLength(1);
    pending[0].reply({ ok: false, errorCode: "auth" });
    await settle();
    expect(text(root)).toContain("providerErrorAuth");
    expect(focused).toBe(fetch);

    const retry = named(root, "settingsRetry");
    retry.focus();
    const retryAction = retry.props.onClick as (event: unknown) => void;
    retryAction({ currentTarget: retry, target: retry });
    await settle();
    expect(pending).toHaveLength(2);
    const endpoint = descendants(root).find((node) => node.props.type === "url")!;
    await enter(endpoint, "https://replacement.test");
    expect(text(fetch)).not.toContain("providerFetchingShort");
    pending[1].reply({ ok: true, models: ["stale-model"] });
    await settle();
    expect(text(root)).not.toContain("stale-model");
    expect(descendants(root).some((node) => "data-model-popover" in node.props)).toBe(false);
  });

  it("does not let an old canceled model request clear a new request pending state", async () => {
    const root = await openEditor();
    await click(named(root, "serviceDialogDetails"));
    let fetch = named(root, "providerModelFetch");
    const invoke = () => (fetch.props.onClick as (event: unknown) => void)({ currentTarget: fetch, target: fetch });
    invoke();
    await settle();
    expect(pending).toHaveLength(1);
    await click(named(root, "commonCancel"));
    await click(named(root, "serviceEdit"));
    await click(named(root, "serviceDialogDetails"));
    fetch = named(root, "providerModelFetch");
    invoke();
    await settle();
    expect(pending).toHaveLength(2);
    expect(text(fetch)).toContain("providerFetchingShort");
    pending[0].reply({ ok: true, models: ["obsolete-model"] });
    await settle();
    expect(text(fetch)).toContain("providerFetchingShort");
    expect(text(root)).not.toContain("obsolete-model");
    pending[1].reply({ ok: true, models: ["current-model"] });
    await settle();
    expect(descendants(root).some((node) => text(node) === "current-model")).toBe(true);
  });
  it.each(["saving", "failed-save"] as const)("keeps late discovery from opening the model menu during or after %s", async (outcome) => {
    const root = await openEditor();
    await click(named(root, "serviceDialogDetails"));
    const fetch = named(root, "providerModelFetch");
    fetch.focus();
    (fetch.props.onClick as (event: unknown) => void)({ currentTarget: fetch, target: fetch });
    await settle();

    await click(named(root, "providerTest"));
    await settle();
    pending[1].reply({ ok: true, latencyMs: 900 });
    await settle();
    saveDeferred = true;
    installBrowser(() => outcome === "failed-save");
    await click(named(root, "commonSave"));
    await settle();
    expect(saveReplies).toHaveLength(1);
    const focusAtSave = focused;

    if (outcome === "saving") {
      pending[0].reply({ ok: true, models: ["late-during-save"] });
      await settle();
      expect(focused).toBe(focusAtSave);
      expect(text(root)).not.toContain("late-during-save");
      saveDeferred = false;
      saveReplies[0]();
      await settle();
    } else {
      saveReplies[0]();
      await settle();
      expect(text(root)).toContain("providerWriteFailed");
      expect(focused).toBe(focusAtSave);
      expect(descendants(root).some((node) => "data-model-popover" in node.props)).toBe(false);
      pending[0].reply({ ok: true, models: ["late-after-failed-save"] });
      await settle();
      expect(focused).toBe(focusAtSave);
      expect(text(root)).not.toContain("late-after-failed-save");
    }
  });
describe("service dialog focus restoration on escape (PA-05)", () => {
  it("restores focus to the title add button after escape", async () => {
    vi.stubGlobal("HTMLInputElement", Host);
    vi.stubGlobal("document", { get activeElement() { return focused; } });
    data.providers = [savedProvider()];
    settingsStore.providers.value = data.providers;
    settingsStore.settings.value = { aiProviderId: data.providers[0].id };
    const root = mount(() => Vue.h(serviceSettings));
    const titleAdd = named(root, "providerAdd");
    await click(titleAdd);

    const dialogEl = descendants(root).find((node) => node.props.role === "dialog")!;
    expect(dialogEl).toBeDefined();
    await escape(dialogEl);

    expect(descendants(root).find((node) => node.props.role === "dialog")).toBeUndefined();
    expect(focused).toBe(titleAdd);
  });
  it("restores focus to the empty state add button after escape", async () => {
    vi.stubGlobal("HTMLInputElement", Host);
    vi.stubGlobal("document", { get activeElement() { return focused; } });
    data.providers = [];
    settingsStore.providers.value = [];
    settingsStore.settings.value = { aiProviderId: "" };
    const root = mount(() => Vue.h(serviceSettings));
    const emptyAdd = descendants(root).find((node) => node.tag === "button" && node.props.class?.includes("service-empty-action"))!;
    expect(emptyAdd).toBeDefined();
    await click(emptyAdd);

    const dialogEl = descendants(root).find((node) => node.props.role === "dialog")!;
    expect(dialogEl).toBeDefined();
    await escape(dialogEl);

    expect(descendants(root).find((node) => node.props.role === "dialog")).toBeUndefined();
    expect(focused).toBe(emptyAdd);
  });
});

});
