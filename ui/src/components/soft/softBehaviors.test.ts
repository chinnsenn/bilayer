import { createHostRenderer, compileSfc } from "../../../../tests/runtime/helpers/vueHost";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as stepper from "./stepper";

class Host {
  props: Record<string, unknown> = {};
  children: Host[] = [];
  parent: Host | null = null;
  ownerDocument: { body: Host } | null = null;
  text = "";
  constructor(public tag: string) {}
  getRootNode() { return this.ownerDocument ?? this; }
  querySelectorAll<T extends Host = Host>(): T[] { return []; }
  getBoundingClientRect() {
    const width = this.props.class === "bl2-segment-face" ? textOf(this).length * 8 + 20 : 200;
    return { left: 0, top: 0, width, height: 36 };
  }
  querySelector(selector: string): Host | null {
    if (selector === '[data-state="checked"] .bl2-segment-face') {
      return findAll(this, (node) => node.props.class === "bl2-segment-face" && node.parent?.props["data-state"] === "checked")[0] ?? null;
    }
    return findAll(this, (node) => node.props.class === selector.replace(/^\./, ""))[0] ?? null;
  }
}
const renderer = createHostRenderer(Host);
const require = createRequire(import.meta.url);
const radioKey = Symbol("radio-group");
const tabsRoot = Vue.defineComponent({
  props: ["modelValue", "orientation", "activationMode", "unmountOnHide"],
  setup(props, { attrs, slots }) {
    Vue.provide(radioKey, props);
    return () => Vue.h("div", { ...attrs, "data-model-value": props.modelValue }, slots.default?.() ?? []);
  },
});
const radioItem = Vue.defineComponent({
  props: ["value", "disabled"],
  setup(props, { attrs, slots }) {
    const group = Vue.inject<{ modelValue?: string }>(radioKey)!;
    return () => Vue.h("button", {
      ...attrs,
      "data-state": props.value === group.modelValue ? "checked" : "unchecked",
      disabled: props.disabled,
    }, slots.default?.() ?? []);
  },
});
const tabsList = Vue.defineComponent({ setup(_props, { attrs, slots }) { return () => Vue.h("div", attrs, slots.default?.() ?? []); } });
const tabsTrigger = Vue.defineComponent({
  props: ["value", "disabled"],
  setup(props, { attrs, slots }) { return () => Vue.h("button", { ...attrs, "data-value": props.value, disabled: props.disabled }, slots.default?.() ?? []); },
});
const tabsContent = Vue.defineComponent({
  props: ["value"],
  setup(props, { attrs, slots }) { return () => Vue.h("div", { ...attrs, "data-value": props.value }, slots.default?.() ?? []); },
});
const passThrough = (tag: string) => Vue.defineComponent({
  inheritAttrs: false,
  setup(_props, { attrs, slots }) { return () => Vue.h(tag, attrs, slots.default?.() ?? []); },
});
const portalTarget = Vue.ref<Host | null>(null);
const reka = {
  RadioGroupRoot: tabsRoot, RadioGroupItem: radioItem,
  RadioGroupIndicator: Vue.defineComponent({ setup: (_props, { slots }) => () => Vue.h("span", slots.default?.() ?? []) }),
  TabsRoot: tabsRoot, TabsList: tabsList, TabsTrigger: tabsTrigger, TabsContent: tabsContent,
  SelectRoot: passThrough("div"), SelectTrigger: passThrough("button"), SelectValue: passThrough("span"),
  SelectIcon: passThrough("span"), SelectPortal: passThrough("div"), SelectContent: passThrough("div"),
  SelectViewport: passThrough("div"), SelectGroup: passThrough("div"), SelectLabel: passThrough("span"),
  SelectItem: passThrough("div"), SelectItemText: passThrough("span"), SelectItemIndicator: passThrough("span"),
  SelectScrollUpButton: passThrough("button"), SelectScrollDownButton: passThrough("button"),
  useForwardProps: (props: unknown) => Vue.computed(() => props),
  TooltipProvider: passThrough("div"), TooltipRoot: passThrough("div"), TooltipTrigger: passThrough("button"),
  TooltipPortal: passThrough("div"), TooltipContent: passThrough("div"), TooltipArrow: passThrough("span"),
};
const icon = (name: string) => Vue.defineComponent({ setup: (_props, { attrs }) => () => Vue.h("svg", { ...attrs, "data-icon": name }) });
const icons = { Check: icon("check"), ChevronDown: icon("down"), ChevronRight: icon("right"), ChevronUp: icon("up"), Ellipsis: icon("ellipsis"), Info: icon("info"), TriangleAlert: icon("alert"), X: icon("close") };

const buttonStub = Vue.defineComponent({
  inheritAttrs: false,
  setup(_props, { attrs, slots }) { return () => Vue.h("button", attrs, slots.default?.() ?? []); },
});
const theme = { useSoftTheme: () => ({ language: Vue.ref("en"), portalTarget, surface: Vue.ref("page") }) };
const loaded = new Map<string, Vue.Component>();
function component(relative: string): Vue.Component {
  const filename = fileURLToPath(new URL(relative, import.meta.url));
  const existing = loaded.get(filename);
  if (existing) return existing;
  const code = compileSfc(filename);
  const output = { exports: {} as { default: Vue.Component } };
  const loadModule = (id: string): unknown => {
    if (id === "vue") return Vue;
    if (id === "reka-ui") return reka;
    if (id === "@lucide/vue") return icons;
    if (id === "./BlButton.vue" || id === "@/components/soft/BlButton.vue") return { __esModule: true, default: buttonStub };
    if (id === "./stepper") return stepper;
    if (id === "./theme") return theme;
    return require(id);
  };
  new Function("require", "module", "exports", code)(loadModule, output, output.exports);
  loaded.set(filename, output.exports.default);
  return output.exports.default;
}
function mount(view: Vue.Component, props: Record<string, unknown> = {}) {
  const root = new Host("root");
  const app = renderer.createApp(view, props);
  app.mount(root);
  return { root, app };
}
function findAll(node: Host, predicate: (candidate: Host) => boolean, out: Host[] = []): Host[] {
  if (predicate(node)) out.push(node);
  node.children.forEach((child) => findAll(child, predicate, out));
  return out;
}
function textOf(node: Host): string { return node.text + node.children.map(textOf).join(""); }
function widthOf(node: Host): string {
  const style = node.props.style;
  if (!style || typeof style !== "object" || !("width" in style)) throw new Error("missing indicator width");
  return String(style.width);
}
async function flush(): Promise<void> { for (let index = 0; index < 5; index++) await Vue.nextTick(); }

afterEach(() => {
  portalTarget.value = null;
  vi.unstubAllGlobals();
});

describe("soft component semantics", () => {
  it("exposes selected menu buttons as pressed without repeating visible hints", () => {
    const view = mount(component("./BlMenuRow.vue"), { label: "Second subtitle", hint: "Japanese", selected: true });
    try {
      const button = findAll(view.root, (node) => node.tag === "button")[0]!;
      expect(button.props["aria-pressed"]).toBe(true);
      expect(button.props["aria-describedby"]).toBeUndefined();
      expect(textOf(button)).toContain("Japanese");
    } finally { view.app.unmount(); }
  });

  it("locks prompt close while busy and keeps its live region mounted", () => {
    const view = mount(component("./BlPrompt.vue"), {
      title: "Working", message: "Please wait", closeLabel: "Close", busy: true,
    });
    try {
      const copy = findAll(view.root, (node) => node.props.class === "bl2-prompt-copy")[0]!;
      const close = findAll(view.root, (node) => node.tag === "button")[0]!;
      expect(copy.props.role).toBe("status");
      expect(copy.props["aria-live"]).toBe("polite");
      expect(copy.props["aria-busy"]).toBe(true);
      expect(close.props.disabled).toBe(true);
    } finally { view.app.unmount(); }
  });

  it("uses a success-specific pill state and icon", () => {
    const view = mount(component("./BlPill.vue"), { text: "Saved", state: "success" });
    try {
      const pill = findAll(view.root, (node) => node.props.class === "bl2-pill")[0]!;
      expect(pill.props["data-state"]).toBe("success");
      expect(findAll(pill, (node) => node.props["data-icon"] === "check")).toHaveLength(1);
    } finally { view.app.unmount(); }
  });

  it("allows stepper values to be announced politely", () => {
    const view = mount(component("./BlStepper.vue"), {
      modelValue: 2, min: 0, max: 4, step: 1,
      decreaseLabel: "Decrease", increaseLabel: "Increase", ariaLive: "polite",
    });
    try {
      const output = findAll(view.root, (node) => node.tag === "output")[0]!;
      expect(output.props["aria-live"]).toBe("polite");
    } finally { view.app.unmount(); }
  });

  it("closes an open select on Escape without leaking the key to an outer dialog", async () => {
    const portal = new Host("portal");
    portal.ownerDocument = { body: portal };
    portalTarget.value = portal;
    vi.stubGlobal("MutationObserver", class { observe(): void {} disconnect(): void {} });
    const escape = vi.fn();
    const updates: boolean[] = [];
    const view = mount(component("./BlSelect.vue"), {
      defaultOpen: true, options: [], onEscapeKeyDown: escape, "onUpdate:open": (open: boolean) => updates.push(open),
    });
    try {
      await flush();
      const content = findAll(view.root, (node) => node.props["data-bl2-part"] === "select-content")[0]!;
      let prevented = false;
      let stopped = false;
      (content.props.onKeydownCapture as (event: unknown) => void)({
        key: "Escape", preventDefault: () => { prevented = true; }, stopImmediatePropagation: () => { stopped = true; },
      });
      expect(escape).toHaveBeenCalledTimes(1);
      expect(updates).toEqual([false]);
      expect(prevented).toBe(true);
      expect(stopped).toBe(true);
    } finally { view.app.unmount(); portalTarget.value = null; }
  });

  it("closes a tooltip on Escape without bubbling to its containing dialog", async () => {
    const portal = new Host("portal");
    portal.ownerDocument = { body: portal };
    portalTarget.value = portal;
    const escape = vi.fn();
    const updates: boolean[] = [];
    const view = mount(component("./BlTooltip.vue"), {
      text: "Help", defaultOpen: true, onEscapeKeyDown: escape, "onUpdate:open": (open: boolean) => updates.push(open),
    });
    try {
      const content = findAll(view.root, (node) => node.props["data-bl2-part"] === "tooltip")[0]!;
      let prevented = false;
      let stopped = false;
      (content.props.onKeydown as (event: unknown) => void)({
        key: "Escape", preventDefault: () => { prevented = true; }, stopImmediatePropagation: () => { stopped = true; },
      });
      expect(escape).toHaveBeenCalledTimes(1);
      expect(updates).toEqual([false]);
      expect(prevented).toBe(true);
      expect(stopped).toBe(true);
    } finally { view.app.unmount(); portalTarget.value = null; }
  });

  it("keeps uncontrolled tabs on an enabled option when choices arrive or change", async () => {
    const items = Vue.ref<readonly { value: string; label: string; disabled?: boolean }[]>([]);
    const Tabs = component("./BlTabs.vue");
    const root = new Host("root");
    const app = renderer.createApp({ render: () => Vue.h(Tabs, { items: items.value }) });
    app.mount(root);
    try {
      items.value = [{ value: "first", label: "First" }, { value: "second", label: "Second" }];
      await flush();
      const tabRoot = findAll(root, (node) => node.props["data-bl2-part"] === "tabs")[0]!;
      expect(tabRoot.props["data-model-value"]).toBe("first");
      items.value = [{ value: "second", label: "Second", disabled: false }];
      await flush();
      expect(tabRoot.props["data-model-value"]).toBe("second");
    } finally { app.unmount(); }
  });
});

describe("BlSegmented active indicator measurement", () => {
  it("remeasures when the active option label changes without a count change", async () => {
    vi.stubGlobal("Element", Host);
    vi.stubGlobal("ResizeObserver", class {
      constructor(private readonly callback: () => void) {}
      observe(): void { this.callback(); }
      disconnect(): void {}
    });
    vi.stubGlobal("document", { fonts: { ready: Promise.resolve() } });
    const options = Vue.ref<readonly { value: string; label: string }[]>([{ value: "one", label: "A" }]);
    const Segmented = component("./BlSegmented.vue");
    const root = new Host("root");
    const app = renderer.createApp({ render: () => Vue.h(Segmented, { modelValue: "one", options: options.value }) });
    app.mount(root);
    try {
      await flush();
      const thumb = () => findAll(root, (node) => node.props.class === "bl2-segment-thumb")[0]!;
      const before = widthOf(thumb());
      options.value = [{ value: "one", label: "A much wider option" }];
      await flush();
      expect(widthOf(thumb())).not.toBe(before);
    } finally { app.unmount(); }
  });

  it("normalizes thumb coordinates back to unzoomed CSS pixels under CSS zoom", async () => {
    class ZoomedHost extends Host {
      offsetWidth = 200;
      offsetHeight = 36;
      override getBoundingClientRect() {
        if (this.props.class === "bl2-segment-face") {
          return { left: 26, top: 12, width: 160, height: 64 };
        }
        return { left: 20, top: 10, width: 400, height: 72 };
      }
    }
    vi.stubGlobal("Element", ZoomedHost);
    vi.stubGlobal("ResizeObserver", class {
      constructor(private readonly callback: () => void) {}
      observe(): void { this.callback(); }
      disconnect(): void {}
    });
    vi.stubGlobal("document", { fonts: { ready: Promise.resolve() } });
    const Segmented = component("./BlSegmented.vue");
    const zoomedRenderer = Vue.createRenderer<ZoomedHost, ZoomedHost>({
      createElement: (tag) => new ZoomedHost(tag),
      createText: (text) => Object.assign(new ZoomedHost("#text"), { text }),
      createComment: () => new ZoomedHost("#comment"),
      setText(node, text) { node.text = text; },
      setElementText(node, text) { node.text = text; node.children = []; },
      parentNode: (node) => node.parent as ZoomedHost | null,
      nextSibling: (node) => (node.parent?.children[node.parent.children.indexOf(node) + 1] as ZoomedHost | undefined) ?? null,
      patchProp(node, key, _previous, value) { node.props[key] = value; },
      insert(node, parent, anchor) {
        if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1);
        node.parent = parent;
        const index = anchor ? parent.children.indexOf(anchor) : -1;
        if (index === -1) parent.children.push(node);
        else parent.children.splice(index, 0, node);
      },
      remove(node) {
        if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1);
        node.parent = null;
      },
    });
    const root = new ZoomedHost("root");
    const app = zoomedRenderer.createApp({
      render: () => Vue.h(Segmented, { modelValue: "one", options: [{ value: "one", label: "Upper line" }] }),
    });
    app.mount(root);
    try {
      await flush();
      const thumb = findAll(root, (node) => node.props.class === "bl2-segment-thumb")[0]!;
      expect(thumb.props.style).toEqual({
        translate: "3px 1px",
        width: "80px",
        height: "32px",
      });
    } finally { app.unmount(); }
  });
});
