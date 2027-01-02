// [INPUT]: 服务写队列与后台消息测试宿主。
// [OUTPUT]: 验证并发服务写入、导入站点合并与授权边界。
// [POS]: 持久设置提交回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test, expect } from "vitest";
import { createWorker, settingsSender, sender, plain } from "./helpers/translationWorkerHarness.mjs";
import { createProviderMutations } from "../../extension/src/background/provider_mutations";

const welcome = { id: "extension-id", url: "extension://onboarding.html?step=2#ai", tab: { id: 4 } };
const provider = (id, patch = {}) => ({
  id, name: `Synthetic ${id}`, endpoint: "https://example.test/v1/chat/completions", model: `model-${id}`,
  credential: "synthetic-private-key", apiKind: "chat_completions", streamMode: "auto",
  headers: [{ name: "x-synthetic-key", value: "synthetic-header-value" }],
  modelParameters: { temperature: 0.4, top_p: 0.8, max_tokens: 256 }, ...patch,
});
const message = (operation) => ({ type: "BILAYER_MUTATE_PROVIDER", operation });
const noNetwork = async () => { throw new Error("provider writes must not use the network"); };

// 每次读取捕获当时快照后延迟回调：没有覆盖整个读改写的队列就会丢失其中一次操作。
function workerFor(store) {
  return createWorker(noNetwork, store, true, store, {
    get(defaults, callback, data) {
      const snapshot = structuredClone({ ...defaults, ...data });
      queueMicrotask(() => callback(snapshot));
    },
  });
}

test("settings and welcome concurrent additions both persist and only the first becomes current", async () => {
  const store = { providers: [], aiProviderId: "" };
  const worker = workerFor(store);
  const results = await Promise.all([
    worker(message({ kind: "add", provider: provider("settings-A") }), settingsSender),
    worker(message({ kind: "add", provider: provider("welcome-B") }), welcome),
  ]);
  expect(results.map((result) => result.ok)).toEqual([true, true]);
  expect(store).toEqual({ providers: [provider("settings-A"), provider("welcome-B")], aiProviderId: "settings-A" });
});

test("concurrent edits to different providers preserve both changes and their credentials", async () => {
  const store = { providers: [provider("a"), provider("b")], aiProviderId: "a" };
  const worker = workerFor(store);
  const results = await Promise.all([
    worker(message({ kind: "patch", id: "a", patch: { name: "Edited A", model: "new-model-a" } }), settingsSender),
    worker(message({ kind: "patch", id: "b", patch: { credential: "replacement-synthetic-key" } }), welcome),
  ]);
  expect(results.map((result) => result.ok)).toEqual([true, true]);
  expect(store).toEqual({ providers: [
    provider("a", { name: "Edited A", model: "new-model-a" }),
    provider("b", { credential: "replacement-synthetic-key" }),
  ], aiProviderId: "a" });
});

test.each(["a", "", "removed-id"])("adding with current id '%s' selects only when current is absent", async (aiProviderId) => {
  const store = { providers: [provider("a")], aiProviderId };
  const result = await workerFor(store)(message({ kind: "add", provider: provider("b") }), welcome);
  expect(result.ok).toBe(true);
  expect(store.providers).toEqual([provider("a"), provider("b")]);
  expect(store.aiProviderId).toBe(aiProviderId === "a" ? "a" : "b");
});

test("deletion keeps a valid current provider, otherwise selects the first remaining provider or clears it", async () => {
  const store = { providers: [provider("a"), provider("b"), provider("c")], aiProviderId: "b" };
  const worker = workerFor(store);
  for (const [id, remaining, selected] of [["c", ["a", "b"], "b"], ["b", ["a"], "a"], ["a", [], ""]]) {
    expect((await worker(message({ kind: "remove", id }), settingsSender)).ok).toBe(true);
    expect(store).toEqual({ providers: remaining.map((id) => provider(id)), aiProviderId: selected });
  }
});

test("explicit selection shares the mutation queue and cannot restore a deleted provider", async () => {
  const store = { providers: [provider("a"), provider("b")], aiProviderId: "a" };
  const worker = workerFor(store);
  const results = await Promise.all([
    worker(message({ kind: "select", id: "b" }), settingsSender),
    worker(message({ kind: "add", provider: provider("c") }), welcome),
    worker(message({ kind: "remove", id: "b" }), settingsSender),
    worker(message({ kind: "select", id: "b" }), settingsSender),
  ]);
  expect(results.map((result) => result.ok)).toEqual([true, true, true, false]);
  expect(store).toEqual({ providers: [provider("a"), provider("c")], aiProviderId: "a" });
});

test("provider mutations reject content, web pages, popup, foreign identity and prefix-spoofed UI URLs", async () => {
  const store = { providers: [provider("a")], aiProviderId: "a" };
  const worker = workerFor(store);
  const rejected = [
    sender,
    { ...sender, url: "https://www.netflix.com/watch/42", frameId: 0 },
    { id: "extension-id", url: "https://example.test/settings.html" },
    { id: "extension-id", url: "extension://popup.html" },
    { id: "foreign-extension", url: "extension://settings.html" },
    { id: "extension-id", url: "extension://settings.html.evil" },
    { id: "extension-id", url: "extension://onboarding.html/evil" },
    {},
  ];
  for (const from of rejected) {
    for (const operation of [
      { kind: "add", provider: provider("b") },
      { kind: "importSettings", settings: { enabled: false } },
    ]) {
      expect(plain(await worker(message(operation), from))).toEqual({ ok: false, errorCode: "configuration" });
    }
  }
  expect(store).toEqual({ providers: [provider("a")], aiProviderId: "a" });
});

test("invalid operations cannot change provider identity or overwrite the whole list", async () => {
  const store = { providers: [provider("a")], aiProviderId: "a" };
  const worker = workerFor(store);
  const invalid = [
    { kind: "replace", providers: [provider("b")] },
    { kind: "patch", id: "a", patch: { id: "b" } },
    { kind: "patch", id: "a", patch: { headers: [{ name: "Host", value: "evil.test" }] } },
    { kind: "patch", id: "a", patch: { modelParameters: { temperature: 5 } } },
    { kind: "patch", id: "missing", patch: { name: "Deleted service" } },
    { kind: "add", provider: provider("a") },
  ];
  for (const operation of invalid) {
    expect(plain(await worker(message(operation), settingsSender))).toEqual({ ok: false, errorCode: "configuration" });
  }
  expect(store).toEqual({ providers: [provider("a")], aiProviderId: "a" });
});

test("an authorized import rejects the entire patch when any field is outside the whitelist", async () => {
  const initial = { providers: [provider("a"), provider("b")], aiProviderId: "a", enabled: true };
  const store = structuredClone(initial);
  const worker = workerFor(store);
  for (const key of ["providers", "credential", "headers", "unknown", "aiContextCount"]) {
    const settings = { enabled: false, aiProviderId: "b", [key]: -1 };
    const result = await worker(message({ kind: "importSettings", settings }), settingsSender);
    expect(plain(result)).toEqual({ ok: false, errorCode: "configuration" });
    expect(store).toEqual(initial);
  }
});

test.each([
  [{ ted: true }, { netflix: false, youtube: true, bilibili: false }, { netflix: false, youtube: true, bilibili: false, ted: true }],
  [{ youtube: false }, { ted: true }, { netflix: true, youtube: false, bilibili: true, ted: true }],
  [{ ted: true, netflix: false }, { ted: false }, { netflix: false, youtube: true, bilibili: true, ted: false }],
])("import merges local sites %j with supplied keys %j", async (sites, patch, expected) => {
  const store = { sites };
  const result = await workerFor(store)(message({ kind: "importSettings", settings: { sites: patch } }), settingsSender);
  expect(plain(result)).toEqual({
    ok: true,
    update: { sites: expected },
    skippedProviderId: false,
    addedProviders: 0,
    skippedProviders: 0,
    pendingSecretProviders: 0,
    keptCurrentProvider: false,
  });
  expect(store.sites).toEqual(expected);
});

test("queued site imports read the preceding commit and omit sites when the backup has none", async () => {
  const store = { sites: { youtube: false } };
  const worker = workerFor(store);
  const results = await Promise.all([{ sites: { ted: true } }, { sites: { netflix: false } }, { enabled: true }]
    .map((settings) => worker(message({ kind: "importSettings", settings }), settingsSender)));
  expect(results.every((result) => result.ok)).toBe(true);
  expect(plain(results[2].update)).toEqual({ enabled: true });
  expect(store.sites).toEqual({ netflix: false, youtube: false, bilibili: true, ted: true });
});

test("an import queued behind provider deletion preserves the surviving provider and applies ordinary settings", async () => {
  const a = provider("a");
  const store = { providers: [a, provider("b")], aiProviderId: "a", enabled: true };
  const worker = workerFor(store);
  const [removed, imported] = await Promise.all([
    worker(message({ kind: "remove", id: "b" }), welcome),
    worker(message({ kind: "importSettings", settings: { enabled: false, aiProviderId: "b" } }), settingsSender),
  ]);
  expect(removed.ok).toBe(true);
  expect(plain(imported)).toEqual({
    ok: true,
    update: { enabled: false },
    skippedProviderId: true,
    addedProviders: 0,
    skippedProviders: 0,
    pendingSecretProviders: 0,
    keptCurrentProvider: false,
  });
  expect(store).toEqual({ providers: [a], aiProviderId: "a", enabled: false });
});

test.each([{}, { aiProviderId: "" }, { aiProviderId: "missing" }])(
  "an import without an available selection preserves local service configuration (%j)", async (selection) => {
    const a = provider("a");
    const store = { providers: [a], aiProviderId: "a", enabled: true };
    const result = await workerFor(store)(message({ kind: "importSettings", settings: { enabled: false, ...selection } }), settingsSender);
    expect(plain(result)).toEqual({
      ok: true,
      update: { enabled: false },
      skippedProviderId: selection.aiProviderId === "missing",
      addedProviders: 0,
      skippedProviders: 0,
      pendingSecretProviders: 0,
      keptCurrentProvider: false,
    });
    expect(store).toEqual({ providers: [a], aiProviderId: "a", enabled: false });
  },
);

test("a failed storage read reports storage_unavailable and does not poison subsequent saves", async () => {
  const store = { providers: [], aiProviderId: "" };
  let failRead = true;
  const worker = createWorker(noNetwork, store, true, store, {
    get(defaults, callback) {
      if (failRead) throw new Error("synthetic storage read failure");
      queueMicrotask(() => callback(structuredClone({ ...defaults, ...store })));
    },
  });
  expect(plain(await worker(message({ kind: "add", provider: provider("a") }), settingsSender)))
    .toEqual({ ok: false, errorCode: "storage_unavailable" });
  expect(store).toEqual({ providers: [], aiProviderId: "" });
  failRead = false;
  expect((await worker(message({ kind: "add", provider: provider("b") }), welcome)).ok).toBe(true);
  expect(store).toEqual({ providers: [provider("b")], aiProviderId: "b" });
});

test("save replies wait for storage completion, failed writes leave no partial selection and the queue recovers", async () => {
  let stored = { providers: [], aiProviderId: "" };
  let finishWrite;
  const runtime = {
    runtime: {},
    storage: { local: {
      get(defaults, reply) { queueMicrotask(() => reply(structuredClone({ ...defaults, ...stored }))); },
      set(update, reply) { finishWrite = (failure = false) => {
        if (failure) runtime.runtime.lastError = { message: "synthetic disk failure" };
        else stored = structuredClone(update);
        reply();
        delete runtime.runtime.lastError;
      }; },
    } },
  };
  const service = createProviderMutations({ runtime, isAllowedSender: () => true });
  let responded = false;
  const failed = service.handle(message({ kind: "add", provider: provider("a") }), {})
    .finally(() => { responded = true; });
  const failure = expect(failed).rejects.toThrow("storage_unavailable");
  await expect.poll(() => typeof finishWrite).toBe("function");
  expect(responded).toBe(false);
  expect(stored).toEqual({ providers: [], aiProviderId: "" });
  finishWrite(true);
  await failure;
  expect(stored).toEqual({ providers: [], aiProviderId: "" });
  finishWrite = undefined;
  const saved = service.handle(message({ kind: "add", provider: provider("b") }), {});
  await expect.poll(() => typeof finishWrite).toBe("function");
  finishWrite();
  expect((await saved).ok).toBe(true);
  expect(stored).toEqual({ providers: [provider("b")], aiProviderId: "b" });
});

test("atomic import adds sanitized services idempotently, never grants permissions, and filling secret clears pendingSecrets", async () => {
  const store = { providers: [], aiProviderId: "", enabled: true };
  const worker = workerFor(store);
  const exported = [{
    id: "backup-openai",
    name: "OpenAI Backup",
    endpoint: "",
    apiKind: "chat_completions",
    streamMode: "auto",
    model: "gpt-4.1-mini",
    modelParameters: { temperature: 0.2, top_p: null, max_tokens: null },
    credentialRedacted: true,
    hadCustomHeaders: true,
  }];
  const first = await worker(message({ kind: "importSettings", settings: { enabled: false, aiProviderId: "backup-openai" }, providers: exported }), settingsSender);
  expect(plain(first)).toEqual({
    ok: true,
    update: { enabled: false, aiProviderId: "backup-openai" },
    skippedProviderId: false,
    addedProviders: 1,
    skippedProviders: 0,
    pendingSecretProviders: 1,
    keptCurrentProvider: false,
  });
  expect(store.providers[0].pendingSecrets).toEqual({ credential: true, headers: true });
  expect(store.providers[0].credential).toBe("");

  // Duplicate import is strictly idempotent
  const second = await worker(message({ kind: "importSettings", settings: { enabled: false }, providers: exported }), settingsSender);
  expect(second.addedProviders).toBe(0);
  expect(second.skippedProviders).toBe(1);
  expect(store.providers.length).toBe(1);

  // Quick model-only patch keeps pendingSecrets intact
  await worker(message({ kind: "patch", id: "backup-openai", patch: { model: "gpt-4.1" } }), settingsSender);
  expect(store.providers[0].pendingSecrets).toEqual({ credential: true, headers: true });

  // Full save clearing pendingSecrets and adding credential removes pending flag
  await worker(message({ kind: "patch", id: "backup-openai", patch: { credential: "sk-restored", headers: [], pendingSecrets: null } }), settingsSender);
  expect(store.providers[0].credential).toBe("sk-restored");
  expect(store.providers[0].pendingSecrets).toBeUndefined();
});

test("partial guidance import preserves existing stored guidance flags", async () => {
  const store = {
    providers: [],
    aiProviderId: "",
    guidance: {
      entrySeen: false,
      settingsSeen: true,
      panelSeen: true,
      aiPromptDismissed: true,
      aiCostAcknowledged: true,
      aiPromptCount: 3,
    },
  };
  const worker = workerFor(store);
  const result = await worker(message({ kind: "importSettings", settings: { guidance: { entrySeen: true } } }), settingsSender);
  expect(result.ok).toBe(true);
  expect(store.guidance).toEqual({
    entrySeen: true,
    settingsSeen: true,
    panelSeen: true,
    aiPromptDismissed: true,
    aiCostAcknowledged: true,
    aiPromptCount: 3,
    localCachePromptPending: false,
  });
});
