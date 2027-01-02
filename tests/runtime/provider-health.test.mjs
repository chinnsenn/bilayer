// [INPUT]: 服务健康契约、后台健康注册表、provider_service 与 provider_mutations。
// [OUTPUT]: 验证配置指纹、状态迁移、限流到期放行、附加请求隔离、草稿隔离与变更失效。
// [POS]: AI 服务全局健康状态单一真相的单元测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { describe, expect, it } from "vitest";
import {
  isNewerProviderHealthSnapshot,
  isProviderHealthSnapshot,
  providerConfigFingerprint,
  providerHealthToFailure,
} from "../../extension/src/providerHealth";
import {
  classifyHealthFailure,
  classifyOptionalHealthFailure,
  createProviderHealthStore,
} from "../../extension/src/background/provider_health_store";
import { createProviderService } from "../../extension/src/background/provider_service";
import { createProviderMutations } from "../../extension/src/background/provider_mutations";
import { requestGlossaryCompletion } from "../../extension/src/background/translation_glossary_completion";

function makeProvider(overrides = {}) {
  return {
    id: "magpie",
    name: "magpie",
    templateId: "custom",
    endpoint: "https://api-airouter.example/v1/chat/completions",
    apiKind: "chat_completions",
    streamMode: "never",
    model: "group/always-free",
    credential: "sk-test-token",
    headers: [],
    modelParameters: { temperature: null, max_tokens: null, top_p: null },
    ...overrides,
  };
}

function makeRuntime(initial = {}, { permissionsOk = true } = {}) {
  const storage = { ...initial };
  const runtime = {
    runtime: {
      id: "ext-test-id",
      lastError: null,
      getURL: (p = "") => `moz-extension://ext-test-id/${p}`,
      sendMessage: () => {},
      onMessage: { addListener: () => {}, removeListener: () => {} },
    },
    storage: {
      local: {
        get: (defaults, cb) => {
          const out = {};
          if (Array.isArray(defaults)) {
            for (const key of defaults) if (key in storage) out[key] = storage[key];
          } else {
            for (const [key, fallback] of Object.entries(defaults)) out[key] = key in storage ? storage[key] : fallback;
          }
          cb(out);
        },
        set: (values, cb) => {
          Object.assign(storage, values);
          cb();
        },
      },
    },
    permissions: {
      contains: async () => permissionsOk,
    },
    i18n: {
      getUILanguage: () => "en",
    },
  };
  return { runtime, storage };
}

function makeSettings(storage) {
  return {
    defaultProviderId: "magpie",
    pickProvider: (providers, id) => (Array.isArray(providers) ? providers.find((p) => p?.id === id) ?? null : null),
    read: async (defaults) => {
      const out = {};
      if (Array.isArray(defaults)) {
        for (const key of defaults) if (key in storage) out[key] = storage[key];
      } else {
        for (const [key, fallback] of Object.entries(defaults)) out[key] = key in storage ? storage[key] : fallback;
      }
      return out;
    },
    readTranslation: async () => ({ provider: null, aiStyleGuide: "", aiGlossaryEnabled: false, stored: storage }),
    onInstalled: async () => {},
  };
}

function probeOkResponse() {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: "[[c1]] 你好。 [[c2]] 保持镇定。 [[c3]] 我们应该离开了。 [[c4]] 没人注意到。" }, finish_reason: "stop" }],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

describe("providerHealth contract & store", () => {
  it("computes deterministic, secret-free config fingerprints", () => {
    const a = makeProvider();
    const b = makeProvider();
    const changedModel = makeProvider({ model: "other-model" });
    const changedKey = makeProvider({ credential: "sk-different" });
    const fpA = providerConfigFingerprint(a);
    expect(fpA).toBe(providerConfigFingerprint(b));
    expect(fpA).not.toBe(providerConfigFingerprint(changedModel));
    expect(fpA).not.toBe(providerConfigFingerprint(changedKey));
    expect(fpA.includes("sk-test-token")).toBe(false);
  });

  it("tracks monotonic revision, bootId ordering, and snapshot validation", () => {
    let now = 1000;
    const store = createProviderHealthStore({ clock: () => now, bootId: "boot-1" });
    const events = [];
    store.onChange((snap) => events.push(snap));

    const fp = providerConfigFingerprint(makeProvider());
    expect(store.recordSuccess("magpie", fp)).toBe(true);
    expect(store.recordSuccess("magpie", fp)).toBe(false);
    expect(events).toHaveLength(1);
    expect(isProviderHealthSnapshot(events[0])).toBe(true);

    now = 2000;
    expect(store.recordFailure("magpie", fp, { classification: "user_action", reason: "configuration", batchId: "b1" })).toBe(true);
    expect(events).toHaveLength(2);
    expect(events[1].revision).toBe(2);
    expect(isNewerProviderHealthSnapshot(events[0], events[1])).toBe(true);
    expect(isNewerProviderHealthSnapshot(events[1], events[0])).toBe(false);
    expect(isNewerProviderHealthSnapshot(events[1], { bootId: "boot-2", revision: 0 })).toBe(true);

    const gate = store.gate("magpie", fp, now);
    expect(gate.allowed).toBe(false);
    if (!gate.allowed) {
      expect(gate.classification).toBe("user_action");
      expect(gate.reason).toBe("configuration");
      expect(gate.batchId).toBe("b1");
    }

    expect(store.gate("magpie", "other-fp", now).allowed).toBe(true);
    expect(store.entryOf("magpie", "other-fp")).toBeNull();

    expect(store.reset("magpie")).toBe(true);
    expect(store.reset("magpie")).toBe(false);
    expect(events).toHaveLength(3);
    expect(store.gate("magpie", fp, now).allowed).toBe(true);

    // 用户重试即使没有记录可清，也要让播放页看到一次更新的快照。
    store.retry("magpie");
    expect(events).toHaveLength(4);
    expect(isNewerProviderHealthSnapshot(events[2], events[3])).toBe(true);
    expect(events[3].entries).toEqual({});
  });

  it("allows demand-driven retry once rate_limit window expires", () => {
    let now = 5000;
    const store = createProviderHealthStore({ clock: () => now, bootId: "boot-rl" });
    const fp = providerConfigFingerprint(makeProvider());
    store.recordFailure("magpie", fp, { classification: "rate_limit", reason: "rate_limit", retryAt: 15000 });

    const blocked = store.gate("magpie", fp, 10000);
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.classification).toBe("rate_limit");
      expect(blocked.retryAt).toBe(15000);
    }
    expect(providerHealthToFailure(store.entryOf("magpie", fp), 10000)).toBeTruthy();

    expect(store.gate("magpie", fp, 15000).allowed).toBe(true);
    expect(providerHealthToFailure(store.entryOf("magpie", fp), 15000)).toBeNull();
  });

  it("prunes deleted provider ids and classifies only service-level errors", () => {
    const store = createProviderHealthStore({ bootId: "boot-p" });
    store.recordFailure("a", "fp-a", { classification: "user_action", reason: "auth" });
    store.recordFailure("b", "fp-b", { classification: "user_action", reason: "quota" });
    expect(store.prune(new Set(["b"]))).toBe(true);
    expect(store.entryOf("a")).toBeNull();
    expect(store.entryOf("b")).toBeTruthy();

    expect(classifyHealthFailure("auth")).toEqual({ classification: "user_action", reason: "auth" });
    expect(classifyHealthFailure("model_not_found")).toEqual({ classification: "user_action", reason: "model_not_found" });
    expect(classifyHealthFailure("rate_limit", 999)).toEqual({ classification: "rate_limit", reason: "rate_limit", retryAt: 999 });
    expect(classifyHealthFailure("unavailable")).toBeNull();
    expect(classifyHealthFailure("context_changed")).toBeNull();
    expect(classifyHealthFailure("invalid_response")).toBeNull();
  });
});

describe("optional requests and main translation", () => {
  it("reports service-level failures but not a request the service merely rejects", () => {
    expect(classifyOptionalHealthFailure("configuration")).toBeNull();
    for (const code of ["auth", "quota", "model_not_found", "rate_limit"]) {
      expect(classifyOptionalHealthFailure(code, 999)).toEqual(classifyHealthFailure(code, 999));
    }
    expect(classifyOptionalHealthFailure("unavailable")).toBeNull();
  });

  it.each([
    [400, "healthy", { error: { message: "This model only supports stream mode" } }],
    [401, "blocked", { error: { message: "bad key" } }],
    [402, "blocked", {}],
    [404, "blocked", { error: { code: "model_not_found" } }],
    [429, "rate_limited", {}],
  ])("glossary completion HTTP %i leaves the service %s", async (status, expected, body) => {
    const provider = makeProvider({ streamMode: "always" });
    const fp = providerConfigFingerprint(provider);
    const health = createProviderHealthStore({ bootId: "boot-opt" });
    health.recordSuccess(provider.id, fp);
    const result = await requestGlossaryCompletion({
      glossary: {}, transport: { request: async () => Response.json(body, { status }) },
      provider, endpoint: provider.endpoint,
      snapshot: { credential: provider.credential, headers: [], parameters: {}, modelParametersKey: "{}" },
      mediaId: "netflix:42", sourceLanguage: "en", targetLanguage: "zh-Hans", items: [], contextBefore: [],
      workId: "w", originalView: {}, missing: [], signal: new AbortController().signal,
      clock: { now: () => 1000, setTimeout, clearTimeout }, health,
      beforeDispatch: async () => {}, verifyContext: async () => {}, onDispatch: () => {}, onResponse: () => {},
    });
    expect(result.size).toBe(0);
    expect(health.entryOf(provider.id, fp)?.status).toBe(expected);
    expect(health.gate(provider.id, fp, 1000).allowed).toBe(expected === "healthy");
  });
});

describe("provider_service draft vs saved probe health isolation", () => {
  it("updates saved provider health when unchanged draft probe passes, and isolates modified drafts", async () => {
    const saved = makeProvider();
    const fp = providerConfigFingerprint(saved);
    const { runtime, storage } = makeRuntime({ providers: [saved], aiProviderId: saved.id });
    const settings = makeSettings(storage);
    const health = createProviderHealthStore({ bootId: "boot-svc" });
    const originalFetch = globalThis.fetch;
    let nextResponse = () => probeOkResponse();
    globalThis.fetch = async () => nextResponse();
    try {
      const svc = createProviderService({ runtime, settings, context: { isAllowedTestSender: () => true }, health });

      health.recordFailure(saved.id, fp, { classification: "user_action", reason: "configuration", batchId: "b-old" });
      expect(health.entryOf(saved.id, fp)?.status).toBe("blocked");

      const modifiedDraft = { ...saved, model: "experimental-model" };
      const draftRes = await svc.testProviderConnection({ kind: "draft", provider: modifiedDraft }, {});
      expect(draftRes.ok).toBe(true);
      expect(health.entryOf(saved.id, fp)?.status).toBe("blocked");

      const matchingDraftRes = await svc.testProviderConnection({ kind: "draft", provider: { ...saved } }, {});
      expect(matchingDraftRes.ok).toBe(true);
      expect(health.entryOf(saved.id, fp)?.status).toBe("healthy");

      nextResponse = () => new Response(JSON.stringify({ error: { code: "model_not_found" } }), { status: 404 });
      const failRes = await svc.testProviderConnection({ kind: "saved", providerId: saved.id }, {});
      expect(failRes.ok).toBe(false);
      expect(failRes.errorCode).toBe("model_not_found");
      expect(health.entryOf(saved.id, fp)?.status).toBe("blocked");
      expect(health.entryOf(saved.id, fp)?.reason).toBe("model_not_found");

      const readiness = await svc.aiReadinessSnapshot();
      expect(readiness.health?.status).toBe("blocked");
      expect(readiness.healthBootId).toBe("boot-svc");
      expect(readiness.healthRevision).toBe(health.snapshot().revision);

      // 换成没有记录的配置时，条目为空，修订仍是全局值：播放页靠它判断新旧。
      storage.providers = [makeProvider({ credential: "sk-new" })];
      const rekeyed = await svc.aiReadinessSnapshot();
      expect(rekeyed.health).toBeNull();
      expect(rekeyed.healthRevision).toBe(health.snapshot().revision);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("emits mutation events so provider mutations invalidate health", async () => {
    const saved = makeProvider();
    const { runtime } = makeRuntime({ providers: [saved], aiProviderId: saved.id });
    const events = [];
    const mutations = createProviderMutations({
      runtime,
      isAllowedSender: () => true,
      onMutated: (event) => events.push(event),
    });
    const res = await mutations.handle({
      operation: { kind: "patch", id: saved.id, patch: { model: "group/always-free" } },
    }, {});
    expect(res.ok).toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0].kind).toBe("patch");
    expect(events[0].id).toBe(saved.id);
  });
});
