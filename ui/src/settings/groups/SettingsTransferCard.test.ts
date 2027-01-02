import { Host, compileSfc } from "../../../../tests/runtime/helpers/vueHost";
import * as Vue from "vue";
import { describe, expect, it, vi } from "vitest";
import zhCn from "../../../../extension/locales/zh_CN.json";
import { createDefaultSettings } from "../../../../extension/src/settingsDefaults";
import * as settingsTransfer from "../../../../extension/src/settingsTransfer";
import * as providerProtocol from "../../../../extension/src/providerProtocol";
import type { ContentSettings, Provider } from "../../../../extension/src/settingsTypes";
import type { SettingsImportOutcome } from "../../composables/useSettingsStore";
import { ExportError, type DownloadOutcome } from "../usage/exportAll";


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

const cardStub = Vue.defineComponent({
  setup(_props, { slots }) { return () => Vue.h("div", { class: "card" }, slots.default?.() ?? []); },
});
const buttonStub = Vue.defineComponent({
  props: ["variant", "disabled"],
  emits: ["click"],
  setup(props, { slots, emit }) {
    return () => Vue.h("button", { disabled: props.disabled, onClick: () => emit("click") }, slots.default?.() ?? []);
  },
});
const noticeStub = Vue.defineComponent({
  props: ["state", "message"],
  setup(props) { return () => Vue.h("notice", { state: props.state, message: props.message }); },
});
const tagStub = Vue.defineComponent({
  props: ["variant"],
  setup(props, { slots }) { return () => Vue.h("tag", { variant: props.variant }, slots.default?.() ?? []); },
});
const confirmStub = Vue.defineComponent({
  props: ["open", "title", "description", "confirmLabel", "confirmVariant", "cancelLabel", "busy", "error", "trigger"],
  emits: ["confirm", "update:open"],
  setup(props, { emit, slots }) {
    return () => Vue.h("confirm", {
      ...props,
      onConfirm: () => emit("confirm"),
      onCancel: () => emit("update:open", false),
    }, slots.default?.() ?? []);
  },
});

function sampleProvider(id = "local-provider"): Provider {
  return {
    id,
    name: "OpenAI",
    templateId: "openai",
    endpoint: "https://api.openai.com/v1/chat/completions",
    apiKind: "chat_completions",
    streamMode: "auto",
    credential: "sk-secret-keep-local",
    model: "gpt-4.1-mini",
    headers: [{ name: "X-Auth", value: "header-secret-keep-local" }],
    modelParameters: { temperature: 0.2, top_p: null, max_tokens: null },
  };
}

function mount(options: { providers?: Provider[]; lang?: Vue.Ref<string> } = {}) {
  const providers = Vue.ref<Provider[]>(options.providers ?? [sampleProvider()]);
  const lang = options.lang ?? Vue.ref("zh");
  const settings = Vue.ref({
    ...createDefaultSettings("en"),
    aiProviderId: providers.value[0]?.id ?? "",
    providers: providers.value,
    primaryFontSize: 28,
  });
  const importSettings = vi.fn(async (
    imported: Partial<ContentSettings>,
    _providers?: readonly settingsTransfer.ExportedProvider[],
  ): Promise<SettingsImportOutcome> => {
    const { update, skippedProviderId } = settingsTransfer.prepareImportedSettingsUpdate(imported, providers.value);
    settings.value = { ...settings.value, ...update };
    return { ok: true, update, skippedProviderId };
  });
  const downloadJson = vi.fn<(filename: string, text: string) => Promise<DownloadOutcome>>()
    .mockResolvedValue("downloaded");
  const downloadBlob = vi.fn<(filename: string, text: string) => void>();
  const store = { settings, providers, importSettings };
  const filename = new URL("./SettingsTransferCard.vue", import.meta.url).pathname;
  const code = compileSfc(filename);
  const output = { exports: {} as { default: Vue.Component } };
  const load = (id: string): unknown => {
    if (id === "vue") return Vue;
    if (id === "i18next-vue") return { useTranslation: () => ({
      t: (key: string, options?: Record<string, unknown>) => {
        const prefix = lang.value === "en" ? "en:" : "";
        const zh = zhCn as Record<string, string>;
        const pluralKey = typeof options?.count === "number" ? `${key}_${options.count === 1 ? "one" : "other"}` : undefined;
        const template = options?.p1 === undefined
          ? `${prefix}${key}`
          : ((pluralKey && zh[pluralKey]) ?? zh[`${key}_other`] ?? zh[key] ?? String(options.defaultValue ?? key));
        return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, name: string) =>
          options && name in options ? String(options[name]) : match);
      },
    }) };
    if (id === "../context") return { useSettingsContext: () => ({ store }) };
    if (id === "../usage/exportAll") return { downloadJson, downloadBlob, ExportError };
    if (id.endsWith("settingsTransfer")) return settingsTransfer;
    if (id.endsWith("providerProtocol")) return providerProtocol;
    if (id.endsWith("BlCard.vue")) return { __esModule: true, default: cardStub };
    if (id.endsWith("BlButton.vue")) return { __esModule: true, default: buttonStub };
    if (id.endsWith("BlNotice.vue")) return { __esModule: true, default: noticeStub };
    if (id.endsWith("BlTag.vue")) return { __esModule: true, default: tagStub };
    if (id.endsWith("BlConfirmDialog.vue")) return { __esModule: true, default: confirmStub };
    throw new Error(`Unexpected SFC dependency: ${id}`);
  };
  new Function("require", "module", "exports", code)(load, output, output.exports);
  const app = renderer.createApp(output.exports.default);
  const root = new Host("root");
  const vm = app.mount(root) as unknown as {
    exportSettings: () => Promise<void>;
    importText: (raw: string) => Promise<void>;
    confirmImport: () => Promise<void>;
  };
  const all = (node: Host = root): Host[] => node.children.flatMap((child) => [child, ...all(child)]);
  const notices = () => all().filter((node) => node.tag === "notice");
  const confirmation = () => all().find((node) => node.tag === "confirm");
  return { vm, store, downloadJson, downloadBlob, notices, confirmation, dispose: () => app.unmount() };
}

describe("SettingsTransferCard", () => {
  it("exports schemaVersion 2 settings with sanitized services and without leaking API keys or custom headers", async () => {
    const view = mount();
    try {
      await view.vm.exportSettings();
      expect(view.downloadJson).toHaveBeenCalledTimes(1);
      const [filename, payload] = view.downloadJson.mock.calls[0];
      expect(filename).toMatch(/^bilayer-settings-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.json$/);
      expect(payload).not.toContain("sk-secret-keep-local");
      expect(payload).not.toContain("header-secret-keep-local");
      const parsed = JSON.parse(payload);
      expect(parsed.schemaVersion).toBe(2);
      expect(parsed.providers).toBeUndefined();
      expect(parsed.settings.providers).toHaveLength(1);
      expect(parsed.settings.providers[0]).toMatchObject({
        id: "local-provider",
        model: "gpt-4.1-mini",
        credentialRedacted: true,
        hadCustomHeaders: true,
      });
      expect(parsed.settings.primaryFontSize).toBe(28);
      expect(view.notices()[0]?.props).toMatchObject({
        state: "success",
        message: "settingsTransferExportDone",
      });
    } finally {
      view.dispose();
    }
  });

  it("downloads the same backup once when the Safari save panel is unavailable", async () => {
    const view = mount();
    try {
      view.downloadJson.mockRejectedValueOnce(new ExportError("handoff", "no app group", "app_group"));
      await view.vm.exportSettings();
      const [filename, payload] = view.downloadJson.mock.calls[0];
      expect(view.downloadBlob).toHaveBeenCalledExactlyOnceWith(filename, payload);
      expect(settingsTransfer.parseAndValidateSettingsImport(payload)).toMatchObject({ ok: true });
      expect(view.notices()[0]?.props).toEqual({ state: "warning", message: "settingsTransferExportFallback" });
    } finally {
      view.dispose();
    }
  });

  it("reports export failure when the fallback download fails", async () => {
    const view = mount();
    try {
      view.downloadJson.mockRejectedValueOnce(new ExportError("handoff", "timeout", "timeout"));
      view.downloadBlob.mockImplementationOnce(() => { throw new Error("Download unavailable"); });
      await view.vm.exportSettings();
      expect(view.notices()[0]?.props).toMatchObject({ state: "error", message: "settingsTransferExportFailed" });
    } finally {
      view.dispose();
    }
  });

  it("imports valid non-secret settings, skips missing local aiProviderId, and leaves providers untouched", async () => {
    const view = mount({ providers: [sampleProvider("local-only")] });
    try {
      const backup = settingsTransfer.serializeNonSecretSettings({
        ...createDefaultSettings("en"),
        aiProviderId: "exported-missing-provider",
        primaryFontSize: 34,
        translationOnly: true,
        providers: [],
      });
      await view.vm.importText(backup);
      expect(view.store.importSettings).not.toHaveBeenCalled();
      expect(view.confirmation()?.props.open).toBe(true);
      expect(view.confirmation()?.props.confirmVariant).toBe("primary");
      const description = String(view.confirmation()?.props.description);
      expect(description).toContain("字幕与语言");
      expect(description).toContain("外观样式");
      expect(description).not.toContain("primaryFontSize");
      expect(description).not.toContain("translationOnly");
      expect(description).not.toContain("34");
      await view.vm.confirmImport();
      expect(view.store.importSettings).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        primaryFontSize: 34, translationOnly: true, aiProviderId: "exported-missing-provider",
      }), undefined, 2);
      expect(view.store.settings.value).toMatchObject({ primaryFontSize: 34, translationOnly: true, aiProviderId: "local-only" });
      expect(view.store.providers.value[0].credential).toBe("sk-secret-keep-local");
      expect(view.notices()[0]?.props).toMatchObject({
        state: "success",
        message: "settingsTransferImportDoneSkippedProvider",
      });
    } finally {
      view.dispose();
    }
  });

  it("confirms a matching local provider and ordinary settings together", async () => {
    const view = mount({ providers: [sampleProvider("current"), sampleProvider("matching")] });
    try {
      await view.vm.importText(JSON.stringify({
        format: "bilayer-settings",
        schemaVersion: 1,
        settings: { aiProviderId: "matching", primaryFontSize: 34 },
      }));
      await view.vm.confirmImport();
      expect(view.store.importSettings).toHaveBeenCalledExactlyOnceWith({ aiProviderId: "matching", primaryFontSize: 34 }, undefined, 1);
      expect(view.store.settings.value).toMatchObject({ aiProviderId: "matching", primaryFontSize: 34 });
      expect(view.notices()[0]?.props.message).toBe("settingsTransferImportDone");
    } finally {
      view.dispose();
    }
  });

  it.each(["retry", "cancel"])("a failed confirmation can %s without a partial update", async (action) => {
    const view = mount({ providers: [sampleProvider("current"), sampleProvider("matching")] });
    try {
      const imported = { primaryFontSize: 34, aiProviderId: "matching" };
      view.store.importSettings.mockResolvedValueOnce({ ok: false, errorCode: "storage_unavailable" });
      await view.vm.importText(JSON.stringify({ format: "bilayer-settings", schemaVersion: 1, settings: imported }));
      expect(view.confirmation()?.props.open).toBe(true);
      await view.vm.confirmImport();
      expect(view.store.importSettings).toHaveBeenCalledExactlyOnceWith(imported, undefined, 1);
      expect(view.store.settings.value).toMatchObject({ primaryFontSize: 28, aiProviderId: "current" });
      expect(view.confirmation()?.props.open).toBe(true);
      expect(view.confirmation()?.props.confirmLabel).toBe("settingsRetry");
      expect(view.confirmation()?.props.error).toBe("settingsTransferSaveFailed");
      if (action === "retry") {
        await view.vm.confirmImport();
        expect(view.store.importSettings).toHaveBeenNthCalledWith(2, imported, undefined, 1);
        expect(view.store.settings.value).toMatchObject(imported);
        expect(view.notices()[0]?.props.message).toBe("settingsTransferImportDone");
      } else {
        (view.confirmation()?.props.onCancel as () => void)();
        await view.vm.confirmImport();
        expect(view.store.importSettings).toHaveBeenCalledTimes(1);
        expect(view.store.settings.value).toMatchObject({ primaryFontSize: 28, aiProviderId: "current" });
      }
      expect(view.confirmation()?.props.open).toBe(false);
    } finally {
      view.dispose();
    }
  });

  it.each([
    { result: { ok: true, verified: true }, state: "success", message: "settingsTransferImportVerified" },
    { result: { ok: false, unconfirmed: true }, state: "warning", message: "settingsTransferImportUnconfirmed" },
  ] as const)("shows $message and discards the old confirmation after a lost reply", async ({ result, state, message }) => {
    const view = mount();
    try {
      const imported = { enabled: false, aiProviderId: "local-provider" };
      view.store.importSettings.mockResolvedValueOnce(result);
      await view.vm.importText(JSON.stringify({ format: "bilayer-settings", schemaVersion: 1, settings: imported }));
      await view.vm.confirmImport();
      expect(view.notices()[0]?.props).toEqual({ state, message });
      expect(view.confirmation()?.props.open).toBe(false);
      await view.vm.confirmImport();
      expect(view.store.importSettings).toHaveBeenCalledExactlyOnceWith(imported, undefined, 1);
    } finally { view.dispose(); }
  });

  it("canceling a valid import confirmation leaves local settings untouched", async () => {
    const view = mount();
    try {
      const backup = settingsTransfer.serializeNonSecretSettings({
        ...createDefaultSettings("en"),
        primaryFontSize: 34,
      });
      await view.vm.importText(backup);
      expect(view.confirmation()?.props.open).toBe(true);
      (view.confirmation()?.props.onCancel as () => void)();
      await view.vm.confirmImport();
      expect(view.confirmation()?.props.open).toBe(false);
      expect(view.store.importSettings).not.toHaveBeenCalled();
    } finally {
      view.dispose();
    }
  });

  it("rejects unsupported schema versions, secrets, and unknown keys with zero store writes", async () => {
    const view = mount();
    try {
      await view.vm.importText(JSON.stringify({
        format: "bilayer-settings",
        schemaVersion: 99,
        settings: { primaryFontSize: 30 },
      }));
      expect(view.store.importSettings).not.toHaveBeenCalled();
      expect(view.notices()[0]?.props).toMatchObject({
        state: "error",
        message: expect.stringContaining("99"),
      });

      await view.vm.importText(JSON.stringify({
        format: "bilayer-settings",
        schemaVersion: 1,
        settings: { primaryFontSize: 30, bogusKey: true },
      }));
      expect(view.store.importSettings).not.toHaveBeenCalled();
      expect(view.notices()[0]?.props).toMatchObject({
        state: "error",
        message: expect.stringContaining("bogusKey"),
      });

      await view.vm.importText("not valid json");
      expect(view.store.importSettings).not.toHaveBeenCalled();
      expect(view.notices()[0]?.props).toMatchObject({
        state: "error",
        message: "settingsTransferErrJson",
      });
    } finally {
      view.dispose();
    }
  });

  it("shows pending-secret and keyless badges in the import confirmation preview and passes providers on confirm", async () => {
    const view = mount({ providers: [] });
    try {
      const backup = settingsTransfer.serializeNonSecretSettings({
        ...createDefaultSettings("en"),
        aiProviderId: "svc-openai",
        providers: [
          sampleProvider("svc-openai"),
          {
            ...sampleProvider("svc-ollama"),
            name: "Ollama Local",
            endpoint: "http://localhost:11434/v1/chat/completions",
            credential: "",
            headers: [],
          },
        ],
      });
      await view.vm.importText(backup);
      const confirmNode = view.confirmation();
      expect(confirmNode?.props.open).toBe(true);
      const tags = (node: Host): Host[] => node.children.flatMap((c) => [c, ...tags(c)]);
      const tagTexts = confirmNode ? tags(confirmNode).filter((n) => n.tag === "tag").map((n) => n.children.map((c) => c.text).join("")) : [];
      expect(tagTexts).toContain("servicePendingApiKey");
      expect(tagTexts).toContain("servicePendingHeaders");
      expect(tagTexts).toContain("serviceReadyNoKey");
      await view.vm.confirmImport();
      expect(view.store.importSettings).toHaveBeenCalledTimes(1);
      expect(view.store.importSettings.mock.calls[0][1]).toHaveLength(2);
    } finally {
      view.dispose();
    }
  });

  it("re-translates the active confirmation notice when UI language switches", async () => {
    const lang = Vue.ref("zh");
    const view = mount({ lang });
    try {
      await view.vm.exportSettings();
      expect(view.notices()[0]?.props.message).toBe("settingsTransferExportDone");
      lang.value = "en";
      await Vue.nextTick();
      expect(view.notices()[0]?.props.message).toBe("en:settingsTransferExportDone");
    } finally {
      view.dispose();
    }
  });

  it("warns when export skips invalid providers and previews host, skipped names, and kept current selection on import", async () => {
    const view = mount({
      providers: [
        sampleProvider("local-ok"),
        { ...sampleProvider("bad-http"), name: "Bad HTTP", endpoint: "http://remote.example/v1/chat/completions" },
      ],
    });
    try {
      await view.vm.exportSettings();
      expect(view.notices()[0]?.props.state).toBe("warning");
      expect(view.notices()[0]?.props.message).toContain("Bad HTTP");

      const backup = settingsTransfer.serializeNonSecretSettings({
        ...createDefaultSettings("en"),
        aiProviderId: "new-openai",
        providers: [
          { ...sampleProvider("dup-id"), name: "Local Dup" },
          { ...sampleProvider("new-openai"), name: "New OpenAI", endpoint: "https://api.other.example/v1/chat/completions" },
        ],
      });
      await view.vm.importText(backup);
      const confirmNode = view.confirmation()!;
      const textOf = (node: Host): string =>
        node.text + node.children.map((c) => textOf(c)).join(" ");
      const previewText = textOf(confirmNode);
      expect(previewText).toContain("api.other.example");
      expect(previewText).toContain("Local Dup");
      expect(previewText).toContain("settingsTransferImportKeptCurrentProvider");

      view.store.importSettings.mockResolvedValueOnce({
        ok: true,
        update: {},
        skippedProviderId: false,
        addedProviders: 1,
        skippedProviders: 1,
        pendingSecretProviders: 1,
        keptCurrentProvider: true,
      });
      await view.vm.confirmImport();
      expect(view.notices()[0]?.props.state).toBe("success");
      expect(view.notices()[0]?.props.message).toContain("1");
      expect(view.notices()[0]?.props.message).toContain("补填密钥或请求头");
    } finally {
      view.dispose();
    }
  });
});
