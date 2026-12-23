import { compileSfc } from "../../../../tests/runtime/helpers/vueHost";
import { readFileSync } from "node:fs";
import * as Vue from "vue";
import { describe, expect, it, vi } from "vitest";
import { createDefaultSettings } from "../../../../extension/src/settingsDefaults";
import * as dataView from "./dataView";
import type { DetailState } from "../usage/useDiagnostics";

class FocusDocument {
  body = new Host("body");
  documentElement = new Host("html");
  activeElement: Host = this.body;
  private listeners = new Map<string, Set<(event: { target: Host }) => void>>();
  defaultView = {
    addEventListener: (type: string, listener: (event: { target: Host }) => void) => this.addEventListener(type, listener),
    removeEventListener: (type: string, listener: (event: { target: Host }) => void) => this.removeEventListener(type, listener),
    blur: () => { for (const listener of this.listeners.get("blur") ?? []) listener({ target: this.activeElement }); },
  };
  addEventListener(type: string, listener: (event: { target: Host }) => void): void {
    const group = this.listeners.get(type) ?? new Set();
    group.add(listener);
    this.listeners.set(type, group);
  }
  removeEventListener(type: string, listener: (event: { target: Host }) => void): void {
    this.listeners.get(type)?.delete(listener);
  }
  focus(target: Host): void {
    this.activeElement = target;
    for (const listener of this.listeners.get("focusin") ?? []) listener({ target });
  }
}
class Host {
  props: Record<string, unknown> = {};
  style: { display?: string } = {};
  children: Host[] = [];
  parent: Host | null = null;
  ownerDocument: FocusDocument | null = null;
  text = "";
  constructor(public tag: string) { Vue.markRaw(this); }
  getAttribute(name: string): string | null {
    return this.props[name] === undefined ? null : String(this.props[name]);
  }
  setOwnerDocument(document: FocusDocument | null): void {
    this.ownerDocument = document;
    for (const child of this.children) child.setOwnerDocument(document);
  }
  focus(): void { this.ownerDocument?.focus(this); }
  querySelector<T extends Host = Host>(selector: string): T | null {
    return this.querySelectorAll<T>(selector)[0] ?? null;
  }
  querySelectorAll<T extends Host = Host>(selector: string): T[] {
    const [, attribute, value] = selector.match(/^\[([^=\]]+)(?:="([^"]+)")?\]$/) ?? [];
    const result: Host[] = [];
    const visit = (node: Host) => {
      const actual = node.props[attribute ?? ""];
      if (attribute && (value === undefined ? actual !== undefined : String(actual) === value)) result.push(node);
      node.children.forEach(visit);
    };
    visit(this);
    return result as T[];
  }
  contains(target: Host): boolean {
    return target === this || this.children.some((child) => child.contains(target));
  }
}
const renderer = Vue.createRenderer<Host, Host>({
  createElement: (tag) => new Host(tag),
  createText: (text) => Object.assign(new Host("#text"), { text }),
  createComment: () => new Host("#comment"),
  setText(node, text) { node.text = text; },
  setElementText(node, text) { node.text = text; node.children = []; },
  parentNode: (node) => node.parent,
  nextSibling: (node) => node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
  patchProp(node, key, _previous, value) { node.props[key] = value; },
  insert(node, parent, anchor) {
    if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1);
    node.parent = parent;
    node.setOwnerDocument(parent.ownerDocument);
    const index = anchor ? parent.children.indexOf(anchor) : -1;
    if (index === -1) parent.children.push(node);
    else parent.children.splice(index, 0, node);
  },
  remove(node) {
    const document = node.ownerDocument;
    if (document && node.contains(document.activeElement)) document.activeElement = document.body;
    if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1);
    node.parent = null;
  },
});

const pass = Vue.defineComponent({ setup(_props, { slots }) { return () => Vue.h("div", slots.default?.() ?? []); } });
/* 通知与按钮桩件把状态、文案和动作挂成可断言的 prop，保留 action 插槽 */
const noticeStub = Vue.defineComponent({
  props: ["state", "message", "announce", "compact"],
  setup(props, { slots }) {
    return () => Vue.h("notice", { state: props.state, message: props.message }, slots.action?.() ?? []);
  },
});
const buttonStub = Vue.defineComponent({
  props: ["variant", "disabled"],
  emits: ["click"],
  setup(props, { emit, slots }) {
    return () => Vue.h("button", { variant: props.variant, onClick: (event: unknown) => emit("click", event) }, slots.default?.() ?? []);
  },
});
const detailStub = Vue.defineComponent({
  props: ["record", "relatedAttempts", "highlightCueId", "fromHistory", "captureEnabled", "captureKnown", "captureError"],
  emits: ["back", "navigate", "openRelated"],
  setup(props, { emit }) {
    return () => Vue.h("detail", {
      recordId: String((props.record as { id?: unknown } | null)?.id ?? ""),
      highlightCueId: props.highlightCueId ?? null,
      fromHistory: props.fromHistory,
      onNavigate: (group: string) => emit("navigate", group),
    }, [Vue.h("h2", { "data-diagnostic-detail-heading": "", tabindex: "-1" }, "detail title"),
      Vue.h("button", { "data-related-attempt": "", onClick: () => emit("openRelated", "13") }, "related attempt"),
      Vue.h("button", { "data-diagnostic-back": "", onClick: () => emit("back") }, "back")]);
  },
});
const diagnosticsPanelStub = Vue.defineComponent({
  props: ["diagnostics", "historyVisible"],
  emits: ["open", "update:historyVisible"],
  setup(props, { emit }) {
    // This renderer stub erases the component prop generic; controller is the controlled fixture created in mount().
    const controller = props.diagnostics as { list: { value: { summaries: Array<{ id: number }> } } };
    return () => Vue.h("diagnostics-panel", [
      Vue.h("button", { "data-history-toggle": "", onClick: () => emit("update:historyVisible", !props.historyVisible) }, "history"),
      ...(props.historyVisible ? [
        Vue.h("input", { "data-diagnostic-search": "", type: "search" }),
        ...(controller.list.value.summaries.some((record) => String(record.id) === "12")
          ? [Vue.h("button", { "data-diagnostic-id": "12", onClick: () => emit("open", "12") }, "record 12")]
          : []),
      ] : []),
    ]);
  },
});

const t = (key: string) => key;

function mount(state: DetailState, options: { selectedId?: string | null; drawer?: { token: string; primary: { id: number; generation: number; task: "translation" | "annotation" }; cueId?: string } } = {}) {
  const settings = Vue.ref(createDefaultSettings("zh-CN"));
  const store = { settings, apply: vi.fn(async () => {}) };
  const controller = {
    enabled: Vue.ref(false),
    preferenceKnown: Vue.ref(true),
    notice: Vue.ref(null),
    startHistory: vi.fn(),
    detail: Vue.shallowRef<{ id: number } | null>(null),
    selectedId: Vue.ref<string | null>(options.selectedId === undefined ? "12" : options.selectedId),
    relatedAttempts: Vue.shallowRef([]),
    detailState: Vue.ref<DetailState>(state),
    detailUnavailable: Vue.ref(state === "unavailable"),
    retryDetail: vi.fn(async () => {}),
    selectRecord: vi.fn(async (id: string | number) => {
      controller.selectedId.value = String(id);
      if (String(id) !== "12") controller.list.value = { ...controller.list.value, summaries: [] };
    }),
    clearDetail: vi.fn(() => { controller.selectedId.value = null; controller.detail.value = null; }),
    refreshNow: vi.fn(async () => {}),
    list: Vue.shallowRef({ summaries: [{ id: 12 }], generation: 0 }),
  };

  const drawerDiagnostic = Vue.shallowRef(options.drawer ?? null);
  const filename = new URL("./DataGroup.vue", import.meta.url).pathname;
  const code = compileSfc(filename);
  const output = { exports: {} as { default: Vue.Component } };
  const load = (id: string): unknown => {
    if (id === "vue") return Vue;
    if (id === "i18next-vue") return { useTranslation: () => ({ t, i18next: { language: "en" } }) };
    if (id === "../context") return { useSettingsContext: () => ({ store, selectGroup: vi.fn(), drawerDiagnostic, consumeDrawerDiagnostic: () => { const value = drawerDiagnostic.value; drawerDiagnostic.value = null; return value; } }) };
    if (id === "@/lib/runtime") return { queryDiagnostics: vi.fn(async () => ({ ok: true, records: [] })) };
    if (id === "./dataView") return dataView;
    if (id === "../usage/useDiagnostics") return { useDiagnostics: () => controller };
    if (id.endsWith("BlNotice.vue")) return { __esModule: true, default: noticeStub };
    if (id.endsWith("BlButton.vue")) return { __esModule: true, default: buttonStub };
    if (id.endsWith("DiagnosticsPanel.vue")) return { __esModule: true, default: diagnosticsPanelStub };
    if (id.endsWith("DiagnosticDetail.vue")) return { __esModule: true, default: detailStub };
    if (id.endsWith(".vue")) return { __esModule: true, default: pass };
    throw new Error(`Unexpected SFC dependency: ${id}`);
  };
  new Function("require", "module", "exports", code)(load, output, output.exports);
  const document = new FocusDocument();
  const root = new Host("root");
  root.ownerDocument = document;

  const app = renderer.createApp(output.exports.default);
  app.mount(root);
  const all = (node: Host = root): Host[] => node.children.flatMap((child) => [child, ...all(child)]);
  const nodes = (tag: string) => all().filter((node) => node.tag === tag);
  const text = () => all().map((node) => node.text).join(" ");
  const setSelection = (id: string | null, state: DetailState = "loading", detail: { id: number } | null = null) => {
    controller.selectedId.value = id;
    controller.detailState.value = state;
    controller.detail.value = detail;
  };
  return { controller, document, root, all, nodes, text, setSelection, dispose: () => app.unmount() };
}

describe("详情占位态", () => {
  it("loading 只在没有正文时显示读取中", () => {
    const view = mount("loading");
    try {
      expect(view.text()).toContain("diagnosticsLoadingDetail");
      expect(view.nodes("notice")).toHaveLength(0);
    } finally { view.dispose(); }
  });

  it("传输失败显示错误通知与重读动作，重读不自行退出详情", async () => {
    const view = mount("error");
    try {
      const notices = view.nodes("notice");
      expect(notices).toHaveLength(1);
      expect(notices[0]?.props.state).toBe("error");
      expect(notices[0]?.props.message).toBe("diagnosticsDetailLoadFailed");
      expect(view.text()).toContain("diagnosticsDetailRetry");
      const click = view.nodes("button").find((node) => node.children.some((child) => child.text === "diagnosticsDetailRetry"));
      expect(click, "retry button").toBeDefined();
      await (click!.props.onClick as () => Promise<void>)();
      expect(view.controller.retryDetail).toHaveBeenCalledTimes(1);
      expect(view.controller.clearDetail).not.toHaveBeenCalled();
      expect(view.controller.detailState.value).toBe("error");
    } finally { view.dispose(); }
  });

  it("not_found 走记录不可用通知，不给重读", () => {
    const view = mount("unavailable");
    try {
      const notices = view.nodes("notice");
      expect(notices).toHaveLength(1);
      expect(notices[0]?.props.state).toBe("warning");
      expect(notices[0]?.props.message).toBe("diagnosticsDetailFailed");
      expect(view.text()).not.toContain("diagnosticsDetailRetry");
      expect(view.text()).not.toContain("diagnosticsLoadingDetail");
    } finally { view.dispose(); }
  });

  it("重读成功后正文替换占位，不再渲染任何占位通知或读取中", async () => {
    const view = mount("error");
    try {
      view.controller.detail.value = { id: 12 };
      view.controller.detailState.value = "success";
      await Vue.nextTick();
      expect(view.nodes("notice")).toHaveLength(0);
      expect(view.text()).not.toContain("diagnosticsLoadingDetail");
      expect(view.nodes("detail")[0]?.props.recordId).toBe("12");
    } finally { view.dispose(); }
  });
});
describe("详情焦点与列表返回", () => {
  it("opens a related diagnostic attempt through the selected-record controller", async () => {
    const view = mount("success", { selectedId: "12" });
    try {
      view.controller.detail.value = { id: 12 };
      await Vue.nextTick();
      const related = view.root.querySelector<Host>("[data-related-attempt]")!;

      (related.props.onClick as () => void)();
      await Vue.nextTick();
      expect(view.controller.selectRecord).toHaveBeenCalledWith("13", 0);
      expect(view.controller.selectedId.value).toBe("13");
    } finally { view.dispose(); }
  });
  it("opens details from request history and restores the original row", async () => {
    const view = mount("loading", { selectedId: null });
    try {
      (view.root.querySelector<Host>("[data-history-toggle]")!.props.onClick as () => void)();
      await Vue.nextTick();
      const row = view.root.querySelector<Host>('[data-diagnostic-id="12"]')!;
      row.focus();
      (row.props.onClick as () => void)();
      await Vue.nextTick();
      await Vue.nextTick();
      expect(view.document.activeElement).toBe(view.root.querySelector("[data-diagnostic-back]"));

      view.controller.detail.value = { id: 12 };
      view.controller.detailState.value = "success";
      await Vue.nextTick();
      await Vue.nextTick();
      expect(view.document.activeElement).toBe(view.root.querySelector("[data-diagnostic-detail-heading]"));
      expect(view.nodes("detail")[0]?.props.fromHistory).toBe(true);

      (view.root.querySelector<Host>("[data-diagnostic-back]")!.props.onClick as () => void)();
      await Vue.nextTick();
      await Vue.nextTick();
      expect(view.document.activeElement?.props["data-diagnostic-id"]).toBe("12");
    } finally { view.dispose(); }
  });

  it("用户已移焦后占位被正文替换不夺走外部焦点", async () => {
    const view = mount("loading", { selectedId: null });
    try {
      (view.root.querySelector<Host>("[data-history-toggle]")!.props.onClick as () => void)();
      await Vue.nextTick();
      const row = view.root.querySelector<Host>('[data-diagnostic-id="12"]')!;
      row.focus();
      (row.props.onClick as () => void)();
      await Vue.nextTick();
      const elsewhere = new Host("input");
      elsewhere.ownerDocument = view.document;
      elsewhere.focus();
      view.controller.detail.value = { id: 12 };
      view.controller.detailState.value = "success";
      await Vue.nextTick();
      await Vue.nextTick();
      expect(view.document.activeElement).toBe(elsewhere);
    } finally { view.dispose(); }
  });

  it("删除记录或不在加载页时返回搜索入口", async () => {
    const view = mount("loading", { selectedId: null });
    try {
      (view.root.querySelector<Host>("[data-history-toggle]")!.props.onClick as () => void)();
      await Vue.nextTick();
      view.setSelection("12", "unavailable");
      view.controller.list.value = { ...view.controller.list.value, summaries: [] };
      await Vue.nextTick();
      (view.root.querySelector<Host>("[data-diagnostic-back]")!.props.onClick as () => void)();
      await Vue.nextTick();
      await Vue.nextTick();
      expect(view.document.activeElement?.props["data-diagnostic-search"]).toBe("");
    } finally { view.dispose(); }
  });
});
describe("抽屉定位", () => {
  it("按授权时的 generation 直接打开详情，并透传定位 cueId", async () => {
    const view = mount("loading", { drawer: {
      token: "request-1", primary: { id: 12, generation: 0, task: "translation" }, cueId: "cue-7",
    } });
    try {
      expect(view.controller.selectRecord).toHaveBeenCalledWith(12, 0);
      await Vue.nextTick();
      expect(view.text()).toContain("diagnosticsLoadingDetail");
      view.controller.detail.value = { id: 12 };
      view.controller.detailState.value = "success";
      await Vue.nextTick();
      expect(view.nodes("detail")[0]?.props.highlightCueId).toBe("cue-7");
      expect(view.nodes("detail")[0]?.props.fromHistory).toBe(false);
      (view.root.querySelector<Host>("[data-diagnostic-back]")!.props.onClick as () => void)();
      await Vue.nextTick();
      await Vue.nextTick();
      expect(view.document.activeElement?.props["data-history-toggle"]).toBe("");
      expect(view.controller.refreshNow).not.toHaveBeenCalled();
    } finally { view.dispose(); }
  });

describe("数据组设置备份归属", () => {
  it("不再渲染设置备份卡", () => {
    const source = readFileSync(new URL("./DataGroup.vue", import.meta.url), "utf8");
    expect(source).not.toContain("SettingsTransferCard");
  });
});
});
