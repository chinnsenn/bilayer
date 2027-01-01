import { Host, createHostRenderer } from "../../../tests/runtime/helpers/vueHost";
import { readFileSync } from "node:fs";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import * as Vue from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../../../extension/locales/en.json";
import type { SettingsWriteState } from "../composables/useSettingsStore";
import * as groups from "./groups";
import * as shell from "./shell";
import * as appearance from "./drawerAppearance";

const renderer = createHostRenderer(Host);
function descendants(node: Host): Host[] {
  return node.children.flatMap((child) => [child, ...descendants(child)]);
}
function text(node: Host): string {
  return node.text + node.children.map(text).join("");
}
function groupButton(root: Host, tab: groups.GroupId): Host | undefined {
  const copy: Record<string, string> = en;
  return descendants(root).find((node) => node.props.class === "nav-item"
    && node.children.some((child) => child.props.class === "nav-label" && text(child) === copy[groups.GROUP_META[tab].titleKey]));
}
function click(node: Host | undefined, detail = 1): void {
  const handler = node?.props.onClick;
  if (typeof handler !== "function") throw new Error("Missing click action");
  handler({ detail, currentTarget: node });
}
const passthrough = Vue.defineComponent({
  setup(_props, { slots }) { return () => Vue.h("div", slots.default?.()); },
});
const button = Vue.defineComponent({
  inheritAttrs: false,
  setup(_props, { attrs, slots }) { return () => Vue.h("button", attrs, slots.default?.()); },
});
const mounted: Vue.App[] = [];
afterEach(() => {
  for (const app of mounted.splice(0)) app.unmount();
  vi.unstubAllGlobals();
});
function mount(drawer = false) {
  const writeState = Vue.ref<SettingsWriteState>(null);
  let retries = 0;
  const store = {
    settings: Vue.ref(null), readState: Vue.ref("ready"), writeState,
    retryPending() { retries += 1; },
    setSavedToastPaused: vi.fn<(paused: boolean) => void>(),
  };
  const messages: unknown[] = [];
  const opens: { tab: groups.GroupId; resolve: (result: { ok: boolean }) => void }[] = [];
  const target = Object.assign(new EventTarget(), {
    parent: { postMessage(message: unknown) { messages.push(message); } },
    scrollTo() {},
  });
  let menuOpen = false;
  vi.stubGlobal("window", target);
  vi.stubGlobal("location", {
    search: drawer ? "?drawer=1" : "", href: `https://extension.test/settings.html${drawer ? "?drawer=1" : ""}`,
  });
  vi.stubGlobal("document", { activeElement: null, querySelector: () => menuOpen ? {} : null });
  vi.stubGlobal("Element", Host);
  vi.stubGlobal("addEventListener", target.addEventListener.bind(target));
  vi.stubGlobal("removeEventListener", target.removeEventListener.bind(target));
  const filename = new URL("./App.vue", import.meta.url).pathname;
  const { descriptor } = parse(readFileSync(filename, "utf8"), { filename });
  const compiled = compileScript(descriptor, { id: filename, inlineTemplate: true });
  vi.stubGlobal("history", { pushState: vi.fn(), replaceState: vi.fn() });
  const code = ts.transpileModule(compiled.content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const output: { exports: { default?: Vue.Component } } = { exports: {} };
  const copy: Record<string, string> = en;
  function load(id: string): unknown {
    if (id === "vue") return Vue;
    if (id === "i18next-vue") return {
      useTranslation: () => ({ t: (key: string) => copy[key] ?? key, i18next: { language: "en" } }),
    };
    if (id === "@lucide/vue") return { Maximize2: passthrough, X: passthrough };
    if (id === "@/composables/useSettingsStore") return { useSettingsStore: () => store };
    if (id === "@/lib/runtime") return {
      onSelectSettingsTab: () => () => {}, onGlossaryDrawer: () => () => {}, authorizeSettingsDrawer: async () => ({ ok: false }),
      getProviderHealth: async () => null, onProviderHealthChanged: () => () => {}, retryProvider: async () => null,
      openSettingsPage: (tab: groups.GroupId) => {
        const pending = Promise.withResolvers<{ ok: boolean }>();
        opens.push({ tab, resolve: pending.resolve });
        return pending.promise;
      },
    };
    if (id === "../../../extension/src/providerHealth") return {
      isNewerProviderHealthSnapshot: () => true,
    };
    if (id === "./about/aboutModel") return { readVersion: () => "0.2.0" };
    if (id === "./context") return { SETTINGS_CONTEXT: Symbol("settings-test") };
    if (id === "./drawerAppearance") return appearance;
    if (id === "./groups") return groups;
    if (id === "./shell") return shell;
    if (id.endsWith(".css")) return {};
    if (id.endsWith("BlButton.vue")) return { __esModule: true, default: button };
    if (id.endsWith(".vue")) return { __esModule: true, default: passthrough };
    throw new Error(`Unexpected App dependency: ${id}`);
  }
  new Function("require", "module", "exports", code)(load, output, output.exports);
  if (!output.exports.default) throw new Error("App did not compile");
  const app = renderer.createApp(output.exports.default);
  mounted.push(app);
  const root = new Host("root");
  app.mount(root);
  const ready = messages.shift();
  return { app, root, writeState, target, ready, messages, opens, retries: () => retries, setSavedToastPaused: store.setSavedToastPaused, setMenu: (value: boolean) => { menuOpen = value; } };
}

describe("设置外壳反馈", () => {
  it("提交等待显示Saving而非失败，提交确认与失败重试各自可辨", async () => {
    const view = mount();
    const status = () => descendants(view.root).find((node) => node.props.role === "status");
    expect(status()).toBeUndefined();
    view.writeState.value = "saving";
    await Vue.nextTick();
    expect(text(status()!)).toBe("Saving…");
    expect(descendants(view.root).some((node) => node.props.class === "save-toast settings-toast is-saving")).toBe(true);
    expect(descendants(view.root).some((node) => node.tag === "button" && text(node) === "Retry")).toBe(false);
    view.writeState.value = "saved";
    await Vue.nextTick();
    expect(text(status()!)).toBe("Saved");
    view.writeState.value = "unsaved";
    await Vue.nextTick();
    expect(text(status()!)).toBe(en.settingsUnsaved);
    click(descendants(view.root).find((node) => node.tag === "button" && text(node) === "Retry"));
    expect(view.retries()).toBe(1);
  });

  it("已保存提示仅在指针与焦点都离开后恢复计时", async () => {
    const view = mount();
    view.writeState.value = "saved";
    await Vue.nextTick();
    const toast = descendants(view.root).find((node) => node.props.tabindex === 0)!;
    const send = (name: string, type: string) => {
      const handle = toast.props[name] as (event: unknown) => void;
      handle({ type, currentTarget: { contains: () => false }, relatedTarget: null });
    };

    send("onPointerenter", "pointerenter");
    send("onFocusin", "focusin");
    send("onPointerleave", "pointerleave");
    expect(view.setSavedToastPaused).toHaveBeenLastCalledWith(true);
    send("onPointerenter", "pointerenter");
    send("onFocusout", "focusout");
    expect(view.setSavedToastPaused).toHaveBeenLastCalledWith(true);
    send("onPointerleave", "pointerleave");
    expect(view.setSavedToastPaused).toHaveBeenLastCalledWith(false);
  });

  it("抽屉挂载后发送无设置数据的 READY，并兼容父页只带分组的 SELECT", async () => {
    const view = mount(true);
    expect(view.ready).toEqual({ type: "BILAYER_SETTINGS_DRAWER_READY" });
    const select = (source: object) => view.target.dispatchEvent(Object.assign(new Event("message"), {
      source, data: { type: "BILAYER_SETTINGS_DRAWER_SELECT", tab: "appearance" },
    }));
    select({});
    await Vue.nextTick();
    expect(groupButton(view.root, "subtitles")?.props["aria-current"]).toBe("page");
    select(view.target.parent);
    await Vue.nextTick();
    expect(groupButton(view.root, "appearance")?.props["aria-current"]).toBe("page");
  });

  it("指针关闭保留退场提示，键盘按钮与Esc即时，Esc先让内部弹层处理", async () => {
    const view = mount(true);
    const close = descendants(view.root).find((node) => node.props.class === "drawer-close");
    click(close, 1);
    click(close, 0);
    const escape = () => Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape", isComposing: false });
    view.target.dispatchEvent(escape());
    expect(view.messages).toEqual([
      { type: "BILAYER_SETTINGS_DRAWER_CLOSE", inputMode: "pointer" },
      { type: "BILAYER_SETTINGS_DRAWER_CLOSE", inputMode: "keyboard" },
      { type: "BILAYER_SETTINGS_DRAWER_CLOSE", inputMode: "keyboard" },
    ]);
    view.setMenu(true);
    view.target.dispatchEvent(escape());
    expect(view.messages).toHaveLength(3);
    await Vue.nextTick();
  });
});

describe("抽屉展开完整设置", () => {
  it.each(["subtitles", "ai", "appearance", "data", "about"] as const)("保留当前%s分类，忙态防重，成功后才按指针方式关闭", async (tab) => {
    const view = mount(true);
    click(groupButton(view.root, tab));
    await Vue.nextTick();
    const expand = () => descendants(view.root).find((node) => node.props.class === "drawer-expand");
    expect(text(expand()!)).toBe(en.settingsExpandFull);
    click(expand());
    click(expand());
    await Vue.nextTick();
    expect(view.opens.map((request) => request.tab)).toEqual([tab]);
    expect(view.messages).toEqual([]);
    expect(expand()?.props["aria-busy"]).toBe(true);
    expect(expand()?.props["aria-disabled"]).toBe(true);
    expect(expand()?.props.disabled).toBeUndefined();
    expect(text(expand()!)).toBe(en.settingsExpandFullBusy);
    view.opens[0].resolve({ ok: true });
    await Vue.nextTick();
    expect(view.messages).toEqual([{ type: "BILAYER_SETTINGS_DRAWER_CLOSE", inputMode: "pointer" }]);
  });

  it("打开失败保留抽屉与分类，键盘重试成功才关闭", async () => {
    const view = mount(true);
    click(groupButton(view.root, "ai"));
    await Vue.nextTick();
    click(descendants(view.root).find((node) => node.props.class === "drawer-expand"), 0);
    view.opens[0].resolve({ ok: false });
    await Promise.resolve();
    await Vue.nextTick();
    expect(view.messages).toEqual([]);
    expect(text(descendants(view.root).find((node) => node.props.role === "alert")!)).toBe(en.settingsExpandFullFailed);
    const retry = descendants(view.root).find((node) => node.tag === "button" && text(node) === en.settingsRetry);
    click(retry, 0);
    await Vue.nextTick();
    expect(view.opens.map((request) => request.tab)).toEqual(["ai", "ai"]);
    expect(descendants(view.root).some((node) => node.props.role === "alert")).toBe(false);
    view.opens[1].resolve({ ok: true });
    await Vue.nextTick();
    expect(view.messages).toEqual([{ type: "BILAYER_SETTINGS_DRAWER_CLOSE", inputMode: "keyboard" }]);
  });

  it.each([true, false])("卸载后忽略迟到的打开结果%s，不关闭后继抽屉", async (ok) => {
    const view = mount(true);
    click(descendants(view.root).find((node) => node.props.class === "drawer-expand"));
    view.app.unmount();
    mounted.splice(mounted.indexOf(view.app), 1);
    const next = mount(true);
    view.opens[0].resolve({ ok });
    await Vue.nextTick();
    expect(view.messages).toEqual([]);
    expect(next.messages).toEqual([]);
    expect(next.opens).toEqual([]);
    expect(descendants(next.root).some((node) => node.props.role === "alert")).toBe(false);
    expect(descendants(next.root).find((node) => node.props.class === "drawer-expand")?.props["aria-busy"]).toBe(false);
  });

  it("独立完整页没有抽屉展开或关闭动作", () => {
    const view = mount();
    expect(view.ready).toBeUndefined();
    expect(descendants(view.root).some((node) => node.props.class === "drawer-expand" || node.props.class === "drawer-close")).toBe(false);
  });
});
