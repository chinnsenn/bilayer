// [INPUT]: 模拟存储微任务、UI 设置桥、后台服务写入与导入。
// [OUTPUT]: 覆盖设置读写、站点偏好合并与导入回包丢失。
// [POS]: 设置存储边界与后台消息集成测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadSettings, onSettingsChanged, valuesFromChanges, writeSettings, type Provider, type SettingsPatch } from "./storage";
import { createSettingsStore } from "../composables/useSettingsStore";
import { addProvider, patchProvider, removeProvider, commitProviders } from "../settings/services/providerOps";
import { createProviderMutations, type ProviderMutations } from "../../../extension/src/background/provider_mutations";

type Listener = (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area?: string) => void;

function install(initial: Record<string, unknown>) {
  const data: Record<string, unknown> = { ...initial };
  const listeners: Listener[] = [];
  const pageWrites: Record<string, unknown>[] = [];
  const backgroundWrites: Record<string, unknown>[] = [];
  const pageReads: string[][] = [];
  const control = {
    failNextBackgroundWrite: false,
    holdNextReply: undefined as Promise<void> | undefined,
    dropNextReply: undefined as "missing" | "lastError" | undefined,
    failNextPageRead: false,
    holdNextPageRead: undefined as { release: Promise<void>; started: () => void } | undefined,
  };
  let mutations: ProviderMutations;
  const runtime: {
    lastError?: { message: string };
    sendMessage: (message: Record<string, unknown>, reply: (value: unknown) => void) => void;
  } = { sendMessage(message, reply) {
    const { holdNextReply, dropNextReply } = control;
    control.holdNextReply = undefined;
    control.dropNextReply = undefined;
    void mutations.handle(message, {}).then(async (result) => {
      if (holdNextReply) await holdNextReply;
      if (dropNextReply === "lastError") runtime.lastError = { message: "message port closed" };
      try { reply(dropNextReply ? undefined : result); }
      finally { delete runtime.lastError; }
    }, () => reply({ ok: false, errorCode: "storage_unavailable" }));
  } };
  const local = {
    get(keys: string[] | Record<string, unknown>, cb: (value: Record<string, unknown>) => void) {
      queueMicrotask(async () => {
        const keyList = Array.isArray(keys) ? keys : Object.keys(keys);
        const values = structuredClone(Object.fromEntries(keyList.filter((key) => key in data).map((key) => [key, data[key]])));
        if (!Array.isArray(keys)) { cb({ ...keys, ...values }); return; }
        pageReads.push(keys);
        if (control.failNextPageRead) {
          control.failNextPageRead = false;
          runtime.lastError = { message: "storage read failed" };
          try { cb({}); } finally { delete runtime.lastError; }
          return;
        }
        const heldRead = control.holdNextPageRead;
        control.holdNextPageRead = undefined;
        if (heldRead) {
          heldRead.started();
          await heldRead.release;
        }
        cb(values);
      });
    },
    set(update: Record<string, unknown>, cb: () => void) {
      queueMicrotask(() => {
        if (!runtime.lastError) {
          const changes: Parameters<Listener>[0] = {};
          for (const [key, newValue] of Object.entries(update)) {
            changes[key] = { oldValue: data[key], newValue };
            data[key] = newValue;
          }
          for (const listener of listeners) listener(changes, "local");
        }
        cb();
      });
    },
  };
  const recordWrites = (writes: Record<string, unknown>[]) => ({
    ...local,
    set(update: Record<string, unknown>, cb: () => void) {
      writes.push(structuredClone(update));
      if (writes === backgroundWrites && control.failNextBackgroundWrite) {
        control.failNextBackgroundWrite = false;
        queueMicrotask(() => {
          runtime.lastError = { message: "quota" };
          cb();
          delete runtime.lastError;
        });
      } else local.set(update, cb);
    },
  });
  (globalThis as Record<string, unknown>).chrome = {
    storage: {
      local: recordWrites(pageWrites),
      onChanged: {
        addListener: (l: Listener) => listeners.push(l),
        removeListener: (l: Listener) => listeners.splice(listeners.indexOf(l), 1),
      },
    },
    runtime,
  };
  const background = { ...globalThis.chrome, storage: { ...globalThis.chrome.storage } };
  Object.assign(background.storage, { local: recordWrites(backgroundWrites) });
  mutations = createProviderMutations({ runtime: background, isAllowedSender: () => true });
  return { data, listeners, runtime, control, pageReads, pageWrites, backgroundWrites };
}

// Provider 现在必须带端点、模型、请求头与参数；夹具给出最小的合法服务。
const provider = (id: string, extra: Partial<Provider> = {}): Provider => ({
  id, name: id, endpoint: "https://example.test/v1", credential: "", model: "model",
  apiKind: "chat_completions", streamMode: "auto",
  headers: [], modelParameters: { temperature: null, top_p: null, max_tokens: null }, ...extra,
});

beforeEach(() => { delete (globalThis as Record<string, unknown>).browser; });
afterEach(() => {
  delete (globalThis as Record<string, unknown>).chrome;
});

describe("loadSettings", () => {
  it("只补齐缺省字段，保留已有值与 providers，不复制未知旧键", async () => {
    install({ translationOnly: true, aiRole: "secondary", providers: [provider("a")] });
    const loaded = await loadSettings();
    expect(loaded.translationOnly).toBe(true);
    expect(loaded.enabled).toBe(true);
    expect(loaded.aiCacheMode).toBe("session");
    expect(loaded.providers).toEqual([provider("a")]);
    expect(Object.hasOwn(loaded, "aiRole")).toBe(false);
  });

  it("providers 缺失时返回空数组而不是默认服务", async () => {
    install({});
    expect((await loadSettings()).providers).toEqual([]);
    expect((await loadSettings()).aiProviderId).toBe("");
  });

  it("明确保存的空服务列表保持为空", async () => {
    install({ providers: [], aiProviderId: "" });
    const loaded = await loadSettings();
    expect(loaded.providers).toEqual([]);
    expect(loaded.aiProviderId).toBe("");
  });
});

describe("provider message commits", () => {
  it("先读回最新 providers 再变换：不覆盖页面打开后别处新增的服务", async () => {
    const { data } = install({ providers: [provider("a")] });
    const staleSnapshot = [provider("a")]; // 设置页打开时的快照
    data.providers = [provider("a"), provider("b")]; // 引导页随后新增 b

    const written = await commitProviders(patchProvider("a", { name: "A2" }));

    expect(written.map((p) => p.id)).toEqual(["a", "b"]);
    expect(data.providers).toEqual([provider("a", { name: "A2" }), provider("b")]);
    expect(staleSnapshot).toHaveLength(1); // 快照本身不被当作写入依据
  });

  it("修改服务不会污染先前读到的原对象", async () => {
    const { data } = install({ providers: [provider("a")] });
    const original = data.providers as Provider[];
    await commitProviders(patchProvider("a", { name: "changed" }));
    expect(original[0].name).toBe("a");
  });

  it("存储为空时只写入用户新增的服务", async () => {
    const { data } = install({});
    await commitProviders(addProvider(provider("c")));
    expect(data.providers).toEqual([provider("c")]);
  });

  it("删除只移除指定服务", async () => {
    const { data } = install({ providers: [provider("a"), provider("b")] });
    await commitProviders(removeProvider("a"));
    expect(data.providers).toEqual([provider("b")]);
  });

  it("keeps provider writes in the background while saving ordinary page settings", async () => {
    const existing = provider("a");
    const added = provider("b");
    const edited = provider("b", { name: "Edited" });
    const { data, pageWrites, backgroundWrites } = install({ providers: [existing], aiProviderId: "a" });

    await commitProviders(addProvider(added));
    await commitProviders(patchProvider("b", { name: edited.name }));
    const store = createSettingsStore();
    await store.reload();
    expect(await store.selectProvider("b")).toBe(true);
    expect(await store.apply({ enabled: false })).toBe(true);
    store.stop();
    await commitProviders(removeProvider("a"));

    expect(pageWrites).toEqual([{ enabled: false }]);
    expect(backgroundWrites).toEqual([
      { providers: [existing, added], aiProviderId: "a" },
      { providers: [existing, edited], aiProviderId: "a" },
      { providers: [existing, edited], aiProviderId: "b" },
      { providers: [edited], aiProviderId: "b" },
    ]);
    expect(data).toEqual({ providers: [edited], aiProviderId: "b", enabled: false });
  });

  it("rejects an aliased import that carries a provider list", async () => {
    const initial = { providers: [provider("a"), provider("b")], aiProviderId: "a", enabled: true };
    const { data, pageWrites, backgroundWrites } = install(initial);
    const store = createSettingsStore();
    await store.reload();
    const mixed = { enabled: false, aiProviderId: "b", providers: [provider("b")] };
    const alias: Pick<SettingsPatch, "enabled"> = mixed;

    expect(await store.importSettings(alias)).toEqual({ ok: false, errorCode: "configuration" });
    store.stop();
    expect(pageWrites).toEqual([]);
    expect(backgroundWrites).toEqual([]);
    expect(data).toEqual(initial);
  });
});

describe("settings import commits", () => {
  it("keeps UI and persisted fields unchanged on a failed atomic write and retries the same import", async () => {
    const providers = [provider("a"), provider("b", { credential: "private", headers: [{ name: "X-Key", value: "secret" }] })];
    const initial = { providers, aiProviderId: "a", enabled: true };
    const { data, control, pageReads, pageWrites, backgroundWrites } = install(initial);
    const store = createSettingsStore();
    const imported = { enabled: false, aiProviderId: "b" };
    try {
      await store.reload();
      control.failNextBackgroundWrite = true;
      expect(await store.importSettings(imported)).toEqual({ ok: false, errorCode: "storage_unavailable" });
      expect(pageReads).toHaveLength(1);
      expect(data).toEqual(initial);
      expect(store.settings.value).toMatchObject({ aiProviderId: "a", enabled: true });
      expect(await store.retryPending()).toBe(false);

      expect(await store.importSettings(imported)).toEqual({
        ok: true,
        update: imported,
        skippedProviderId: false,
        addedProviders: 0,
        skippedProviders: 0,
        pendingSecretProviders: 0,
        keptCurrentProvider: false,
      });
      expect(pageWrites).toEqual([]);
      expect(backgroundWrites).toEqual([imported, imported]);
      expect(data).toEqual({ ...initial, ...imported });
      expect(store.settings.value).toMatchObject(imported);
      expect(store.providers.value).toEqual(initial.providers);
    } finally { store.stop(); }
  });

  it.each(["missing", "lastError"] as const)("verifies a committed import when the reply is lost (%s)", async (dropNextReply) => {
    const providers = [provider("a"), provider("b")];
    const { data, control, pageReads, pageWrites, backgroundWrites } = install({
      providers, aiProviderId: "a", enabled: true, sites: { ted: true, vimeo: true, netflix: false },
    });
    const store = createSettingsStore();
    const imported = { enabled: false, aiProviderId: "b", sites: { youtube: false, netflix: true } };
    const committed = { ...imported, sites: { ...imported.sites, bilibili: true, ted: true, vimeo: true } };
    try {
      await store.reload();
      control.dropNextReply = dropNextReply;
      expect(await store.importSettings(imported)).toEqual({ ok: true, verified: true });
      expect(pageReads.at(-1)).toEqual(["enabled", "aiProviderId", "sites"]);
      expect(data).toEqual({ providers, ...committed });
      expect(store.settings.value).toMatchObject(committed);
      expect(await store.retryPending()).toBe(false);
      expect(backgroundWrites).toEqual([committed]);
      expect(pageWrites).toEqual([]);
    } finally { store.stop(); }
  });

  it("leaves the outcome unconfirmed when a committed import loses its reply and storage cannot be read", async () => {
    const { data, control, pageReads, backgroundWrites } = install({ providers: [provider("a"), provider("b")], aiProviderId: "a", enabled: true });
    const store = createSettingsStore();
    const imported = { enabled: false, aiProviderId: "b" };
    try {
      await store.reload();
      control.dropNextReply = "lastError";
      control.failNextPageRead = true;
      expect(await store.importSettings(imported)).toEqual({ ok: false, unconfirmed: true });
      expect(pageReads.at(-1)).toEqual(["enabled", "aiProviderId"]);
      expect(data).toMatchObject(imported);
      expect(await store.retryPending()).toBe(false);
      expect(backgroundWrites).toEqual([imported]);
    } finally { store.stop(); }
  });

  it.each(["", "missing"])("does no write for a backup containing only an unavailable provider id (%j)", async (aiProviderId) => {
    const initial = { providers: [provider("a")], aiProviderId: "a" };
    const { data, pageWrites, backgroundWrites } = install(initial);
    const store = createSettingsStore();
    try {
      await store.reload();
      expect(await store.importSettings({ aiProviderId })).toEqual({
        ok: true,
        update: {},
        skippedProviderId: aiProviderId !== "",
        addedProviders: 0,
        skippedProviders: 0,
        pendingSecretProviders: 0,
        keptCurrentProvider: false,
      });
      expect(pageWrites).toEqual([]);
      expect(backgroundWrites).toEqual([]);
      expect(data).toEqual(initial);
      expect(store.settings.value?.aiProviderId).toBe("a");
    } finally { store.stop(); }
  });

  it.each(["acknowledged", "lost before read", "lost during read"])("preserves a concurrent provider deletion (%s)", async (timing) => {
    const a = provider("a");
    const { data, control, pageWrites, backgroundWrites } = install({ providers: [a, provider("b")], aiProviderId: "a", enabled: true });
    const store = createSettingsStore();
    const acknowledgement = Promise.withResolvers<void>();
    const importWritten = Promise.withResolvers<void>();
    const readStarted = Promise.withResolvers<void>();
    const readRelease = Promise.withResolvers<void>();
    const stopWatching = onSettingsChanged((changes) => {
      if (changes.aiProviderId?.newValue === "b") importWritten.resolve();
    });
    try {
      store.start();
      await store.reload();
      control.holdNextReply = acknowledgement.promise;
      if (timing !== "acknowledged") control.dropNextReply = "lastError";
      if (timing === "lost during read") control.holdNextPageRead = { started: readStarted.resolve, release: readRelease.promise };
      const imported = { enabled: false, aiProviderId: "b" };
      const saving = store.importSettings(imported);
      await importWritten.promise;
      if (timing === "lost during read") {
        acknowledgement.resolve();
        await readStarted.promise;
      }
      await commitProviders(removeProvider("b"));
      const enabled = timing === "lost during read";
      if (enabled) await writeSettings({ enabled });
      acknowledgement.resolve();
      readRelease.resolve();
      expect(await saving).toEqual(timing === "acknowledged"
        ? { ok: true, update: imported, skippedProviderId: false, addedProviders: 0, skippedProviders: 0, pendingSecretProviders: 0, keptCurrentProvider: false }
        : { ok: false, unconfirmed: true });
      expect(await store.retryPending()).toBe(false);
      expect(backgroundWrites).toEqual([imported, { providers: [a], aiProviderId: "a" }]);
      expect(pageWrites).toEqual(enabled ? [{ enabled }] : []);
      expect(data).toEqual({ providers: [a], enabled, aiProviderId: "a" });
      expect(store.settings.value).toMatchObject({ enabled, aiProviderId: "a" });
      expect(store.providers.value).toEqual([a]);
    } finally {
      acknowledgement.resolve();
      readRelease.resolve();
      stopWatching();
      store.stop();
    }
  });
});

describe("writeSettings", () => {
  it.each([
    { providers: [provider("b")] },
    { aiProviderId: "b" },
    { providers: [provider("b")], aiProviderId: "b" },
    { providers: undefined, aiProviderId: undefined },
  ])("rejects a mixed patch with hidden provider fields (%#)", async (providerFields) => {
    const initial = { providers: [provider("a"), provider("b")], aiProviderId: "a", enabled: true };
    const { data, pageWrites, backgroundWrites } = install(initial);
    const mixed = { enabled: false, ...providerFields };
    const alias: Pick<SettingsPatch, "enabled"> = mixed;

    await expect(writeSettings(alias)).rejects.toThrow("configuration");

    expect(pageWrites).toEqual([]);
    expect(backgroundWrites).toEqual([]);
    expect(data).toEqual(initial);
  });

  it("rejects a provider field without reading its getter", async () => {
    const { pageWrites, backgroundWrites } = install({});
    const mixed = {
      enabled: false,
      get providers(): never { throw new Error("provider value accessed"); },
    };
    const alias: Pick<SettingsPatch, "enabled"> = mixed;

    await expect(writeSettings(alias)).rejects.toThrow("configuration");
    expect(pageWrites).toEqual([]);
    expect(backgroundWrites).toEqual([]);
  });

  it("lastError 时 reject，使 commitUpdate 能回滚", async () => {
    const { runtime } = install({});
    runtime.lastError = { message: "quota" };
    await expect(writeSettings({ enabled: false })).rejects.toThrow("quota");
  });
});
describe("global second subtitle mode normalization", () => {
  it("normalizes the mode on load, changes, and writes without touching unrelated fields", async () => {
    const { data } = install({
      enabled: true,
      secondSubtitle: { kind: "native", language: "fr", preference: '["fr","legacy","subtitle"]' },
    });
    expect((await loadSettings()).secondSubtitle).toEqual({ kind: "native" });
    expect(data.enabled).toBe(true);

    expect(valuesFromChanges({
      enabled: { newValue: false },
      secondSubtitle: { newValue: { kind: "track", trackKey: "fr" } },
    })).toEqual({ enabled: false, secondSubtitle: { kind: "auto" } });

    const legacyUpdate = {
      enabled: false,
      secondSubtitle: { kind: "track", trackKey: "fr" },
    };
    const alias: Pick<SettingsPatch, "enabled"> = legacyUpdate;
    await writeSettings(alias);
    expect(data.enabled).toBe(false);
    expect(data.secondSubtitle).toEqual({ kind: "auto" });
  });
});

describe("onSettingsChanged", () => {
  it("外部站点偏好变更与首次加载共用内置默认值，保留可选站点并过滤未知项", async () => {
    const sites = { ted: true, vimeo: true, youtube: false, unknown: true };
    install({ sites });
    const patch = valuesFromChanges({ sites: { newValue: sites } });
    expect(patch.sites).toEqual({ youtube: false, netflix: true, bilibili: true, ted: true, vimeo: true });
    expect(patch.sites).toEqual((await loadSettings()).sites);
    expect(valuesFromChanges({ sites: {} }).sites).toEqual({ netflix: true, youtube: true, bilibili: true });
  });
  it("忽略非 local 区域，返回取消订阅函数", () => {
    const { listeners } = install({});
    const seen: string[] = [];
    const off = onSettingsChanged((changes) => seen.push(...Object.keys(changes)));
    listeners[0]({ a: {} }, "sync");
    listeners[0]({ b: {} }, "local");
    expect(seen).toEqual(["b"]);
    off();
    expect(listeners).toHaveLength(0);
  });

  it("valuesFromChanges：删除的键回落默认值，未知键丢弃", () => {
    install({});
    expect(valuesFromChanges({ translationOnly: { newValue: undefined }, enabled: { newValue: false },
      providers: { newValue: [] }, aiRole: { newValue: "secondary" } }))
      .toEqual({ translationOnly: false, enabled: false, providers: [] });
  });
});
