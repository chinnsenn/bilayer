// [INPUT]: 依赖服务对话框状态与模板。
// [OUTPUT]: 验证添加与编辑服务的步骤。
// [POS]: 设置页回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useServiceDialog } from "./serviceDialog";
import { draftFromTemplate, templateList } from "./presets";
import type { Provider } from "../../../../extension/src/settingsTypes";
import { createProviderMutations, type ProviderMutations } from "../../../../extension/src/background/provider_mutations";

interface Pending {
  message: Record<string, unknown>;
  reply: (value: unknown) => void;
}
let data: Record<string, unknown>;
let pending: Pending[];
let storageError: boolean;
let permission: boolean;
let saveReply: (() => void) | null;
let holdSaveReply = false;
let runtime: { lastError?: { message: string }; sendMessage: (message: Record<string, unknown>, reply: Pending["reply"]) => void };
beforeEach(() => {
  data = { providers: [], aiProviderId: "" };
  pending = [];
  storageError = false;
  permission = true;
  saveReply = null;
  holdSaveReply = false;
  let mutations: ProviderMutations;
  runtime = {
    sendMessage(message, reply) {
      if (message.type === "BILAYER_MUTATE_PROVIDER") {
        void mutations.handle(message, {}).then(reply).catch(() => reply({ ok: false, errorCode: "storage_unavailable" }));
      } else pending.push({ message, reply });
    },
  };
  vi.stubGlobal("browser", undefined);
  vi.stubGlobal("chrome", {
    runtime,
    permissions: { request: async () => permission },
    storage: { local: {
      get(keys: Record<string, unknown>, reply: (value: unknown) => void) {
        reply(Object.fromEntries(Object.keys(keys).map((key) => [key, data[key] ?? keys[key]])));
      },
      set(update: Record<string, unknown>, reply: () => void) {
        if (holdSaveReply) {
          saveReply = () => {
            if (!storageError) Object.assign(data, update);
            if (storageError) runtime.lastError = { message: "disk unavailable" };
            reply();
            delete runtime.lastError;
          };
        } else {
          if (storageError) runtime.lastError = { message: "disk unavailable" };
          else Object.assign(data, update);
          reply();
          delete runtime.lastError;
        }
      },
    } },
  });
  mutations = createProviderMutations({ runtime: globalThis.chrome, isAllowedSender: () => true });
});
function added(browser: "safari" | "other" = "other") {
  const editor = useServiceDialog(() => browser);
  editor.open();
  editor.pickTemplate(templateList()[0]);
  editor.update("credential", "private-key");
  editor.update("model", "configured-model");
  return editor;
}
async function flush() {
  await Promise.resolve();
  await Promise.resolve();
}

describe("three-step add flow", () => {
  it("preserves an existing current service when adding a tested alternative", async () => {
    const saved: Provider = {
      ...draftFromTemplate(templateList()[0]), id: "current", credential: "synthetic-key", headers: [], model: "current-model",
      apiKind: "chat_completions", streamMode: "auto",
      modelParameters: { temperature: 0.2, top_p: null, max_tokens: null },
    };
    data.providers = [saved];
    data.aiProviderId = saved.id;
    const editor = added();
    const testing = editor.runTest();
    await flush();
    pending[0].reply({ ok: true, latencyMs: 900 });
    await testing;
    expect(await editor.save()).toBe(true);
    expect(data.providers).toEqual([saved, expect.objectContaining({ id: editor.draft.value.id })]);
    expect(data.aiProviderId).toBe("current");
  });

  it("opens on the template step and allows omitting the API key across presets", async () => {
    const editor = useServiceDialog(() => "other");
    editor.open();
    expect(editor.step.value).toBe(1);
    editor.pickTemplate(templateList()[0]);
    expect(editor.step.value).toBe(2);
    expect(editor.valid.value).toBe(false);
    editor.update("model", "manually-entered-model");
    expect(editor.valid.value).toBe(true);
    editor.goTo(3);
    expect(editor.step.value).toBe(3);
    const testing = editor.runTest();
    await flush();
    expect(pending[0].message).toMatchObject({
      type: "BILAYER_TEST_PROVIDER",
      target: { kind: "draft", provider: { credential: "", model: "manually-entered-model" } },
    });
    pending[0].reply({ ok: true, latencyMs: 120 });
    await testing;
    expect(await editor.save()).toBe(true);
    expect(data.providers).toEqual([expect.objectContaining({ id: editor.draft.value.id, credential: "" })]);
  });

  it("allows empty or whitespace-only credentials on Ollama, loopback, and custom HTTPS endpoints", async () => {
    const editor = useServiceDialog(() => "other");
    editor.open();
    editor.pickTemplate(templateList()[5]);
    expect(templateList()[5].id).toBe("ollama");
    editor.update("model", "manually-entered-model");
    expect(editor.valid.value).toBe(true);
    editor.update("endpoint", "http://127.0.0.1:11434/v1");
    editor.update("credential", "   ");
    expect(editor.valid.value).toBe(true);
    const testing = editor.runTest();
    await flush();
    expect(pending[0].message).toMatchObject({
      type: "BILAYER_TEST_PROVIDER",
      target: { kind: "draft", provider: { endpoint: "http://127.0.0.1:11434/v1/chat/completions", credential: "" } },
    });
    pending[0].reply({ ok: true, latencyMs: 100 });
    await testing;
    editor.update("endpoint", "https://proxy.example/v1/chat/completions");
    editor.update("credential", "   ");
    expect(editor.valid.value).toBe(true);
  });
});

describe("private service editor", () => {
  it("tests edited credentials, headers and parameters without creating a stored provider", async () => {
    const saved: Provider = {
      ...draftFromTemplate(templateList()[0]), id: "saved", credential: "old-key", headers: [], model: "saved-model",
      apiKind: "chat_completions", streamMode: "auto",
      modelParameters: { temperature: 0.2, top_p: null, max_tokens: null },
    };
    data.providers = [saved];
    const editor = useServiceDialog(() => "other");
    editor.open(saved);
    editor.update("credential", "new-key");
    editor.update("headers", [{ name: "X-Key", value: "header-secret" }, { name: "", value: "" }]);
    editor.update("parameters", { temperature: "", top_p: "0.5", max_tokens: "100" });
    const testing = editor.runTest();
    await flush();
    expect(pending[0].message).toMatchObject({
      type: "BILAYER_TEST_PROVIDER",
      target: { kind: "draft", provider: {
        credential: "new-key", headers: [{ name: "x-key", value: "header-secret" }],
        modelParameters: { temperature: null, top_p: 0.5, max_tokens: 100 },
      } },
    });
    expect(data.providers).toEqual([saved]);
    pending[0].reply({ ok: true, latencyMs: 900 });
    await testing;
    expect(await editor.save()).toBe(true);
    expect(data.providers).toMatchObject([{ credential: "new-key" }]);
  });

  it.each([
    { temperature: "3", top_p: "", max_tokens: "" },
    { temperature: "", top_p: "0", max_tokens: "" },
    { temperature: "", top_p: "", max_tokens: "1.5" },
    { temperature: "NaN", top_p: "", max_tokens: "" },
  ])("keeps invalid parameter input and blocks test, discovery and save: %o", async (parameters) => {
    const editor = added();
    editor.update("parameters", parameters);
    await editor.runTest();
    await editor.discover();
    expect(await editor.save()).toBe(false);
    expect(editor.draft.value.parameters).toEqual(parameters);
    expect(editor.parameterValidation.value.ok).toBe(false);
    expect(pending).toEqual([]);
    expect(data.providers).toEqual([]);
  });

  it("blocks duplicate/forbidden header names and Safari UA without dispatching", async () => {
    const editor = added();
    editor.update("headers", [{ name: "X-Key", value: "a" }, { name: "x-key", value: "b" }]);
    await editor.runTest();
    expect(editor.headerValidation.value.ok).toBe(false);
    editor.update("headers", [{ name: "Authorization", value: "secret" }]);
    await editor.runTest();
    const safari = added("safari");
    safari.update("headers", [{ name: "User-Agent", value: "custom" }]);
    await safari.runTest();
    expect(safari.safariUaRow.value).toBe(0);
    expect(pending).toEqual([]);
  });

  it("invalidates a previous test after even an invalid parameter edit", async () => {
    const editor = added();
    const testing = editor.runTest();
    await flush();
    pending[0].reply({ ok: true, latencyMs: 900 });
    await testing;
    expect(editor.tested.value).toBe(true);
    editor.update("parameters", { temperature: "3", top_p: "", max_tokens: "" });
    expect(editor.tested.value).toBe(false);
    expect(await editor.save()).toBe(false);
  });

  it("releases secrets on cancel and drops a late test result after reopen", async () => {
    const editor = added();
    editor.update("headers", [{ name: "X-Key", value: "secret-value" }]);
    const testing = editor.runTest();
    await flush();
    editor.close();
    expect(editor.draft.value.credential).toBe("");
    expect(editor.draft.value.headers).toEqual([]);
    editor.open();
    pending[0].reply({ ok: true, latencyMs: 900 });
    await testing;
    expect(editor.tested.value).toBe(false);
    expect(editor.result.value).toBeNull();
    expect(data.providers).toEqual([]);
  });

  it("switching template discards secrets and a failed test preserves the draft", async () => {
    const editor = added();
    editor.update("headers", [{ name: "X-Key", value: "secret" }]);
    editor.pickTemplate(templateList()[1]);
    expect(editor.draft.value.credential).toBe("");
    expect(editor.draft.value.headers).toEqual([]);
    editor.update("credential", "retained");
    editor.update("model", "replacement-model");
    const testing = editor.runTest();
    await flush();
    pending[0].reply({ ok: false, errorCode: "headers_unsupported" });
    await testing;
    expect(editor.result.value?.reasonKey).toBe("providerErrorHeadersUnsupported");
    expect(editor.draft.value.credential).toBe("retained");
    expect(await editor.save()).toBe(false);
  });

  it("denied endpoint permission blocks dispatch and saving a changed endpoint after a successful test", async () => {
    const editor = added();
    const testing = editor.runTest();
    await flush();
    pending[0].reply({ ok: true, latencyMs: 900 });
    await testing;
    expect(editor.tested.value).toBe(true);

    editor.update("endpoint", "https://example.test");
    permission = false;
    await editor.runTest();
    expect(editor.errorKey.value).toBe("providerErrorPermissionDenied");
    expect(pending).toHaveLength(1);
    expect(await editor.save()).toBe(false);
    expect(data).toEqual({ providers: [], aiProviderId: "" });
  });

  it("reports write failure, retains the draft and saves exactly once on retry", async () => {
    const editor = added();
    const testing = editor.runTest();
    await flush();
    pending[0].reply({ ok: true, latencyMs: 900 });
    await testing;
    storageError = true;
    expect(await editor.save()).toBe(false);
    expect(editor.saveError.value).toBe("providerWriteFailed");
    expect(editor.draft.value.credential).toBe("private-key");
    storageError = false;
    expect(await editor.save()).toBe(true);
    expect(data.aiProviderId).toBe(editor.draft.value.id);
    expect((data.providers as Provider[]).filter((provider) => provider.id === data.aiProviderId)).toHaveLength(1);
  });

  it("keeps endpoint and API type consistent and blocks dispatch on a mismatch", async () => {
    const editor = added();
    editor.update("endpoint", "https://api.openai.com/v1/chat/completions");
    expect(editor.endpoint.value).toBe("https://api.openai.com/v1/chat/completions");
    expect(editor.apiKindMismatch.value).toBe(false);

    editor.update("apiKind", "responses");
    expect(editor.apiKindMismatch.value).toBe(true);
    expect(editor.valid.value).toBe(false);
    await editor.runTest();
    await editor.discover();
    expect(pending).toEqual([]);

    editor.update("endpoint", "https://api.openai.com/v1");
    expect(editor.endpoint.value).toBe("https://api.openai.com/v1/responses");
    expect(editor.apiKindMismatch.value).toBe(false);
    const testing = editor.runTest();
    await flush();
    expect(pending[0].message).toMatchObject({ target: { provider: {
      apiKind: "responses", streamMode: "auto", endpoint: "https://api.openai.com/v1/responses",
    } } });
    pending[0].reply({ ok: true, latencyMs: 900 });
    await testing;
    expect(await editor.save()).toBe(true);
    expect(data.providers).toMatchObject([{ apiKind: "responses", streamMode: "auto", endpoint: "https://api.openai.com/v1/responses" }]);
  });

  it("the first user-added service becomes current", async () => {
    const editor = added();
    const testing = editor.runTest();
    await flush();
    pending[0].reply({ ok: true, latencyMs: 900 });
    await testing;
    expect(await editor.save()).toBe(true);
    expect(data.providers).toEqual([expect.objectContaining({ id: editor.draft.value.id, credential: "private-key" })]);
    expect(data.aiProviderId).toBe(editor.draft.value.id);
  });

  it("shares one full discovery attempt while endpoint permission is pending", async () => {
    let replyPermission: (allowed: boolean) => void = () => {};
    vi.stubGlobal("chrome", {
      runtime,
      permissions: { request: () => new Promise<boolean>((resolve) => { replyPermission = resolve; }) },
    });
    const editor = added();
    editor.update("endpoint", "https://permission.test");
    const first = editor.discover();
    const second = editor.discover();
    expect(first).toBe(second);
    expect(editor.discovery.fetching.value).toBe(true);
    expect(pending).toEqual([]);
    replyPermission(true);
    await flush();
    expect(pending).toHaveLength(1);
    pending[0].reply({ ok: true, models: ["permitted-model"] });
    expect(await first).toBe(true);
    expect(editor.discovery.fetching.value).toBe(false);
  });
  it("dispatches one list request when repeated discover calls overlap", async () => {
    const editor = added();
    const first = editor.discover();
    await flush();
    const second = editor.discover();
    expect(first).toBe(second);
    expect(pending.filter(({ message }) => message.type === "BILAYER_LIST_MODELS")).toHaveLength(1);
    pending[0].reply({ ok: true, models: ["single-dispatch"] });
    expect(await second).toBe(true);
  });


  it("returns false and resets busy on denial so the user can retry", async () => {
    const editor = added();
    editor.update("endpoint", "https://provider.example/v1");
    permission = false;
    expect(await editor.discover()).toBe(false);
    expect(editor.discovery.fetching.value).toBe(false);
    expect(editor.errorKey.value).toBe("providerErrorPermissionDenied");
    permission = true;
    const retry = editor.discover();
    await flush();
    pending[0].reply({ ok: false, errorCode: "auth" });
    expect(await retry).toBe(false);
    expect(editor.discovery.fetching.value).toBe(false);
    const next = editor.discover();
    await flush();
    pending[1].reply({ ok: true, models: ["retry-model"] });
    expect(await next).toBe(true);
    expect(editor.errorKey.value).toBe("");
  });

  it.each(["close", "replace-fields"] as const)("invalidates a discovery after %s", async (change) => {
    const editor = added();
    const discovery = editor.discover();
    await flush();
    if (change === "close") editor.close();
    else editor.update("endpoint", "https://replacement.test");
    expect(editor.discovery.fetching.value).toBe(false);
    pending[0].reply({ ok: true, models: ["stale-model"] });
    expect(await discovery).toBe(false);
    expect(editor.discovery.fetching.value).toBe(false);
    expect(editor.discovery.models.value).toEqual([]);
  });

  it("keeps model discovery cached while canceling an in-flight lookup after a model edit", async () => {
    const editor = added();
    const initial = editor.discover();
    await flush();
    pending[0].reply({ ok: true, models: ["cached-model"] });
    expect(await initial).toBe(true);
    const stale = editor.discover();
    await flush();
    editor.update("model", "edited-model");
    expect(editor.discovery.fetching.value).toBe(false);
    expect(editor.discovery.models.value).toEqual(["cached-model"]);
    pending[1].reply({ ok: true, models: ["stale-model"] });
    expect(await stale).toBe(false);
    expect(editor.discovery.fetching.value).toBe(false);
    expect(editor.discovery.models.value).toEqual(["cached-model"]);
  });

  it("discovers models from the edited draft and discards a stale discovery after another edit", async () => {
    const editor = added();
    editor.update("headers", [{ name: "api-key", value: "key" }]);
    const discovery = editor.discover();
    await flush();
    expect(pending[0].message).toMatchObject({
      type: "BILAYER_LIST_MODELS", target: { kind: "draft", provider: { headers: [{ name: "api-key", value: "key" }] } },
    });
    editor.update("endpoint", "https://different.test");
    pending[0].reply({ ok: true, models: ["stale"] });
    await discovery;
    expect(editor.discovery.models.value).toEqual([]);
  });
  it.each(["saving", "failed-save"] as const)("invalidates a model response arriving after discovery enters %s", async (outcome) => {
    const editor = added();
    const testing = editor.runTest();
    await flush();
    pending[0].reply({ ok: true, latencyMs: 900 });
    await testing;
    const discovery = editor.discover();
    await flush();
    expect(pending[1].message.type).toBe("BILAYER_LIST_MODELS");
    holdSaveReply = true;
    storageError = outcome === "failed-save";
    const saving = editor.save();
    expect(editor.busy.value).toBe(true);
    await flush();
    if (outcome === "saving") {
      pending[1].reply({ ok: true, models: ["late-after-save"] });
      expect(await discovery).toBe(false);
      expect(editor.discovery.fetching.value).toBe(false);
      holdSaveReply = false;
      storageError = false;
      saveReply?.();
      expect(await saving).toBe(true);
    } else {
      saveReply?.();
      expect(await saving).toBe(false);
      expect(editor.saveError.value).toBe("providerWriteFailed");
      pending[1].reply({ ok: true, models: ["late-after-failed-save"] });
      expect(await discovery).toBe(false);
      expect(editor.discovery.fetching.value).toBe(false);
    }
  });
  it("fetches models for a custom service before a model ID has been entered", async () => {
    const editor = added();
    editor.update("model", "");
    const discovery = editor.discover();
    await flush();
    pending[0].reply({ ok: true, models: ["available-model"] });
    await discovery;
    expect(editor.discovery.models.value).toEqual(["available-model"]);
    expect(editor.valid.value).toBe(false);
  });

  it("preserves discovered models when editing the model field while still invalidating a previous test", async () => {
    const editor = added();
    const discovery = editor.discover();
    await flush();
    pending[0].reply({ ok: true, models: ["gpt-4.1", "gpt-4.1-mini"] });
    await discovery;
    expect(editor.discovery.models.value).toEqual(["gpt-4.1", "gpt-4.1-mini"]);

    const testing = editor.runTest();
    await flush();
    pending[1].reply({ ok: true, latencyMs: 900 });
    await testing;
    expect(editor.tested.value).toBe(true);

    editor.update("model", "gpt-4.1");
    expect(editor.tested.value).toBe(false);
    expect(editor.discovery.models.value).toEqual(["gpt-4.1", "gpt-4.1-mini"]);
    expect(editor.discovery.completed.value).toBe(true);

    editor.update("name", "Custom service");
    editor.update("streamMode", "never");
    expect(editor.discovery.models.value).toEqual(["gpt-4.1", "gpt-4.1-mini"]);
    expect(editor.discovery.completed.value).toBe(true);
  });

  it("tests within the 20s first-line window stay saveable and over-window tests do not", async () => {
    for (const [latencyMs, state, key] of [
      [1200, "success", "providerLatencySuitable"],
      [12000, "warning", "providerLatencySlow"],
    ] as const) {
      const editor = added();
      const testing = editor.runTest();
      await flush();
      pending.at(-1)!.reply({ ok: true, latencyMs });
      await testing;
      expect(editor.result.value).toMatchObject({ state, key });
      expect(editor.tested.value).toBe(true);
      expect(await editor.save()).toBe(true);
    }

    const editor = added();
    const testing = editor.runTest();
    await flush();
    pending.at(-1)!.reply({ ok: true, latencyMs: 25000 });
    await testing;
    expect(editor.result.value).toMatchObject({ state: "error", key: "providerLatencyTooSlow", passed: false });
    expect(editor.tested.value).toBe(false);
    expect(await editor.save()).toBe(false);
  });

  it("a success reply without a usable latency is reported as invalid and does not pass the test", async () => {
    for (const reply of [
      { ok: true },
      { ok: true, latencyMs: -1 },
      { ok: true, latencyMs: Number.NaN },
    ]) {
      const editor = added();
      const testing = editor.runTest();
      await flush();
      pending.at(-1)!.reply(reply);
      await testing;
      expect(editor.result.value).toMatchObject({
        state: "error", key: "providerFailPrefix", reasonKey: "providerErrorInvalidResponse", passed: false,
      });
      expect(editor.tested.value).toBe(false);
      expect(await editor.save()).toBe(false);
      expect(data.providers).toEqual([]);
    }
  });

  it("a late permission rejection cannot replace the reopened dialog status", async () => {
    let replyPermission: (allowed: boolean) => void = () => {};
    vi.stubGlobal("chrome", {
      runtime,
      permissions: { request: () => new Promise<boolean>((resolve) => { replyPermission = resolve; }) },
    });
    const editor = added();
    editor.update("endpoint", "https://permission.test");
    const testing = editor.runTest();
    editor.close();
    editor.open();
    replyPermission(false);
    await testing;
    expect(editor.errorKey.value).toBe("");
    expect(pending).toEqual([]);
  });

  it("renaming a pending-secret service without running a passing test preserves pendingSecrets", async () => {
    const imported: Provider = {
      ...draftFromTemplate(templateList()[0]),
      id: "imported-pending",
      name: "Imported OpenAI",
      credential: "",
      headers: [],
      model: "gpt-4.1-mini",
      apiKind: "chat_completions",
      streamMode: "auto",
      modelParameters: { temperature: 0.2, top_p: null, max_tokens: null },
      pendingSecrets: { credential: true, headers: true },
    };
    data.providers = [imported];
    data.aiProviderId = imported.id;
    const editor = useServiceDialog(() => "other");
    editor.open(imported);
    editor.update("name", "Renamed OpenAI");
    expect(await editor.save()).toBe(true);
    expect((data.providers as Provider[])[0].name).toBe("Renamed OpenAI");
    expect((data.providers as Provider[])[0].pendingSecrets).toEqual({ credential: true, headers: true });

    // Running a passing connection test in this editing session clears remaining pendingSecrets on save.
    const testing = editor.runTest();
    await flush();
    pending.at(-1)!.reply({ ok: true, latencyMs: 500 });
    await testing;
    expect(await editor.save()).toBe(true);
    expect((data.providers as Provider[])[0].pendingSecrets).toBeUndefined();
  });
});
