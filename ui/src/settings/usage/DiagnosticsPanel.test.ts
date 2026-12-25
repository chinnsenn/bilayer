import { createHostRenderer, compileSfc } from "../../../../tests/runtime/helpers/vueHost";
import zhCn from "../../../../extension/locales/zh_CN.json";
import * as Vue from "vue";
import { describe, expect, it, vi } from "vitest";
import * as paging from "./paging";
import type { DiagnosticCluster } from "../../../../extension/src/diagnosticsTypes";
import * as triage from "./triage";

class Host {
  props: Record<string, unknown> = {};
  children: Host[] = [];
  parent: Host | null = null;
  text = "";
  constructor(public tag: string) {}
  scrollIntoView(options?: ScrollIntoViewOptions): void { this.props.scrollOptions = options; }
}

const renderer = createHostRenderer(Host);

const stub = (tag: string) => Vue.defineComponent({
  name: tag,
  inheritAttrs: false,
  setup(_, { attrs, slots }) {
    return () => Vue.h(tag, attrs, slots.default?.({ control: {} }));
  },
});

const translations: Record<string, string> = zhCn;
const t = (key: string, options?: Record<string, unknown>) => {
  const pluralKey = typeof options?.count === "number" ? `${key}_${options.count === 1 ? "one" : "other"}` : undefined;
  const text = (pluralKey && translations[pluralKey])
    ?? translations[key]
    ?? (typeof options?.defaultValue === "string" ? options.defaultValue : key);
  return Object.entries(options ?? {}).reduce((result, [name, value]) => result.replaceAll(`{{${name}}}`, String(value)), text);
};

function mountPanel(clusters: DiagnosticCluster[] = [], options: { summaries?: Array<{ id: number }>; counts?: { all: number; normal: number; abnormal: number; pending: number }; matchingCounts?: { all: number; normal: number; abnormal: number; pending: number }; submittedSearch?: string; historyVisible?: boolean; enabled?: boolean; version?: number } = {}) {
  const exportScope = vi.fn(async () => {});
  const controller = {
    filter: Vue.ref("all"),
    draftSearch: Vue.ref(options.submittedSearch ?? ""),
    submittedSearch: Vue.ref(options.submittedSearch ?? ""),
    list: Vue.shallowRef({
      ...paging.initialListState(),
      version: options.version ?? 1,
      total: 2,
      counts: options.counts ?? { all: 2, normal: 1, abnormal: 1, pending: 0 },
      matchingCounts: options.matchingCounts ?? { all: 2, normal: 1, abnormal: 1, pending: 0 },
      summaries: options.summaries ?? [{ id: 1 }, { id: 2 }],
      clusters,
    }),
    selectedId: Vue.ref(null),
    detail: Vue.shallowRef(null),
    relatedAttempts: Vue.shallowRef([]),
    detailUnavailable: Vue.ref(false),
    detailState: Vue.ref("idle"),
    hasUpdates: Vue.ref(false),
    enabled: Vue.ref(options.enabled ?? true),
    preferenceKnown: Vue.ref(true),
    storageError: Vue.ref(null),
    notice: Vue.ref<{ kind: string; key: string } | null>(null),
    exporting: Vue.ref(false),
    loading: Vue.ref(false),
    loadingKind: Vue.ref(null),
    startHistory: vi.fn(),
    nativeSavePanel: false,
    selectRecord: vi.fn(async () => {}),
    retryDetail: vi.fn(async () => {}),
    clearDetail: vi.fn(),
    loadMore: vi.fn(async () => {}),
    refreshNow: vi.fn(async () => {}),
    submitSearch: vi.fn(),
    setCapture: vi.fn(async () => {}),
    exportScope,
    clearAll: vi.fn(async () => {}),
  };

  const filename = new URL("./DiagnosticsPanel.vue", import.meta.url).pathname;
  const code = compileSfc(filename);
  const output = { exports: {} as { default: Vue.Component } };
  new Function("require", "exports", "module", code)((id: string) => {
    if (id === "vue") return Vue;
    if (id === "i18next-vue") return { useTranslation: () => ({ t, i18next: { language: "zh_CN" } }) };
    if (id === "./paging") return paging;
    if (id === "./triage") return triage;
    if (id === "./detailView") return { formatRecordTime: (at: unknown) => String(at), formatSiteName: (id: string | null) => id === 'youtube' ? 'YouTube' : '' };
    if (id === "../groups/dataView") return { refreshKeepingPosition: vi.fn(async () => {}) };
    if (id.includes("BlConfirmDialog")) return stub("bl-confirm-dialog");
    if (id.includes("BlButton")) return stub("bl-button");
    if (id.includes("BlNotice")) {
      return Vue.defineComponent({
        props: ["state", "message"],
        setup(props, { slots }) {
          return () => Vue.h("bl-notice", { state: props.state, message: props.message }, [
            props.message ?? "",
            slots.default?.(),
            slots.action?.(),
          ]);
        },
      });
    }
    return stub("stub-comp");
  }, output.exports, output);

  const root = new Host("root");
  const historyVisible = Vue.ref(options.historyVisible ?? false);
  const app = renderer.createApp({
    render: () => Vue.h(output.exports.default, {
      diagnostics: controller, historyVisible: historyVisible.value,
      "onUpdate:historyVisible": (value: boolean) => { historyVisible.value = value; if (value) controller.startHistory(); },
    }),
  });
  app.mount(root);
  return { root, controller, exportScope, unmount: () => app.unmount() };
}

function findAll(node: Host, predicate: (n: Host) => boolean, out: Host[] = []): Host[] {
  if (predicate(node)) out.push(node);
  for (const child of node.children) findAll(child, predicate, out);
  return out;
}

function textOf(node: Host): string {
  return (node.text + node.children.map(textOf).join("")).trim();
}

describe("DiagnosticsPanel 主面与高级诊断", () => {
  it("按最近异常原因进入高级诊断，只筛选所选原因", async () => {
    const cluster: DiagnosticCluster = { key: "http_error:transient", reason: "http_error", classification: "transient",
      stage: "dispatched", count: 3, latestAt: 2_000_000_000_000, latestSiteId: "youtube", queryTerm: "http_error" };
    const { root, controller, unmount } = mountPanel([cluster]);
    try {
      const row = findAll(root, (node) => node.props.class === "problem-row")[0]!;
      expect(textOf(row)).toContain("HTTP 请求失败");
      expect(textOf(row)).toContain("YouTube");
      expect(textOf(row)).toContain("3 次");
      expect(textOf(root)).not.toContain(zhCn.diagnosticsDeveloperMode);
      (row.props.onClick as (event: { currentTarget: Host }) => void)({ currentTarget: row });
      await Vue.nextTick();
      expect(controller.filter.value).toBe("abnormal");
      expect(controller.draftSearch.value).toBe("http_error");
      expect(controller.submitSearch).toHaveBeenCalledOnce();
      expect(controller.startHistory).toHaveBeenCalledOnce();
      expect(textOf(root)).toContain(zhCn.diagnosticsAdvancedTitle);
      expect(textOf(root)).not.toContain(zhCn.diagnosticsProblemsHeading);
    } finally { unmount(); }
  });
  it("主面不挂载请求和原始导出，打开高级诊断后可以搜索", async () => {
    const { root, controller, unmount } = mountPanel([], { enabled: false });
    try {
      expect(textOf(root)).toContain(zhCn.diagnosticsNoRecentProblems);
      expect(findAll(root, (node) => node.props["data-open-history"] !== undefined)).toHaveLength(0);
      expect(findAll(root, (node) => node.props["data-diagnostic-search"] !== undefined)).toHaveLength(0);
      const toggle = findAll(root, (node) => node.props["data-history-toggle"] !== undefined)[0]!;
      (toggle.props.onClick as (event: { currentTarget: Host }) => void)({ currentTarget: toggle });
      await Vue.nextTick();
      expect(controller.startHistory).toHaveBeenCalledOnce();
      expect(findAll(root, (node) => node.props["data-diagnostic-search"] !== undefined)).toHaveLength(1);
      expect(textOf(root)).toContain(zhCn.diagnosticsDeveloperMode);
      expect(textOf(root)).not.toContain(zhCn.diagnosticsExportRawFile);
    } finally { unmount(); }
  });
});

describe("DiagnosticsPanel 零匹配恢复", () => {
  it("无聚簇的搜索零匹配仍可清除搜索和分类并polite播报，不覆盖失败或无历史状态", async () => {
    const { root, controller, unmount } = mountPanel([], {
      summaries: [], counts: { all: 4, normal: 2, abnormal: 2, pending: 0 },
      matchingCounts: { all: 0, normal: 0, abnormal: 0, pending: 0 }, submittedSearch: "no-hit", historyVisible: true,
    });
    try {
      const clear = findAll(root, (node) => node.tag === "bl-button")
        .find((node) => textOf(node) === zhCn.diagnosticsNoResultsClear);
      expect(clear).toBeDefined();
      (clear!.props.onClick as () => void)();
      await Vue.nextTick();
      await Vue.nextTick();
      expect(controller.draftSearch.value).toBe("");
      expect(controller.filter.value).toBe("all");
      expect(controller.submitSearch).toHaveBeenCalledTimes(1);
      const status = findAll(root, (node) => node.props.role === "status" && node.props["aria-live"] === "polite").map(textOf);
      expect(textOf(root)).toContain(zhCn.diagnosticsEmpty);
      expect(status).toContain(zhCn.diagnosticsNoResultsClear);
    } finally { unmount(); }
  });

  it("分类零匹配有清除入口；无搜索、无匹配但无历史则保留无历史状态", async () => {
    const filtered = mountPanel([], {
      summaries: [], counts: { all: 3, normal: 0, abnormal: 3, pending: 0 },
      matchingCounts: { all: 0, normal: 0, abnormal: 0, pending: 0 }, historyVisible: true,
    });
    try {
      filtered.controller.filter.value = "normal";
      await Vue.nextTick();
      expect(findAll(filtered.root, (node) => node.tag === "bl-button")
        .some((node) => textOf(node) === zhCn.diagnosticsNoResultsClear)).toBe(true);
    } finally { filtered.unmount(); }

    const empty = mountPanel([], {
      summaries: [], counts: { all: 0, normal: 0, abnormal: 0, pending: 0 },
      matchingCounts: { all: 0, normal: 0, abnormal: 0, pending: 0 }, historyVisible: true,
    });
    try {
      expect(textOf(empty.root)).toContain(zhCn.diagnosticsNoHistory);
      expect(findAll(empty.root, (node) => node.tag === "bl-button")
        .some((node) => textOf(node) === zhCn.diagnosticsNoResultsClear)).toBe(false);
    } finally { empty.unmount(); }
  });
});
describe("DiagnosticsPanel 导出与原始导出二次确认", () => {
  it("按唯一记录 ID 计算已加载范围，并显示导出进度与完成反馈", async () => {
    const { root, controller, unmount } = mountPanel([], { historyVisible: true, summaries: [{ id: 1 }, { id: 1 }, { id: 2 }] });
    try {
      expect(textOf(root)).toContain(zhCn.diagnosticsLoadedCount.replace("{{p1}}", "2"));
      controller.exporting.value = true;
      await Vue.nextTick();
      expect(textOf(root)).toContain(zhCn.diagnosticsExportProgress);
      controller.exporting.value = false;
      controller.notice.value = { kind: "info", key: "diagnosticsExportComplete" };
      await Vue.nextTick();
      expect(textOf(root)).toContain(zhCn.diagnosticsExportComplete);
    } finally { unmount(); }
  });
});
describe("DiagnosticsPanel 导出与原始导出二次确认", () => {
  it("默认导出按钮直接触发 shareable 模式且不打开危险确认框", async () => {
    const { root, exportScope, unmount } = mountPanel();
    const buttons = findAll(root, (n) => n.tag === "bl-button");
    const defaultExportBtn = buttons.find((b) => textOf(b) === zhCn.diagnosticsExport);
    expect(defaultExportBtn).toBeDefined();
    (defaultExportBtn!.props.onClick as () => void)();
    await Vue.nextTick();
    expect(exportScope).toHaveBeenCalledTimes(1);
    expect(exportScope).toHaveBeenCalledWith({ filter: "all", search: "" }, "shareable");
    const dialogs = findAll(root, (n) => n.tag === "bl-confirm-dialog");
    expect(dialogs.every((d) => !d.props.open)).toBe(true);
    unmount();
  });

  it("原始导出按钮先弹确认框，取消零导出，确认后才触发 raw 模式", async () => {
    const { root, exportScope, unmount } = mountPanel([], { historyVisible: true });
    const buttons = findAll(root, (n) => n.tag === "bl-button");
    const rawExportBtn = buttons.find((b) => textOf(b) === zhCn.diagnosticsExportRawFile);
    expect(rawExportBtn).toBeDefined();

    // Click raw export -> opens confirm dialog, does NOT export yet
    (rawExportBtn!.props.onClick as (e: { currentTarget: unknown }) => void)({ currentTarget: rawExportBtn });
    await Vue.nextTick();
    expect(exportScope).not.toHaveBeenCalled();

    const dialogs = findAll(root, (n) => n.tag === "bl-confirm-dialog");
    const rawDialog = dialogs.find((d) => d.props.open === true);
    expect(rawDialog).toBeDefined();

    // Cancel -> closes dialog, still zero export
    (rawDialog!.props["onUpdate:open"] as (v: boolean) => void)(false);
    await Vue.nextTick();
    expect(exportScope).not.toHaveBeenCalled();

    // Re-open and confirm -> triggers raw export
    (rawExportBtn!.props.onClick as (e: { currentTarget: unknown }) => void)({ currentTarget: rawExportBtn });
    await Vue.nextTick();
    const reopened = findAll(root, (n) => n.tag === "bl-confirm-dialog").find((d) => d.props.open === true);
    expect(reopened).toBeDefined();
    await (reopened!.props.onConfirm as () => Promise<void> | void)();
    await Vue.nextTick();
    expect(exportScope).toHaveBeenCalledTimes(1);
    expect(exportScope).toHaveBeenCalledWith(undefined, "raw");
    unmount();
  });
});
