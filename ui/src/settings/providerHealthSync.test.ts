// [INPUT]: ServiceSettings.vue 与 App.vue 的宿主渲染桩、模拟服务健康快照。
// [OUTPUT]: 验证服务卡片状态标签与跨 tab 导航红点的实时同源同步。
// [POS]: 设置页全局服务健康投影的组件测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { Host, createHostRenderer, compileSfc } from "../../../tests/runtime/helpers/vueHost";
import * as Vue from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import messages from "../../../extension/locales/en.json";
import { isNewerProviderHealthSnapshot, type ProviderHealthSnapshot } from "../../../extension/src/providerHealth";
import type { Provider } from "../../../extension/src/settingsTypes";
import { GROUPS, resolveGroupId } from "./groups";
import { initialGroup, tabUrl } from "./shell";

const renderer = createHostRenderer(Host);
const t = (key: string, options: Record<string, unknown> = {}): string => {
  const locale: Record<string, string> = messages;
  return String(locale[key] ?? options.defaultValue ?? key);
};
const genericStub = Vue.defineComponent({
  inheritAttrs: false,
  setup(_props, { attrs, slots }) { return () => Vue.h("div", attrs, slots.default?.() ?? []); },
});
const buttonStub = Vue.defineComponent({
  inheritAttrs: false,
  setup(_props, { attrs, slots }) { return () => Vue.h("button", attrs, slots.default?.() ?? []); },
});
const tagStub = Vue.defineComponent({
  props: ["variant"],
  setup(props, { slots }) {
    return () => Vue.h("span", { "data-tag-variant": props.variant ?? "neutral" }, slots.default?.() ?? []);
  },
});
function hostText(node: Host): string {
  return node.text + node.children.map(hostText).join("");
}
function descendants(node: Host): Host[] {
  return node.children.flatMap((child) => [child, ...descendants(child)]);
}
async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) await Vue.nextTick();
}
function snapshot(revision: number, status: "healthy" | "rate_limited" | "blocked", providerId = "magpie"): ProviderHealthSnapshot {
  return {
    bootId: "boot-ui",
    revision,
    entries: {
      [providerId]: {
        providerId,
        fingerprint: "fp-magpie",
        status,
        reason: status === "healthy" ? null : status === "rate_limited" ? "rate_limit" : "configuration",
        retryAt: status === "rate_limited" ? Date.now() + 30_000 : null,
        batchId: null,
        updatedAt: Date.now(),
        revision,
      },
    },
  };
}
const sampleProvider: Provider = {
  id: "magpie",
  name: "magpie",
  templateId: "custom",
  endpoint: "https://api-airouter.example/v1/chat/completions",
  apiKind: "chat_completions",
  streamMode: "auto",
  model: "group/always-free",
  credential: "sk-test",
  headers: [],
  modelParameters: { temperature: null, max_tokens: null, top_p: null },
};

afterEach(() => { vi.unstubAllGlobals(); });

describe("ServiceSettings health badge", () => {
  it("renders blocked and rate_limited tags and hides them when healthy", async () => {
    const healthRef = Vue.shallowRef<ProviderHealthSnapshot | null>(null);
    const filename = new URL("./services/ServiceSettings.vue", import.meta.url).pathname;
    const code = compileSfc(filename);
    const output = { exports: {} as { default: Vue.Component } };
    const load = (id: string): unknown => {
      if (id === "vue") return Vue;
      if (id === "i18next-vue") return { useTranslation: () => ({ t }) };
      if (id === "@/components/soft/BlButton.vue") return { __esModule: true, default: buttonStub };
      if (id === "@/components/soft/BlCard.vue") return { __esModule: true, default: genericStub };
      if (id === "@/components/soft/BlConfirmDialog.vue") return { __esModule: true, default: genericStub };
      if (id === "@/components/soft/BlTag.vue") return { __esModule: true, default: tagStub };
      if (id === "../context") return {
        useSettingsContext: () => ({
          store: {
            providers: Vue.ref([sampleProvider]),
            settings: Vue.ref({ aiProviderId: "magpie" }),
            readState: Vue.ref("ready"),
            reload: async () => {},
            selectProvider: async () => {},
          },
          providerHealth: healthRef,
        }),
      };
      if (id === "./ServiceDialog.vue" || id === "./ServiceEditView.vue") return { __esModule: true, default: genericStub };
      if (id === "./presets") return { providerEndpointLabel: (endpoint: string) => endpoint };
      if (id === "./providerOps") return {
        commitProviders: async () => {},
        removeProvider: (id: string) => id,
        visibleProviders: (list: Provider[]) => list,
      };
      throw new Error(`Unexpected dependency: ${id}`);
    };
    new Function("require", "module", "exports", code)(load, output, output.exports);
    const root = new Host("root");
    const app = renderer.createApp(output.exports.default);
    app.mount(root);
    try {
      await flush();
      expect(hostText(root)).not.toContain(messages.playbackStatusNeedsActionShortTitle);
      healthRef.value = snapshot(1, "blocked");
      await flush();
      expect(hostText(root)).toContain(messages.playbackStatusNeedsActionShortTitle);
      expect(descendants(root).some((node) => node.props["data-tag-variant"] === "error")).toBe(true);

      healthRef.value = snapshot(2, "rate_limited");
      await flush();
      expect(hostText(root)).toContain(messages.playbackStatusRateLimitShortTitle);
      expect(descendants(root).some((node) => node.props["data-tag-variant"] === "warning")).toBe(true);

      healthRef.value = snapshot(3, "healthy");
      await flush();
      expect(hostText(root)).not.toContain(messages.playbackStatusNeedsActionShortTitle);
      expect(hostText(root)).not.toContain(messages.playbackStatusRateLimitShortTitle);
    } finally { app.unmount(); }
  });
});

describe("App top-level status attention dot", () => {
  it("lights up on ai tab when active provider is blocked and clears immediately on healthy push", async () => {
    let pushHealth: ((snap: ProviderHealthSnapshot) => void) | undefined;
    const stopHealth = vi.fn();
    vi.stubGlobal("location", { search: "?tab=ai", href: "chrome-extension://ext/settings.html?tab=ai" });
    vi.stubGlobal("history", { pushState: vi.fn(), replaceState: vi.fn() });
    vi.stubGlobal("addEventListener", vi.fn());
    vi.stubGlobal("removeEventListener", vi.fn());
    vi.stubGlobal("scrollTo", vi.fn());
    vi.stubGlobal("window", { addEventListener: vi.fn(), removeEventListener: vi.fn(), scrollTo: vi.fn() });

    const filename = new URL("./App.vue", import.meta.url).pathname;
    const code = compileSfc(filename);
    const output = { exports: {} as { default: Vue.Component } };
    const load = (id: string): unknown => {
      if (id === "vue") return Vue;
      if (id === "i18next-vue") return { useTranslation: () => ({ t, i18next: { language: "en" } }) };
      if (id === "@lucide/vue") return { Maximize2: genericStub, X: genericStub };
      if (id === "@/components/soft/BlButton.vue") return { __esModule: true, default: buttonStub };
      if (id === "@/components/soft/BlBrandMark.vue") return { __esModule: true, default: genericStub };
      if (id === "@/components/soft/BlThemeRoot.vue") return { __esModule: true, default: genericStub };
      if (id === "@/composables/useSettingsStore") return {
        useSettingsStore: () => ({
          readState: Vue.ref("ready"),
          writeState: Vue.ref(null),
          settings: Vue.ref({ aiProviderId: "magpie" }),
          providers: Vue.ref([sampleProvider]),
          reload: async () => {},
          retryPending: async () => {},
          setSavedToastPaused: () => {},
        }),
      };
      if (id === "@/lib/runtime") return {
        authorizeSettingsDrawer: async () => ({ ok: false }),
        getProviderHealth: async () => snapshot(1, "blocked"),
        onGlossaryDrawer: () => () => {},
        onProviderHealthChanged: (handler: (snap: ProviderHealthSnapshot) => void) => { pushHealth = handler; return stopHealth; },
        onSelectSettingsTab: () => () => {},
        openSettingsPage: async () => ({ ok: true }),
        retryProvider: async () => snapshot(2, "healthy"),
      };
      if (id === "../../../extension/src/providerHealth") return { isNewerProviderHealthSnapshot };
      if (id === "./about/aboutModel") return { readVersion: () => "0.5.0" };
      if (id === "./context") return { SETTINGS_CONTEXT: Symbol("ctx") };
      if (id === "./drawerAppearance") return { createDrawerAppearanceBridge: () => ({ handleMessage: () => {} }) };
      if (id === "./groups") return { GROUPS, resolveGroupId };
      if (id === "./shell") return { initialGroup, tabUrl };
      if (id.startsWith("./groups/") || id === "./SettingsGuide.vue") return { __esModule: true, default: genericStub };
      if (id === "../styles/app-soft.css") return {};
      throw new Error(`Unexpected dependency: ${id}`);
    };
    new Function("require", "module", "exports", code)(load, output, output.exports);
    const root = new Host("root");
    const app = renderer.createApp(output.exports.default);
    app.mount(root);
    try {
      await flush();
      expect(descendants(root).some((node) => node.props.class === "nav-status-dot")).toBe(true);
      pushHealth?.(snapshot(2, "healthy"));
      await flush();
      expect(descendants(root).some((node) => node.props.class === "nav-status-dot")).toBe(false);
    } finally {
      app.unmount();
      expect(stopHealth).toHaveBeenCalledTimes(1);
    }
  });
});
