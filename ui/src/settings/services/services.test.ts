// [INPUT]: 依赖翻译实例与中英文语言包。
// [OUTPUT]: 验证服务模板与本地化展示。
// [POS]: 设置页回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { readFileSync } from "node:fs";
import { createTranslator } from "../../../../extension/src/i18n";
import en from "../../../../extension/locales/en.json";
import zhCN from "../../../../extension/locales/zh_CN.json";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Provider } from "@/lib/storage";
import { createProviderMutations, type ProviderMutations } from "../../../../extension/src/background/provider_mutations";
import { describeConnectionTest, describeModelsFailure, describeProviderError, filterModels, modelsFromResult } from "./diagnostics";
import { inspectEndpointInput, isAcceptableEndpoint, normalizeProviderEndpoint, originPattern, parseEndpointInput } from "./endpoint";
import { draftFromTemplate, isOllamaEndpoint, providerEndpointLabel, templateList } from "./presets";
import {
  addProvider, commitProviders, patchProvider, removeProvider, selectedProvider,
  visibleProviders,
} from "./providerOps";

/* ---- 内存版 chrome.storage.local：回调推迟一个微任务 ---- */
function install(initial: Record<string, unknown>) {
  const data: Record<string, unknown> = { ...initial };
  let mutations: ProviderMutations;
  (globalThis as Record<string, unknown>).chrome = {
    storage: {
      local: {
        get(keys: Record<string, unknown> | string[], cb: (v: Record<string, unknown>) => void) {
          queueMicrotask(() => {
            const wanted = Array.isArray(keys) ? keys : Object.keys(keys);
            const base = Array.isArray(keys) ? {} : { ...keys };
            for (const k of wanted) if (k in data) base[k] = data[k];
            cb(base);
          });
        },
        set(update: Record<string, unknown>, cb: () => void) {
          queueMicrotask(() => { Object.assign(data, update); cb(); });
        },
      },
    },
    runtime: { sendMessage(message: Record<string, unknown>, reply: (value: unknown) => void) {
      void mutations.handle(message, {}).then(reply);
    } },
  };
  mutations = createProviderMutations({ runtime: globalThis.chrome, isAllowedSender: () => true });
  return data;
}
beforeEach(() => { delete (globalThis as Record<string, unknown>).browser; });
afterEach(() => { delete (globalThis as Record<string, unknown>).chrome; });

const p = (id: string, extra: Partial<Provider> = {}): Provider => ({
  id, name: id, model: "m", endpoint: "", credential: "", headers: [],
  apiKind: "chat_completions", streamMode: "auto",
  modelParameters: { temperature: 0.2, top_p: null, max_tokens: null }, ...extra,
});

describe("templates", () => {
  const { instance, t } = createTranslator();
  instance.addResourceBundle("en", "translation", {
    presetCustom: "自定义",
  });

  it("lists the six brand presets then the translated custom entry", () => {
    const list = templateList(t);
    expect(list.map((t) => t.id)).toEqual(["openai", "deepseek", "openrouter", "groq", "siliconflow", "ollama", "custom"]);
    // 品牌名不翻译：与原型格子一致，只有产品词“自定义”随界面语言变化
    expect(list.map((t) => t.label)).toEqual(["OpenAI", "DeepSeek", "OpenRouter", "Groq", "SiliconFlow", "Ollama", "自定义"]);
    // 卡片只显示基础地址：不把 API 请求路径拼进界面
    expect(providerEndpointLabel("", "openai")).toBe("https://api.openai.com/v1");
    expect(providerEndpointLabel("  ", "custom")).toBe("");
    expect(providerEndpointLabel(" https://api.deepseek.com/v1 ", "deepseek")).toBe("https://api.deepseek.com/v1");
    expect(providerEndpointLabel("https://api.deepseek.com/v1/chat/completions", "deepseek"))
      .toBe("https://api.deepseek.com/v1");
    expect(providerEndpointLabel("https://gw.example.test/openai/v1/responses", "custom"))
      .toBe("https://gw.example.test/openai/v1");
  });

  it("prefills name and endpoint, leaving model selection to the user", () => {
    const byId = Object.fromEntries(templateList(t).map((t) => [t.id, t]));
    expect(draftFromTemplate(byId.openai)).toEqual({ name: "OpenAI", endpoint: "", model: "", templateId: "openai" });
    expect(draftFromTemplate(byId.deepseek)).toEqual({
      name: "DeepSeek", endpoint: "https://api.deepseek.com/v1/chat/completions", model: "", templateId: "deepseek",
    });
    expect(byId.deepseek).not.toHaveProperty("models");
  });

  it("advanced summary pluralizes each count through i18next count keys", () => {
    const bundle = JSON.parse(readFileSync(new URL("../../../../extension/locales/en.json", import.meta.url), "utf8"));
    void en; void zhCN;
    const { instance, t } = createTranslator();
    instance.addResourceBundle("en", "translation", bundle);
    // count 选复数形式，p1 供本项目单次扫描的 {{p1}} 格式化器取值
    const summary = (headers: number, parameters: number) => t("serviceAdvancedSummary", {
      p1: t("serviceAdvancedHeaders", { count: headers, p1: String(headers) }),
      p2: t("serviceAdvancedParameters", { count: parameters, p1: String(parameters) }),
    });
    expect(summary(0, 1)).toBe("Advanced · 0 headers · 1 model parameter");
    expect(summary(1, 1)).toBe("Advanced · 1 header · 1 model parameter");
    expect(summary(2, 0)).toBe("Advanced · 2 headers · 0 model parameters");
  });

  it("custom source stays explicit and does not carry pricing metadata", () => {
    const custom = templateList(t).find((t) => t.isCustom)!;
    expect(draftFromTemplate(custom)).toEqual({ name: "", endpoint: "", model: "", templateId: "custom" });
    expect(custom).not.toHaveProperty("models");
    expect(custom).not.toHaveProperty("pricingUrl");
  });

  it("every preset endpoint passes the same validation the background applies", () => {
    for (const template of templateList(t)) if (template.endpoint) expect(isAcceptableEndpoint(template.endpoint)).toBe(true);
  });

  it("identifies only the exact Ollama endpoint for empty catalog hints", () => {
    expect(isOllamaEndpoint("http://localhost:11434/v1/chat/completions")).toBe(true);
    expect(isOllamaEndpoint("https://api.deepseek.com/v1/chat/completions")).toBe(false);
    expect(isOllamaEndpoint("")).toBe(false);
  });

  it("empty service lists expose no current provider", () => {
    expect(visibleProviders([])).toEqual([]);
    expect(selectedProvider([], "")).toBeNull();
  });
});

describe("endpoint inspection", () => {
  it("classifies each rejection before normalizing, and keeps the loopback exception", () => {
    expect(inspectEndpointInput("")).toEqual({ endpoint: "", issue: null });
    expect(inspectEndpointInput("   ")).toEqual({ endpoint: "", issue: null });
    expect(inspectEndpointInput("ftp://api.example.test/v1")).toEqual({ endpoint: null, issue: "invalid" });
    expect(inspectEndpointInput("not a url")).toEqual({ endpoint: null, issue: "invalid" });
    expect(inspectEndpointInput("https://user:pw@api.example.test/v1").issue).toBe("credentials");
    expect(inspectEndpointInput("https://api.example.test/v1?key=1").issue).toBe("query");
    expect(inspectEndpointInput("https://api.example.test/v1#frag").issue).toBe("query");
    expect(inspectEndpointInput("http://api.example.test/v1").issue).toBe("http");
    expect(inspectEndpointInput("http://localhost:11434/v1")).toEqual({
      endpoint: "http://localhost:11434/v1/chat/completions", issue: null,
    });
    expect(inspectEndpointInput("https://api.openai.com/v1").endpoint).toBe("https://api.openai.com/v1/chat/completions");
    expect(inspectEndpointInput("https://api.openai.com/v1", "responses").endpoint).toBe("https://api.openai.com/v1/responses");
  });
});

describe("provider operations serialize across pages", () => {
  it("retains simultaneous settings and onboarding additions", async () => {
    const data = install({ providers: [], aiProviderId: "" });
    await Promise.all([
      commitProviders(addProvider(p("settings-A"))),
      commitProviders(addProvider(p("welcome-B"))),
    ]);
    expect(data.providers).toEqual([p("settings-A"), p("welcome-B")]);
    expect(data.aiProviderId).toBe("settings-A");
  });

  it("retains simultaneous edits to different providers", async () => {
    const data = install({ providers: [p("a"), p("b")], aiProviderId: "a" });
    await Promise.all([
      commitProviders(patchProvider("a", { model: "model-a" })),
      commitProviders(patchProvider("b", { model: "model-b" })),
    ]);
    expect(data.providers).toEqual([p("a", { model: "model-a" }), p("b", { model: "model-b" })]);
  });

  it("add: appends to the freshly read list, not the page's stale snapshot", async () => {
    const data = install({ providers: [p("a")] });
    const stale = [p("a")]; // 页面打开时的快照
    data.providers = [p("a"), p("onboarding-added")]; // 引导页期间新增
    const next = await commitProviders(addProvider(p("new")));
    expect(next.map((x) => x.id)).toEqual(["a", "onboarding-added", "new"]);
    expect(stale).toHaveLength(1);
    expect((data.providers as Provider[]).map((x) => x.id)).toEqual(["a", "onboarding-added", "new"]);
  });

  it("edit: patches one id and keeps others, including ones added concurrently", async () => {
    const data = install({ providers: [p("a"), p("b")] });
    data.providers = [p("a"), p("b"), p("c")];
    const next = await commitProviders(patchProvider("b", { name: "renamed", credential: "k" }));
    expect(next.find((x) => x.id === "b")).toMatchObject({ name: "renamed", credential: "k" });
    expect(next.map((x) => x.id)).toEqual(["a", "b", "c"]);
    expect(next.find((x) => x.id === "a")).toEqual(p("a"));
  });

  it("delete: removes only the target id and keeps concurrent additions", async () => {
    install({ providers: [p("a"), p("b"), p("c-concurrent")] });
    const next = await commitProviders(removeProvider("b"));
    expect(next.map((x) => x.id)).toEqual(["a", "c-concurrent"]);
  });

  it("delete: removing the last service clears the list and current selection", async () => {
    const data = install({ providers: [p("only")], aiProviderId: "only" });
    const next = await commitProviders(removeProvider("only"));
    expect(next).toEqual([]);
    expect(data.providers).toEqual([]);
    expect(data.aiProviderId).toBe("");
  });

  it("empty storage adds only the requested service", async () => {
    const data = install({});
    const next = await commitProviders(addProvider(p("first")));
    expect(next).toEqual([p("first")]);
    expect(data.providers).toEqual(next);
  });

  it("two overlapping edits on different providers both survive when serialized", async () => {
    install({ providers: [p("a"), p("b")] });
    await commitProviders(patchProvider("a", { model: "m-a" }));
    const next = await commitProviders(patchProvider("b", { model: "m-b" }));
    expect(next.map((x) => x.model)).toEqual(["m-a", "m-b"]);
  });

  it("helpers: empty list stays empty, selection survives unrelated deletes", async () => {
    expect(visibleProviders([])).toEqual([]);
    expect(visibleProviders([p("a")]).map((x) => x.id)).toEqual(["a"]);
    const data = install({ providers: [p("a"), p("b"), p("c")], aiProviderId: "b" });
    await commitProviders(removeProvider("c"));
    expect(data.aiProviderId).toBe("b");
    await commitProviders(removeProvider("b"));
    expect(data.aiProviderId).toBe("a");
    await commitProviders(removeProvider("a"));
    expect(data.aiProviderId).toBe("");
  });
});

describe("storage boundary normalizes stored providers", () => {
  it("fills headers and model parameters for services saved before those fields existed", () => {
    const legacy = { id: "legacy", name: "Legacy", model: "m", endpoint: "", credential: "k" };
    const [provider] = visibleProviders([legacy as unknown as Provider]);
    expect(provider.headers).toEqual([]);
    expect(provider.modelParameters).toEqual({ temperature: 0.2, top_p: null, max_tokens: null });
  });

  it("keeps valid headers and parameters instead of overwriting them", () => {
    const parameters = { temperature: 1, top_p: 0.5, max_tokens: 64 };
    const stored = p("a", { headers: [{ name: "X-Key", value: "secret" }], modelParameters: parameters });
    expect(visibleProviders([stored])[0]).toEqual({
      ...stored, headers: [{ name: "x-key", value: "secret" }],
    });
  });

  it("drops an unusable stored header list and an unusable parameter object to the safe defaults", () => {
    const broken = { ...p("a"), headers: [{ name: "Host", value: "evil" }], modelParameters: { temperature: "hot" } };
    const [provider] = visibleProviders([broken as unknown as Provider]);
    expect(provider.headers).toEqual([]);
    expect(provider.modelParameters).toEqual({ temperature: 0.2, top_p: null, max_tokens: null });
  });

  it("writes the full shape back when patching a service that lacked headers", async () => {
    const legacy = { id: "legacy", name: "Legacy", model: "m", endpoint: "", credential: "k" };
    const data = install({ providers: [legacy] });
    const next = await commitProviders(patchProvider("legacy", { name: "Renamed" }));
    expect(next[0]).toMatchObject({
      name: "Renamed", headers: [], modelParameters: { temperature: 0.2, top_p: null, max_tokens: null },
    });
    expect(data.providers).toEqual(next);
  });

  it("selects the current service through the same boundary so cost reads parsed fields only", () => {
    const legacy = { id: "legacy", name: "Legacy", model: "m", endpoint: "", credential: "k" };
    expect(selectedProvider([legacy as unknown as Provider], "legacy")?.headers).toEqual([]);
    expect(selectedProvider([legacy as unknown as Provider], "missing")).toBeNull();
    expect(selectedProvider([], "openai")).toBeNull();
  });
});

describe("endpoint handling", () => {
  it("normalizes a base URL to the full Chat Completions address", () => {
    expect(normalizeProviderEndpoint("https://example.com")).toBe("https://example.com/v1/chat/completions");
    expect(normalizeProviderEndpoint("https://example.com/v1/")).toBe("https://example.com/v1/chat/completions");
    expect(normalizeProviderEndpoint("https://example.com/api/chat/completions")).toBe("https://example.com/api/chat/completions");
  });

  it("normalizes to the selected API type and leaves a conflicting protocol path for the form hint", () => {
    expect(normalizeProviderEndpoint("https://example.com", "responses")).toBe("https://example.com/v1/responses");
    expect(normalizeProviderEndpoint("https://example.com/v1/", "responses")).toBe("https://example.com/v1/responses");
    expect(normalizeProviderEndpoint("https://example.com/v1/responses", "responses")).toBe("https://example.com/v1/responses");
    expect(parseEndpointInput("https://example.com/v1/responses", "responses")).toBe("https://example.com/v1/responses");
    // 另一种协议后缀保持原样：由表单提示不匹配，不静默改写用户写下的路径
    expect(normalizeProviderEndpoint("https://example.com/v1/chat/completions", "responses")).toBe("https://example.com/v1/chat/completions");
    expect(parseEndpointInput("https://example.com/v1/chat/completions", "responses")).toBe("https://example.com/v1/chat/completions");
    expect(parseEndpointInput("https://example.com/v1", "responses")).toBe("https://example.com/v1/responses");
  });

  it("empty input means the official default; unsafe or non-https remote input is rejected", () => {
    expect(parseEndpointInput("  ")).toBe("");
    expect(parseEndpointInput("https://user:pw@example.com")).toBeNull();
    expect(parseEndpointInput("https://example.com/v1?x=1")).toBeNull();
    expect(parseEndpointInput("http://example.com")).toBeNull();
    expect(parseEndpointInput("not a url")).toBeNull();
    expect(parseEndpointInput("http://localhost:11434/v1/chat/completions")).toBe("http://localhost:11434/v1/chat/completions");
  });

  it("builds the permission origin pattern without the port", () => {
    expect(originPattern("https://api.example.com:8443/v1/chat/completions")).toBe("https://api.example.com/*");
    expect(originPattern("nope")).toBeNull();
  });
});

describe("diagnostics copy", () => {
  it("maps every known errorCode to a distinct natural-language key and unknown to the generic one", () => {
    const codes = ["auth", "rate_limit", "quota", "permission_denied", "configuration", "unavailable", "invalid_response"];
    const keys = codes.map(describeProviderError);
    expect(new Set(keys).size).toBe(codes.length);
    expect(describeProviderError("???")).toBe("providerFailGeneric");
    expect(describeProviderError(undefined)).toBe("providerFailGeneric");
  });

  it("connection test: failure carries a reason and no latency", () => {
    expect(describeConnectionTest({ ok: false, errorCode: "auth" })).toEqual({
      state: "error", key: "providerFailPrefix", reasonKey: "providerErrorAuth", passed: false,
    });
    expect(describeConnectionTest(null)).toMatchObject({ state: "error", reasonKey: "providerFailGeneric", passed: false });
  });

  it("connection test grades the measured latency against the first-cue wait", () => {
    for (const [latencyMs, state, key, seconds, passed] of [
      [0, "success", "providerLatencySuitable", "< 0.1", true],
      [42, "success", "providerLatencySuitable", "< 0.1", true],
      [99, "success", "providerLatencySuitable", "< 0.1", true],
      [100, "success", "providerLatencySuitable", "0.1", true],
      [1200, "success", "providerLatencySuitable", "1.2", true],
      [4100, "success", "providerLatencySuitable", "4.1", true],
      [7800, "success", "providerLatencySuitable", "7.8", true],
      [12000, "warning", "providerLatencySlow", "12.0", true],
      [25000, "error", "providerLatencyTooSlow", "25.0", false],
    ] as const) {
      expect(describeConnectionTest({ ok: true, latencyMs }), `${latencyMs}ms`).toEqual({
        state, key, args: [seconds], passed,
      });
    }
  });

  it("latency thresholds sit on the 10s and 20s first-line window, both inclusive", () => {
    const tier = (latencyMs: number) => describeConnectionTest({ ok: true, latencyMs }).key;
    expect(tier(9999)).toBe("providerLatencySuitable");
    expect(tier(10000)).toBe("providerLatencySuitable");
    expect(tier(10001)).toBe("providerLatencySlow");
    expect(tier(20000)).toBe("providerLatencySlow");
    expect(tier(20001)).toBe("providerLatencyTooSlow");
  });
  it("latency copy keys exist in locales and provide readable descriptions in Chinese and English", () => {
    const zh = JSON.parse(readFileSync(new URL("../../../../extension/locales/zh_CN.json", import.meta.url), "utf8"));
    const en = JSON.parse(readFileSync(new URL("../../../../extension/locales/en.json", import.meta.url), "utf8"));
    for (const key of ["providerLatencySuitable", "providerLatencySlow", "providerLatencyTooSlow"]) {
      expect(typeof zh[key]).toBe("string");
      expect(typeof en[key]).toBe("string");
      expect(zh[key]).toContain("{{p1}}");
      expect(en[key]).toContain("{{p1}}");
    }
  });

  it("a successful reply without a usable latency is an invalid response, not a finished test", () => {
    for (const reply of [
      { ok: true },
      { ok: true, latencyMs: -1 },
      { ok: true, latencyMs: Number.NaN },
      { ok: true, latencyMs: "1200" },
    ]) {
      expect(describeConnectionTest(reply)).toEqual({
        state: "error", key: "providerFailPrefix", reasonKey: "providerErrorInvalidResponse", passed: false,
      });
    }
  });

  it("connection test keeps a bounded server trace only when the provider answered", () => {
    expect(describeConnectionTest({
      ok: false, errorCode: "invalid_response", requestCount: 1, status: 200, detail: "not a translation", detailTotal: 9000,
      contentType: "text/event-stream", stream: true, fallback: false,
      events: ["response.created", "response.in_progress"], message: "no output", jsonKeys: ["id"],
      text: "connection 你好。", textLength: 14,
    })).toMatchObject({
      state: "error", passed: false,
      trace: {
        errorCode: "invalid_response", status: 200, detail: "not a translation", detailTotal: 9000, requestCount: 1,
        contentType: "text/event-stream", stream: true, fallback: false,
        events: ["response.created", "response.in_progress"], message: "no output", jsonKeys: ["id"],
        text: "connection 你好。", textLength: 14,
      },
    });
    expect(describeConnectionTest({ ok: false, errorCode: "auth" }).trace).toBeUndefined();
    expect(describeConnectionTest({ ok: true, latencyMs: 1200 }).trace).toBeUndefined();
  });

  it("model discovery: failure reasons and result cleanup", () => {
    expect(describeModelsFailure("auth")).toBe("providerErrorAuth");
    expect(describeModelsFailure("permission_denied")).toBe("providerErrorPermissionDenied");
    expect(describeModelsFailure("unavailable")).toBe("providerModelsFailedShort");
    expect(modelsFromResult({ ok: true, models: ["a", "a", 3, "", "b"] })).toEqual(["a", "b"]);
    expect(modelsFromResult(null)).toEqual([]);
  });

  it("model search is case-insensitive, caps the shown rows and reports the total", () => {
    const models = ["GPT-4o", "gpt-4.1", "deepseek-chat", "o3"];
    expect(filterModels(models, "gpt", 1)).toEqual({ shown: ["GPT-4o"], total: 2 });
    expect(filterModels(models, "", 10).total).toBe(4);
    expect(filterModels(models, "zzz", 10)).toEqual({ shown: [], total: 0 });
  });
});
