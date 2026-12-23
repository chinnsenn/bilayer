import { createHostRenderer, compileSfc } from "../../../../tests/runtime/helpers/vueHost";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import * as providerOps from "../../settings/services/providerOps";
import * as cacheModel from "../../settings/cache/cacheModel";
import * as paging from "../../settings/usage/paging";
import * as triage from "../../settings/usage/triage";
import * as dataView from "../../settings/groups/dataView";
import { useCacheStats } from "../../settings/cache/useCacheStats";
import type { Provider, ProviderMutation } from "../../../../extension/src/settingsTypes";
import { createProviderMutations } from "../../../../extension/src/background/provider_mutations";
import type { DiagnosticsController } from "../../settings/usage/useDiagnostics";

const mocks = vi.hoisted(() => ({ mutateProvider: vi.fn(), getCacheStats: vi.fn(), runCacheAction: vi.fn() }));
vi.mock("@/lib/runtime", () => ({ getCacheStats: mocks.getCacheStats, mutateProvider: mocks.mutateProvider }));
vi.mock("../../settings/cache/cacheActions", () => ({ runCacheAction: mocks.runCacheAction }));

let focused: Host | null = null;
class Host {
  props: Record<string, unknown> = {};
  style: { display?: string } = {};
  children: Host[] = [];
  parent: Host | null = null;
  text = "";

  constructor(public tag: string) {}

  get isConnected(): boolean {
    return this.tag === "root" || Boolean(this.parent?.isConnected);
  }

  focus(): void {
    focused = this;
  }

  querySelector(selector: string): Host | undefined {
    return descendants(this).find((node) => node.props[selector.slice(1, -1)] !== undefined);
  }
}
function descendants(node: Host): Host[] {
  return node.children.flatMap((child) => [child, ...descendants(child)]);
}
function text(node: Host): string {
  return node.text + node.children.map(text).join("");
}
const renderer = createHostRenderer(Host);
const pass = Vue.defineComponent({
  setup(_props, { slots }) {
    return () => Vue.h("div", slots.default?.({ control: {} }));
  },
});
const empty = Vue.defineComponent({ setup: () => () => null });
const rootKey = Symbol("alert-root");
const alertRoot = Vue.defineComponent({
  props: ["open"],
  setup(props, { slots }) {
    Vue.provide(rootKey, props);
    return () => Vue.h("div", slots.default?.());
  },
});
function event(): Event {
  return new Event("dialog", { cancelable: true });
}
// 只提供 Reka 生命周期/事件出口，关闭与焦点决策仍由真实确认组件处理。
const alertContent = Vue.defineComponent({
  inheritAttrs: false,
  setup(_props, { attrs, slots }) {
    const root = Vue.inject<{ open: boolean }>(rootKey)!;
    Vue.watch(() => root.open, async (open, previous) => {
      if (!open && !previous) return;
      await Vue.nextTick();
      const handler = open ? attrs.onOpenAutoFocus : attrs.onCloseAutoFocus;
      (handler as ((event: Event) => void) | undefined)?.(event());
    }, { immediate: true });
    return () => root.open ? Vue.h("section", { ...attrs, role: "alertdialog" }, slots.default?.()) : null;
  },
});
const require = createRequire(import.meta.url);
let store: {
  settings: Vue.Ref<{ aiProviderId: string; aiCacheMode: string }>;
  providers: Vue.Ref<Provider[]>;
  apply: Mock;
  reload: Mock;
};
const components = new Map<string, Vue.Component>();
const translations = {
  useTranslation: () => ({
    t: (key: string, options?: { p1?: unknown }) => key === "diagnosticsRecentOccurrence"
      ? String(options?.p1 ?? "") : key,
    i18next: { language: "en" },
  }),
};
function component(relative: string): Vue.Component {
  const filename = fileURLToPath(new URL(relative, import.meta.url));
  const cached = components.get(filename);
  if (cached) return cached;
  const code = compileSfc(filename);
  const output = { exports: {} as { default: Vue.Component } };
  const load = (id: string): unknown => {
    if (id === "vue") return Vue;
    if (id === "i18next-vue") return translations;
    if (id === "../context") return { useSettingsContext: () => ({ store }) };
    if (id === "./providerOps") return providerOps;
    if (id === "./presets") return { providerEndpointLabel: (endpoint: unknown) => (typeof endpoint === "string" ? endpoint : "") };
    if (id === "./cacheModel") return cacheModel;
    if (id === "./paging") return paging;
    if (id === "./triage") return triage;
    if (id === "./detailView") return {
      formatRecordTime: (at: unknown) => String(at),
      formatSiteName: (site: unknown) => site === "youtube" ? "YouTube" : "",
    };
    if (id === "../groups/dataView") return dataView;
    if (id === "./theme") return { useSoftTheme: () => ({ portalTarget: Vue.shallowRef(new Host("root")) }) };
    if (id === "reka-ui") {
      return {
        Primitive: Vue.defineComponent({
          props: ["as", "asChild"],
          setup(props, { slots }) {
            return () => Vue.h(props.as ?? "button", slots.default?.());
          },
        }),
        AlertDialogRoot: alertRoot,
        AlertDialogPortal: pass,
        AlertDialogOverlay: empty,
        AlertDialogContent: alertContent,
        AlertDialogTitle: pass,
        AlertDialogDescription: pass,
        // 真实实现把声明过的 emits 重新包成 on* 监听；测试替身只需覆盖 Switch 的这一条
        useForwardPropsEmits: (props: Record<string, unknown>, emit: (name: string, value?: unknown) => void) =>
          Vue.computed(() => ({ ...props, "onUpdate:modelValue": (value: unknown) => emit("update:modelValue", value) })),
        SwitchRoot: Vue.defineComponent({
          props: ["modelValue", "disabled"],
          emits: ["update:modelValue"],
          setup(props, { attrs, emit }) {
            return () => Vue.h("button", {
              ...attrs,
              type: "button",
              disabled: props.disabled || undefined,
              "aria-checked": props.modelValue,
              value: props.modelValue,
              onClick: () => { if (!props.disabled) emit("update:modelValue", !props.modelValue); },
            });
          },
        }),
        SwitchThumb: empty,
      };
    }
    if (id.endsWith(".vue")) {
      const name = id.split("/").at(-1)!;
      if (name === "ServiceDialog.vue") return { __esModule: true, default: empty };
      if (name === "BlNotice.vue") {
        return { __esModule: true, default: Vue.defineComponent({
          props: ["message"],
          setup(props, { slots }) {
            // 动作插槽要真实渲染：读取失败的“重新读取”就是从这里出去的
            return () => Vue.h("div", [Vue.h("p", props.message), slots.action?.()]);
          },
        }) };
      }
      const real: Record<string, string> = {
        "BlButton.vue": "./BlButton.vue",
        "BlConfirmDialog.vue": "./BlConfirmDialog.vue",
        "BlInput.vue": "./BlInput.vue",
        "BlSettingRow.vue": "./BlSettingRow.vue",
        "BlSwitch.vue": "./BlSwitch.vue",
        "DiagnosticsCaptureRow.vue": "../../settings/usage/DiagnosticsCaptureRow.vue",
      };
      if (real[name]) return { __esModule: true, default: component(real[name]) };
      return { __esModule: true, default: pass };
    }
    return require(id);
  };
  new Function("require", "module", "exports", code)(load, output, output.exports);
  components.set(filename, output.exports.default);
  return output.exports.default;
}
const mounted: Vue.App[] = [];
function mount(view: Vue.Component, props: Record<string, unknown> = {}): Host {
  const host = new Host("root");
  const app = renderer.createApp(view, props);
  app.mount(host);
  mounted.push(app);
  return host;
}
function named(root: Host, label: string): Host {
  const node = descendants(root).find((node) => node.tag === "button" && text(node).replace(/…$/, "").trim() === label);
  expect(node, `button ${label}`).toBeDefined();
  return node!;
}
function dialog(root: Host): Host {
  const node = descendants(root).find((node) => node.props.role === "alertdialog");
  expect(node, "dangerous action must open an alertdialog").toBeDefined();
  return node!;
}
async function flush(): Promise<void> {
  for (let index = 0; index < 10; index++) await Vue.nextTick();
}
async function click(node: Host, focus = true): Promise<void> {
  if (node.props.disabled) return;
  if (focus) node.focus();
  const ev = event();
  Object.defineProperty(ev, "currentTarget", { value: node });
  for (const handler of [node.props.onClickCapture, node.props.onClick].flat()) {
    if (handler) (handler as (event: Event) => void)(ev);
    if (ev.defaultPrevented) break;
  }
  await flush();
}
async function escape(root: Host): Promise<void> {
  (dialog(root).props.onEscapeKeyDown as (event: Event) => void)(event());
  await flush();
}
function provider(id: string): Provider {
  return {
    id, name: id, endpoint: "https://api.example.com/v1", credential: "private", model: "model",
    apiKind: "chat_completions", streamMode: "auto",
    headers: [], modelParameters: { temperature: 0.2, top_p: null, max_tokens: null },
  };
}
let saved: Provider[];
function diagnostics(): DiagnosticsController {
  const list = Vue.shallowRef({ ...paging.initialListState(), total: 2,
    counts: { all: 2, normal: 2, abnormal: 0, pending: 0 } });
  const notice = Vue.ref<DiagnosticsController["notice"]["value"]>(null);
  return {
    list, notice, filter: Vue.ref("all"), draftSearch: Vue.ref(""), submittedSearch: Vue.ref(""),
    selectedId: Vue.ref(null), detail: Vue.shallowRef(null), relatedAttempts: Vue.shallowRef([]),
    detailUnavailable: Vue.ref(false), detailState: Vue.ref<DiagnosticsController["detailState"]["value"]>("idle"),
    hasUpdates: Vue.ref(false), enabled: Vue.ref(true),
    preferenceKnown: Vue.ref(true), storageError: Vue.ref(null), exporting: Vue.ref(false), loading: Vue.ref(false),
    loadingKind: Vue.ref(null),
    historyStarted: Vue.ref(true),
    // 非 Safari 构建：面板不渲染保存面板说明，与 Chrome/Firefox 产物一致。
    nativeSavePanel: false,
    selectRecord: vi.fn(), retryDetail: vi.fn(), clearDetail: vi.fn(), loadMore: vi.fn(), refreshNow: vi.fn(), submitSearch: vi.fn(),
    startHistory: vi.fn(),
    setCapture: vi.fn(), exportScope: vi.fn(),
    clearAll: vi.fn(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 50);
      await promise;
      list.value = { ...list.value, total: 0, counts: { all: 0, normal: 0, abnormal: 0, pending: 0 } };
      notice.value = null;
    }),
  };
}
beforeEach(() => {
  vi.useFakeTimers();
  saved = [provider("current"), provider("demo")];
  store = {
    settings: Vue.ref({ aiProviderId: "current", aiCacheMode: "session" }),
    providers: Vue.ref([...saved]),
    apply: vi.fn(async () => true),
    reload: vi.fn(async () => { store.providers.value = [...saved]; }),
  };
  const mutations = createProviderMutations({
    runtime: {
      runtime: {},
      storage: { local: {
        get: (_keys: unknown, reply: (value: unknown) => void) => reply({
          providers: saved, aiProviderId: store.settings.value.aiProviderId,
        }),
        set: (update: { providers: Provider[]; aiProviderId: string }, reply: () => void) => {
          setTimeout(() => {
            saved = update.providers;
            store.settings.value.aiProviderId = update.aiProviderId;
            reply();
          }, 50);
        },
      } },
    } as unknown as typeof chrome,
    isAllowedSender: () => true,
  });
  mocks.mutateProvider.mockImplementation((operation: ProviderMutation) => mutations.handle({ operation }, {}));
  mocks.getCacheStats.mockResolvedValue({ ok: true, bytes: 0, subtitleCount: 0, episodeCount: 0 });
  mocks.runCacheAction.mockImplementation(async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, 50);
    await promise;
    return { ok: true };
  });
});
afterEach(() => {
  mounted.splice(0).forEach((app) => app.unmount());
  focused = null;
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("service deletion confirmation", () => {
  function services(): Host {
    return mount(component("../../settings/services/ServiceSettings.vue"));
  }
  it("opens a modal outside the service list and initially focuses cancel", async () => {
    const root = services();
    await click(named(root, "serviceDelete"));
    const modal = dialog(root);
    const list = descendants(root).find((node) => node.tag === "ul")!;
    expect(descendants(list)).not.toContain(modal);
    expect(focused).toBe(named(modal, "commonCancel"));
    expect(mocks.mutateProvider).not.toHaveBeenCalled();
  });
  it.each(["cancel", "escape"])("%s keeps the service and restores the trigger focus", async (action) => {
    const root = services();
    const trigger = named(root, "serviceDelete");
    await click(trigger);
    dialog(root);
    if (action === "cancel") await click(named(dialog(root), "commonCancel"));
    else await escape(root);
    expect(descendants(root).some((node) => node.props.role === "alertdialog")).toBe(false);
    expect(saved.map((item) => item.id)).toEqual(["current", "demo"]);
    expect(mocks.mutateProvider).not.toHaveBeenCalled();
    expect(focused).toBe(trigger);
  });
  it("keeps both actions disabled until deletion finishes, then removes the service and closes", async () => {
    const root = services();
    await click(named(root, "serviceDelete"));
    await click(named(dialog(root), "serviceDelete"));
    expect(named(dialog(root), "commonCancel").props.disabled).toBe(true);
    // 忙态按钮写"正在删除"，仍是同一个危险动作
    expect(named(dialog(root), "serviceDeleting").props["aria-busy"]).toBe(true);
    await escape(root);
    dialog(root);
    await vi.advanceTimersByTimeAsync(50);
    await flush();
    expect(saved.map((item) => item.id)).toEqual(["demo"]);
    expect(text(root)).not.toContain("current");
    expect(descendants(root).some((node) => node.props.role === "alertdialog")).toBe(false);
  });
  it("keeps failure in the dialog and allows retry without losing the service", async () => {
    mocks.mutateProvider.mockRejectedValueOnce(new Error("storage failed"));
    const root = services();
    await click(named(root, "serviceDelete"));
    await click(named(dialog(root), "serviceDelete"));
    expect(text(dialog(root))).toContain("serviceDeleteFailed");
    expect(saved.map((item) => item.id)).toEqual(["current", "demo"]);
    await click(named(dialog(root), "settingsRetry"));
    await vi.advanceTimersByTimeAsync(50);
    await flush();
    expect(saved.map((item) => item.id)).toEqual(["demo"]);
    expect(descendants(root).some((node) => node.props.role === "alertdialog")).toBe(false);
  });
});

describe("cache usage and limits", () => {
  function cacheView(): Host {
    return mount(component("../../settings/cache/CacheSettings.vue"), { cache: useCacheStats(() => "session") });
  }
  function localSettings(): void {
    Object.assign(store.settings.value, { aiCacheMode: "local", aiCacheRetentionDays: 30, aiCacheMaxMiB: 256 });
  }
  function numberField(root: Host, id: string): Host {
    const node = descendants(root).find((item) => item.tag === "input" && item.props["aria-labelledby"] === id);
    expect(node, `number field ${id}`).toBeDefined();
    return node!;
  }
  it("formats B, KiB and MiB visibly while exposing the full unit to assistive tech", async () => {
    mocks.getCacheStats.mockResolvedValue({ ok: true, bytes: 293, subtitleCount: 8, episodeCount: 6 });
    const root = cacheView();
    await flush();
    const line = descendants(root).find((node) => node.props.class === "cache-usage-line");
    expect(text(line!)).toContain("293 B");
    expect(text(line!)).toContain("cacheBytesUnit");
    mocks.getCacheStats.mockResolvedValue({ ok: true, bytes: 1234, subtitleCount: 8, episodeCount: 6 });
    const kilo = cacheView();
    await flush();
    const kiloLine = descendants(kilo).find((node) => node.props.class === "cache-usage-line");
    expect(text(kiloLine!)).toContain("1.2 KiB");
    expect(text(kiloLine!)).toContain("cacheKibibytesUnit");
    mocks.getCacheStats.mockResolvedValue({ ok: true, bytes: 1_048_576, subtitleCount: 8, episodeCount: 6 });
    const mega = cacheView();
    await flush();
    const megaLine = descendants(mega).find((node) => node.props.class === "cache-usage-line");
    expect(text(megaLine!)).toContain("1 MiB");
    expect(text(megaLine!)).toContain("cacheMebibytesUnit");
    expect(text(line!)).toContain("cacheVideosUnit");
    expect(text(line!)).toContain("cacheSubtitlesUnit");
    expect(descendants(root).some((node) => node.props["aria-busy"] === "true")).toBe(false);
  });
  it("indicates when the configured cache cap may evict older entries", async () => {
    localSettings();
    mocks.getCacheStats.mockResolvedValue({ ok: true, bytes: 256 * 1_048_576, subtitleCount: 8, episodeCount: 6 });
    const root = cacheView();
    await flush();
    expect(text(root)).toContain("cacheCapacityReached");
  });
  it("读取中给出独立状态，不先写 0", async () => {
    mocks.getCacheStats.mockReturnValue(Promise.withResolvers<unknown>().promise);
    const root = cacheView();
    await flush();
    expect(text(root)).toContain("cacheUsageLoading");
    expect(text(root)).not.toContain("0 cacheBytesUnit");
    expect(descendants(root).some((node) => node.props["aria-busy"] === "true")).toBe(true);
  });
  it("读取失败显示未知与原因，不显示 0", async () => {
    mocks.getCacheStats.mockResolvedValue({ ok: false, errorCode: "storage_idb" });
    const root = cacheView();
    await flush();
    expect(text(root)).toContain("aiCacheStorageError");
    expect(text(root)).not.toContain("cacheBytesUnit");
  });
  it("summarizes local limits and reveals their inputs on demand", async () => {
    localSettings();
    const root = cacheView();
    await flush();
    expect(text(root)).toContain("30 days · 256 MiB");
    expect(descendants(root).some((node) => node.tag === "input" && node.props.type === "number")).toBe(false);
    await click(named(root, "cacheLimitsAdjust"));
    expect(numberField(root, "cache-retention-title").props.value).toBe("30");
    expect(numberField(root, "cache-max-title").props.value).toBe("256");
    expect(text(root)).toContain("cacheDaysUnit");
    expect(text(root)).toContain("MiB");
    expect(text(root)).toContain("cacheLimitHelp");
  });
  it("会话模式不显示保留时间与容量", async () => {
    const root = cacheView();
    await flush();
    expect(descendants(root).some((node) => node.tag === "input" && node.props.type === "number")).toBe(false);
  });
  it.each([
    ["cache-retention-title", "3651", "aiCacheRetentionDays", 3650],
    ["cache-retention-title", "0", "aiCacheRetentionDays", 0],
    ["cache-max-title", "65537", "aiCacheMaxMiB", 65536],
    ["cache-max-title", "65536", "aiCacheMaxMiB", 65536],
  ])("%s 提交 %s 时夹取到 %s=%s", async (id, raw, key, expected) => {
    localSettings();
    const root = cacheView();
    await click(named(root, "cacheLimitsAdjust"));
    (numberField(root, id).props.onChange as (event: unknown) => void)({ target: { value: raw, validity: { badInput: false } } });
    await flush();
    expect(store.apply).toHaveBeenLastCalledWith({ [key]: expected });
    if (Number(raw) > (key === "aiCacheMaxMiB" ? 65536 : 3650)) expect(text(root)).toContain("cacheLimitAdjusted");
  });
});

describe("data clearing confirmations", () => {
  it("confirms cache clearing in an alertdialog and closes only after success", async () => {
    const cache = useCacheStats(() => "session");
    const root = mount(component("../../settings/cache/CacheSettings.vue"), { cache });
    await click(named(root, "aiCacheClearAll"));
    await click(named(dialog(root), "commonClearAll"));
    expect(named(dialog(root), "commonCancel").props.disabled).toBe(true);
    expect(named(dialog(root), "commonClearing").props["aria-busy"]).toBe(true);
    await vi.advanceTimersByTimeAsync(50);
    await flush();
    expect(text(root)).toContain("aiCacheCleared");
    expect(descendants(root).some((node) => node.props.role === "alertdialog")).toBe(false);
  });
  it("keeps cache clearing errors inside the open dialog", async () => {
    mocks.runCacheAction.mockResolvedValueOnce({ ok: false, errorCode: "storage_idb" });
    const cache = useCacheStats(() => "session");
    const root = mount(component("../../settings/cache/CacheSettings.vue"), { cache });
    await click(named(root, "aiCacheClearAll"));
    await click(named(dialog(root), "commonClearAll"));
    expect(text(dialog(root))).toContain("aiCacheOperationError");
  });
  it("confirms diagnostics clearing in an alertdialog and retains it while busy", async () => {
    const d = diagnostics();
    const root = mount(component("../../settings/usage/DiagnosticsPanel.vue"), { diagnostics: d, historyVisible: true });
    await click(named(root, "diagnosticsClearAllRecords"));
    await click(named(dialog(root), "commonClearAll"));
    expect(named(dialog(root), "commonCancel").props.disabled).toBe(true);
    expect(named(dialog(root), "commonClearing").props["aria-busy"]).toBe(true);
    await vi.advanceTimersByTimeAsync(50);
    await flush();
    expect(d.list.value.counts.all).toBe(0);
    expect(descendants(root).some((node) => node.props.role === "alertdialog")).toBe(false);
  });
  it("keeps diagnostic clearing failures in the modal with the original records", async () => {
    const d = diagnostics();
    vi.mocked(d.clearAll).mockImplementationOnce(async () => {
      d.notice.value = { kind: "error", key: "diagnosticsClearFailed" };
    });
    const root = mount(component("../../settings/usage/DiagnosticsPanel.vue"), { diagnostics: d, historyVisible: true });
    await click(named(root, "diagnosticsClearAllRecords"));
    await click(named(dialog(root), "commonClearAll"));
    expect(text(dialog(root))).toContain("diagnosticsClearFailed");
    expect(d.list.value.counts.all).toBe(2);
  });
});

describe("diagnostics basic states", () => {
  function panel(d: DiagnosticsController = diagnostics(), historyVisible = false): Host {
    return mount(component("../../settings/usage/DiagnosticsPanel.vue"), { diagnostics: d, historyVisible });
  }
  function toggle(root: Host): Host {
    const node = descendants(root).find((item) => item.tag === "button" && item.props["aria-label"] === "diagnosticsCaptureRawTitle");
    expect(node, "record requests switch").toBeDefined();
    return node!;
  }
  it("按原因显示最近问题，不再显示成功率汇总", async () => {
    const d = diagnostics();
    const cluster = { key: "user_action:authentication", reason: "authentication", classification: "user_action" as const,
      stage: "dispatched", count: 2, latestAt: 2_000_000_000_000, latestSiteId: "youtube", queryTerm: "authentication" };
    d.list.value = { ...d.list.value, version: 1, total: 8, counts: { all: 8, normal: 3, abnormal: 4, pending: 1 }, clusters: [cluster] };
    const root = panel(d);
    const row = descendants(root).find((node) => node.props.class === "problem-row");
    expect(row).toBeDefined();
    expect(text(row!)).toContain("diagnosticsClusterReason_authentication");
    expect(text(row!)).toContain("YouTube");
    expect(text(root)).not.toContain("diagnosticsSummaryTotal");
    expect(text(root)).not.toContain("成功率");
    expect(descendants(root).some((node) => node.tag === "button" && text(node) === "diagnosticsExport")).toBe(true);
  });
  it("读取中显示进行中，不冒充无历史", async () => {
    const d = diagnostics();
    d.loading.value = true;
    d.list.value = { ...d.list.value, counts: { all: null, normal: null, abnormal: null, pending: null } };
    const root = panel(d);
    expect(text(root)).toContain("diagnosticsLoading");
    expect(descendants(root).some((node) => node.props["aria-busy"] === "true")).toBe(true);
    expect(text(root)).not.toContain("diagnosticsNoHistory");
  });
  it("读取失败给出重新读取，不冒充空历史", async () => {
    const d = diagnostics();
    d.notice.value = { kind: "error", key: "diagnosticsQueryFailed" };
    d.list.value = { ...d.list.value, counts: { all: null, normal: null, abnormal: null, pending: null } };
    const root = panel(d);
    expect(text(root)).toContain("diagnosticsQueryFailed");
    expect(text(root)).not.toContain("diagnosticsNoHistory");
    await click(named(root, "diagnosticsReread"));
    expect(d.refreshNow).toHaveBeenCalledTimes(1);
  });
  it("关闭原始采集时仍可导出脱敏报告和清理诊断", () => {
    const d = diagnostics();
    d.enabled.value = false;
    expect(named(panel(d), "diagnosticsExport").props.disabled).toBeUndefined();
    const advanced = panel(d, true);
    expect(named(advanced, "diagnosticsClearAllRecords").props.disabled).toBeUndefined();
    expect(text(advanced)).not.toContain("diagnosticsExportRawFile");
  });
  it("无历史时导出与清空禁用，并显示请求历史空态", async () => {
    const d = diagnostics();
    d.list.value = { ...d.list.value, total: 0, counts: { all: 0, normal: 0, abnormal: 0, pending: 0 } };
    const main = panel(d);
    expect(named(main, "diagnosticsExport").props.disabled).toBe(true);
    const advanced = panel(d, true);
    expect(text(advanced)).toContain("diagnosticsNoHistory");
    expect(named(advanced, "diagnosticsClearAllRecords").props.disabled).toBe(true);
  });
  it("采集偏好未知时开关禁用，状态已知后可用", async () => {
    const d = diagnostics();
    d.preferenceKnown.value = false;
    const root = panel(d, true);
    expect(toggle(root).props.disabled).toBe(true);
    d.preferenceKnown.value = true;
    await flush();
    expect(toggle(root).props.disabled).toBeFalsy();
  });
  it("开关显示控制器确认的采集状态", async () => {
    const d = diagnostics();
    const root = panel(d, true);
    await click(toggle(root));
    expect(d.setCapture).toHaveBeenLastCalledWith(false);
    expect(d.enabled.value).toBe(true);
    expect(toggle(root).props["aria-checked"]).toBe(true);
    d.enabled.value = false;
    await flush();
    expect(toggle(root).props["aria-checked"]).toBe(false);
  });
});

describe("diagnostic export controls", () => {
  it("基础档只有导出，导出中与空历史时禁用", async () => {
    const d = diagnostics();
    const root = mount(component("../../settings/usage/DiagnosticsPanel.vue"), { diagnostics: d, historyVisible: false });
    const download = named(root, "diagnosticsExport");
    expect(descendants(root).some((node) => node.tag === "button" && text(node) === "diagnosticsCopyJson")).toBe(false);
    expect(download.props.disabled).toBeUndefined();
    d.exporting.value = true; await flush();
    expect(download.props.disabled).toBe(true);
    d.exporting.value = false;
    d.list.value = { ...d.list.value, total: 0, counts: { all: 0, normal: 0, abnormal: 0, pending: 0 } };
    await flush();
    expect(download.props.disabled).toBe(true);
  });
});

describe("request history list and empty states", () => {
  const records = [
    { id: 2, state: "normal", validated: true, providerName: "OpenAI", model: "gpt-4.1-mini" },
    { id: 1, state: "normal", validated: true, providerName: "Ollama", model: "qwen2.5" },
  ];
  it("有历史但无匹配显示搜索空态；无历史显示无记录空态", async () => {
    const d = diagnostics();
    d.list.value = { ...d.list.value, summaries: [], counts: { all: 2, normal: 2, abnormal: 0, pending: 0 } };
    const root = mount(component("../../settings/usage/DiagnosticsPanel.vue"), { diagnostics: d, historyVisible: true });
    expect(text(root)).toContain("diagnosticsEmpty");
    expect(text(root)).not.toContain("diagnosticsNoHistory");
    d.list.value = { ...d.list.value, counts: { all: 0, normal: 0, abnormal: 0, pending: 0 } };
    await flush();
    expect(text(root)).toContain("diagnosticsNoHistory");
  });
});

describe("data clear success restores the trigger", () => {
  it("cache 成功后关闭弹窗并归焦触发按钮", async () => {
    const cache = useCacheStats(() => "session");
    const root = mount(component("../../settings/cache/CacheSettings.vue"), { cache });
    const trigger = named(root, "aiCacheClearAll");
    await click(trigger);
    await click(named(dialog(root), "commonClearAll"));
    await vi.advanceTimersByTimeAsync(50);
    await flush();
    expect(descendants(root).some((node) => node.props.role === "alertdialog")).toBe(false);
    expect(focused).toBe(trigger);
  });
  it("diagnostics 成功后关闭弹窗并归焦触发按钮", async () => {
    const d = diagnostics();
    const root = mount(component("../../settings/usage/DiagnosticsPanel.vue"), { diagnostics: d, historyVisible: true });
    const trigger = named(root, "diagnosticsClearAllRecords");
    await click(trigger);
    await click(named(dialog(root), "commonClearAll"));
    await vi.advanceTimersByTimeAsync(50);
    await flush();
    expect(descendants(root).some((node) => node.props.role === "alertdialog")).toBe(false);
    expect(focused).toBe(trigger);
  });
  it("cache 外点被阻止且弹窗保持打开", async () => {
    const cache = useCacheStats(() => "session");
    const root = mount(component("../../settings/cache/CacheSettings.vue"), { cache });
    await click(named(root, "aiCacheClearAll"));
    const outside = event();
    (dialog(root).props.onPointerDownOutside as (event: Event) => void)(outside);
    await flush();
    expect(outside.defaultPrevented).toBe(true);
    dialog(root);
  });
});

describe("dismissal boundaries", () => {
  it("prevents outside interaction without closing or deleting", async () => {
    const root = mount(component("../../settings/services/ServiceSettings.vue"));
    await click(named(root, "serviceDelete"));
    const outside = event();
    const handler = dialog(root).props.onPointerDownOutside as (event: Event) => void;
    handler(outside);
    await flush();
    expect(outside.defaultPrevented).toBe(true);
    expect(focused).toBe(named(dialog(root), "commonCancel"));
    expect(mocks.mutateProvider).not.toHaveBeenCalled();
    expect(descendants(root).some((node) => node.props.role === "group")).toBe(false);
  });
  it("blocks repeated confirm and cancel while pending and restores an available action after removal", async () => {
    const root = mount(component("../../settings/services/ServiceSettings.vue"));
    await click(named(root, "serviceDelete"));
    await click(named(dialog(root), "serviceDelete"));
    const confirm = named(dialog(root), "serviceDeleting");
    expect(confirm.props.disabled).toBe(true);
    expect(text(confirm)).toContain("…");
    await click(confirm);
    await click(named(dialog(root), "commonCancel"));
    expect(mocks.mutateProvider).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(50);
    await flush();
    expect(focused).toBe(named(root, "providerAdd"));
  });
  it.each(["cancel", "escape"])("cache %s preserves data and restores focus", async (action) => {
    const cache = useCacheStats(() => "session");
    const root = mount(component("../../settings/cache/CacheSettings.vue"), { cache });
    const trigger = named(root, "aiCacheClearAll");
    await click(trigger);
    if (action === "cancel") await click(named(dialog(root), "commonCancel"));
    else await escape(root);
    expect(mocks.runCacheAction).not.toHaveBeenCalled();
    expect(descendants(root).some((node) => node.props.role === "alertdialog")).toBe(false);
    expect(focused).toBe(trigger);
  });
  it.each([false, true])("diagnostics recording=%s can cancel without clearing", async (recording) => {
    const d = diagnostics();
    d.enabled.value = recording;
    const root = mount(component("../../settings/usage/DiagnosticsPanel.vue"), { diagnostics: d, historyVisible: true });
    const trigger = named(root, "diagnosticsClearAllRecords");
    await click(trigger);
    expect(focused).toBe(named(dialog(root), "commonCancel"));
    await escape(root);
    expect(d.clearAll).not.toHaveBeenCalled();
    expect(d.list.value.counts.all).toBe(2);
    expect(focused).toBe(trigger);
  });
});

it("restores the actual trigger when pointer activation did not focus it", async () => {
  const root = mount(component("../../settings/services/ServiceSettings.vue"));
  const unrelated = named(root, "providerAdd");
  unrelated.focus();
  const trigger = named(root, "serviceDelete");
  await click(trigger, false);
  await click(named(dialog(root), "commonCancel"));
  expect(focused).toBe(trigger);
});

describe("confirm dialog忙碌文案", () => {
  const Confirm = component("./BlConfirmDialog.vue");
  function confirmDialog(props: Record<string, unknown>): Host {
    return mount(Confirm, {
      open: true, title: "dialogTitle", description: "dialogBody", confirmLabel: "confirmAction",
      cancelLabel: "commonCancel", trigger: undefined, ...props,
    });
  }
  it("提供忙碌文案时替换确认文案，不再追加省略号", async () => {
    const root = confirmDialog({ busy: true, busyLabel: "commonClearing" });
    const action = named(dialog(root), "commonClearing");
    expect(text(action)).not.toContain("…");
    expect(text(root)).not.toContain("confirmAction");
  });
  it("没有忙碌文案时沿用确认文案加省略号", async () => {
    const root = confirmDialog({ busy: true });
    expect(text(named(dialog(root), "confirmAction"))).toContain("…");
  });
  it("keeps focus inside the still-open dialog after a failed confirmation", async () => {
    const root = confirmDialog({ error: "operation failed", trigger: new Host("button") });
    await flush();
    const modal = dialog(root);

    const closeAutoFocus = modal.props.onCloseAutoFocus as (event: Event) => void;
    const closeEvent = event();
    closeAutoFocus(closeEvent);
    await flush();
    expect(closeEvent.defaultPrevented).toBe(true);
    expect(focused).toBe(named(modal, "confirmAction"));
    expect(text(modal)).toContain("operation failed");
  });
});
