// [INPUT]: 依赖 ServiceDialog SFC 与 vueHost 轻量渲染器。
// [OUTPUT]: 验证首次添加服务时本地缓存开关读取当前设置及写入失败提示与重试不重复保存服务。
// [POS]: ui/src/settings/services 的组件回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { Host, compileSfc } from "../../../../tests/runtime/helpers/vueHost";
import * as Vue from "vue";
import { describe, expect, it, vi } from "vitest";

const renderer = Vue.createRenderer<Host, Host>({
  createElement: (tag) => new Host(tag),
  createText: (text) => Object.assign(new Host("#text"), { text }),
  createComment: () => new Host("#comment"),
  setText(node, text) { node.text = text; },
  setElementText(node, text) { node.text = text; node.children = []; },
  parentNode: (node) => node.parent,
  nextSibling: (node) => node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
  patchProp(node, key, _prev, value) { node.props[key] = value; },
  insert(node, parent, anchor) {
    node.parent = parent;
    const index = anchor ? parent.children.indexOf(anchor) : -1;
    if (index >= 0) parent.children.splice(index, 0, node);
    else parent.children.push(node);
  },
  remove(node) {
    const parent = node.parent;
    if (!parent) return;
    const index = parent.children.indexOf(node);
    if (index >= 0) parent.children.splice(index, 1);
    node.parent = null;
  },
});

const wrap = (tag: string) => Vue.defineComponent({
  inheritAttrs: false,
  setup(_props, { slots, attrs }) {
    return () => Vue.h(tag, attrs, [slots.default?.(), slots.control?.(), slots.footer?.()].flat().filter(Boolean));
  },
});

function mountDialog(options: { initialMode: "session" | "local"; failFirstWrite?: boolean }) {
  const step = Vue.ref(3);
  const tested = Vue.ref(true);
  const busy = Vue.ref(false);
  const saving = Vue.ref(false);
  const saveError = Vue.ref("");
  const save = vi.fn(async () => true);
  const readStoredSettings = vi.fn(async () => ({ aiCacheMode: options.initialMode }));
  let writeCount = 0;
  const writeSettings = vi.fn(async () => {
    writeCount += 1;
    if (options.failFirstWrite && writeCount === 1) throw new Error("storage_unavailable");
  });
  const closed = vi.fn();
  const saved = vi.fn();

  const filename = new URL("./ServiceDialog.vue", import.meta.url).pathname;
  const code = compileSfc(filename);
  const output = { exports: {} as { default: Vue.Component } };
  const load = (id: string): unknown => {
    if (id === "vue") return Vue;
    if (id === "i18next-vue") return { useTranslation: () => ({ t: (k: string) => k }) };
    if (id === "@/lib/storage") return { readStoredSettings, writeSettings };
    if (id === "./serviceDialog") {
      return {
        useServiceDialog: () => ({
          step, busy, saving, tested, saveError,
          draft: Vue.shallowRef({ templateId: "openai" }),
          open: () => { step.value = 3; saveError.value = ""; },
          close: () => {},
          goTo: (s: number) => { step.value = s; },
          pickTemplate: () => {},
          runTest: async () => {},
          save,
        }),
      };
    }
    if (id === "./ServiceForm.vue") {
      return {
        __esModule: true,
        default: Vue.defineComponent({
          setup(_p, { expose }) {
            expose({ validate: () => true, focusName: () => {}, focusTest: () => {} });
            return () => Vue.h("service-form");
          },
        }),
      };
    }
    if (id === "./ServiceTemplatePicker.vue") return { __esModule: true, default: wrap("picker") };
    if (id.endsWith("BlButton.vue")) {
      return {
        __esModule: true,
        default: Vue.defineComponent({
          props: ["disabled", "busy", "variant", "size"],
          emits: ["click"],
          setup(props, { slots, emit }) {
            return () => Vue.h("button", { disabled: props.disabled, onClick: () => emit("click") }, slots.default?.() ?? []);
          },
        }),
      };
    }
    if (id.endsWith("BlSwitch.vue")) {
      return {
        __esModule: true,
        default: Vue.defineComponent({
          props: ["modelValue", "disabled", "ariaLabel"],
          emits: ["update:modelValue"],
          setup(props, { emit }) {
            return () => Vue.h("switch", {
              modelValue: props.modelValue,
              onToggle: (v: boolean) => emit("update:modelValue", v),
            });
          },
        }),
      };
    }
    if (id.endsWith("BlCard.vue")) return { __esModule: true, default: wrap("card") };
    if (id.endsWith("BlDialog.vue")) return { __esModule: true, default: wrap("dialog") };
    if (id.endsWith("BlSettingRow.vue")) return { __esModule: true, default: wrap("setting-row") };
    if (id.endsWith("BlTag.vue")) return { __esModule: true, default: wrap("tag") };
    throw new Error(`Unexpected dependency: ${id}`);
  };
  new Function("require", "module", "exports", code)(load, output, output.exports);
  const root = new Host("root");
  const app = renderer.createApp(output.exports.default, {
    open: true,
    firstService: true,
    browser: "other",
    "onUpdate:open": closed,
    onSaved: saved,
  });
  app.mount(root);
  const all = (n: Host = root): Host[] => n.children.flatMap((c) => [c, ...all(c)]);
  return { root, all, save, readStoredSettings, writeSettings, saveError, closed, saved, dispose: () => app.unmount() };
}

describe("ServiceDialog local cache toggle", () => {
  it("initializes toggle from stored aiCacheMode", async () => {
    const view = mountDialog({ initialMode: "session" });
    try {
      await Promise.resolve();
      await Vue.nextTick();
      expect(view.readStoredSettings).toHaveBeenCalledWith(["aiCacheMode"]);
      const toggle = view.all().find((n) => n.tag === "switch");
      expect(toggle?.props.modelValue).toBe(false);
    } finally {
      view.dispose();
    }
  });

  it("shows saveError when persisting aiCacheMode fails and retries without saving provider twice", async () => {
    const view = mountDialog({ initialMode: "local", failFirstWrite: true });
    try {
      await Promise.resolve();
      await Vue.nextTick();
      const finishBtn = view.all().find((n) => n.tag === "button" && n.children.some((c) => c.text.includes("serviceFinish")));
      expect(finishBtn).toBeDefined();
      await (finishBtn!.props.onClick as () => Promise<void>)();
      await Promise.resolve();
      await Promise.resolve();
      await Vue.nextTick();
      expect(view.save).toHaveBeenCalledTimes(1);
      expect(view.writeSettings).toHaveBeenCalledTimes(1);
      expect(view.saveError.value).toBe("providerWriteFailed");
      expect(view.closed).not.toHaveBeenCalled();

      await Vue.nextTick();
      const retryBtn = view.all().find((n) => n.tag === "button" && n.children.some((c) => c.text.includes("serviceRetrySave")));
      expect(retryBtn).toBeDefined();
      await (retryBtn!.props.onClick as () => Promise<void>)();
      await Promise.resolve();
      await Promise.resolve();
      await Vue.nextTick();
      expect(view.save).toHaveBeenCalledTimes(1);
      expect(view.writeSettings).toHaveBeenCalledTimes(2);
      expect(view.closed).toHaveBeenCalledWith(false);
      expect(view.saved).toHaveBeenCalledTimes(1);
    } finally {
      view.dispose();
    }
  });
});
