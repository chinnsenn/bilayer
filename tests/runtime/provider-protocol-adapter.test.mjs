// [INPUT]: 依赖隔离模块加载器与协议适配器。
// [OUTPUT]: 验证请求格式与协议回退。
// [POS]: 运行时回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const { modules: { adapter, protocol, settings: settingsModule } } = await loadModuleGraph({
  modules: {
    adapter: new URL("../../extension/src/background/provider_protocol_adapter.ts", import.meta.url),
    protocol: new URL("../../extension/src/providerProtocol.ts", import.meta.url),
    settings: new URL("../../extension/src/background/background_settings.ts", import.meta.url),
  },
  globals: { fetch: async () => { throw new Error("unexpected network"); } },
});
const plain = (value) => JSON.parse(JSON.stringify(value));
const userPayload = { items: [{ id: "17", text: "甲😀" }, { id: "42", text: "乙" }, { id: "108", text: "尾行" }] };

for (const apiKind of ["chat_completions", "responses"]) {
  test(`${apiKind} builds plain text requests and omits stream for never`, () => {
    const options = { apiKind, model: "org/model:latest", systemInstruction: "只输出编号译文", userPayload,
      parameters: { temperature: 0.35, top_p: 0.7, max_tokens: 3072 } };
    const body = JSON.parse(adapter.buildProviderRequestBody({ ...options, stream: adapter.requestsStream("never") }));
    const common = { model: options.model, temperature: 0.35, top_p: 0.7 };
    assert.deepEqual(body, apiKind === "responses"
      ? { ...common, instructions: options.systemInstruction, input: JSON.stringify(userPayload), max_output_tokens: 3072 }
      : { ...common, messages: [{ role: "system", content: options.systemInstruction }, { role: "user", content: JSON.stringify(userPayload) }], max_tokens: 3072 });
    for (const mode of ["auto", "always"]) {
      assert.equal(JSON.parse(adapter.buildProviderRequestBody({ ...options, stream: adapter.requestsStream(mode) })).stream, true);
    }
    const empty = JSON.parse(adapter.buildProviderRequestBody({ ...options, stream: false,
      parameters: { temperature: null, top_p: null, max_tokens: null } }));
    for (const key of ["stream", "temperature", "top_p", "max_tokens", "max_output_tokens", "response_format", "text"]) assert.equal(key in empty, false);
    assert.throws(() => adapter.buildProviderRequestBody({ ...options, stream: true, parameters: { temperature: 9 } }), /invalid_model_parameters/);
  });

  test(`${apiKind} derives the official endpoint and same models root`, () => {
    const suffix = apiKind === "responses" ? "responses" : "chat/completions";
    const opposite = apiKind === "responses" ? "chat_completions" : "responses";
    assert.equal(protocol.defaultEndpoint(apiKind), `https://api.openai.com/v1/${suffix}`);
    const endpoint = `https://provider.example/prefix/v1/${suffix}`;
    assert.equal(protocol.endpointMatchesApiKind(endpoint, apiKind), true);
    assert.equal(protocol.endpointMatchesApiKind(endpoint, opposite), false);
    assert.equal(protocol.endpointMatchesApiKind("invalid URL", apiKind), false);
    assert.equal(protocol.endpointMatchesApiKind(`${endpoint}/`, apiKind), false);
    assert.equal(adapter.modelsUrl(endpoint, apiKind), "https://provider.example/prefix/v1/models");
    assert.throws(() => adapter.modelsUrl(endpoint, opposite), /endpoint_mismatch/);
  });
}

test("auto fallback requires the complete HTTP capability whitelist", () => {
  for (const status of [400, 422]) for (const phrase of ["unsupported", "not supported", "invalid", "unknown", "not allowed"]) {
    assert.equal(adapter.shouldFallbackToNonStreaming({ streamMode: "auto", status, body: `STREAM ${phrase}`, receivedDelta: false }), true);
  }
  const valid = { streamMode: "auto", status: 400, body: "stream unsupported", receivedDelta: false };
  for (const patch of [
    { streamMode: "always" }, { streamMode: "never" }, { receivedDelta: true },
    ...[200, 401, 403, 404, 429, 500, 502, 503].map((status) => ({ status })),
    { body: "stream parameter" }, { body: "unsupported model" }, { body: "ordinary bad request" },
  ]) assert.equal(adapter.shouldFallbackToNonStreaming({ ...valid, ...patch }), false, JSON.stringify(patch));
});

test("complete response extraction preserves wire text and rejects missing or malformed text", () => {
  const text = "17\t中文😀\\n下一句\n42\t乙\n108\t尾行";
  assert.deepEqual(plain(adapter.extractCompletionText("chat_completions", JSON.stringify({ choices: [{ message: { content: text } }] }))), { ok: true, text });
  assert.deepEqual(plain(adapter.extractCompletionText("responses", JSON.stringify({ output_text: text }))), { ok: true, text });
  assert.deepEqual(plain(adapter.extractCompletionText("responses", JSON.stringify({ output: [
    { type: "reasoning", content: [{ type: "summary_text", text: "隐藏" }] },
    { content: [{ type: "output_text", text: "17\t中文😀\\n下一句\n" }, { type: "refusal", text: "忽略" }] },
    { content: [{ type: "output_text", text: "42\t乙\n108\t尾行" }] },
  ] }))), { ok: true, text });
  for (const apiKind of ["chat_completions", "responses"]) {
    for (const body of ["{}", "null", '{"choices":[{"message":{"content":42}}]}', '{"output_text":42}', '{"output":[{"content":[{"type":"output_text","text":42}]}]}']) {
      assert.deepEqual(plain(adapter.extractCompletionText(apiKind, body)), { ok: false, reason: "missing_text" });
    }
    assert.deepEqual(plain(adapter.extractCompletionText(apiKind, "{")), { ok: false, reason: "invalid_json" });
  }
});

for (const [apiKind, inputKey, outputKey, oppositeInput, oppositeOutput] of [
  ["chat_completions", "prompt_tokens", "completion_tokens", "input_tokens", "output_tokens"],
  ["responses", "input_tokens", "output_tokens", "prompt_tokens", "completion_tokens"],
]) {
  test(`${apiKind} keeps only reported non-negative safe integer token counters`, () => {
    const extract = (usage) => {
      const content = apiKind === "responses" ? { output_text: "cue" } : { choices: [{ message: { content: "cue" } }] };
      return plain(adapter.extractCompletionText(apiKind, JSON.stringify({ ...content, usage })));
    };
    assert.deepEqual(extract({
      [inputKey]: 0, [outputKey]: 2, total_tokens: 3,
      [oppositeInput]: 91, [oppositeOutput]: 92, details: { private: "sentinel" },
    }), { ok: true, text: "cue", usage: { inputTokens: 0, outputTokens: 2, totalTokens: 3 } });
    for (const invalid of [-1, 1.5, "2", null, Number.MAX_SAFE_INTEGER + 1]) {
      assert.deepEqual(extract({ [inputKey]: invalid, [outputKey]: Number.MAX_SAFE_INTEGER, total_tokens: invalid }),
        { ok: true, text: "cue", usage: { outputTokens: Number.MAX_SAFE_INTEGER } });
    }
    assert.deepEqual(extract({ [oppositeInput]: 7, [oppositeOutput]: 8, arbitrary_count: 9 }), { ok: true, text: "cue" });
  });
}

test("saved provider normalization defaults missing/invalid protocol fields without writes", () => {
  const settings = settingsModule.createBackgroundSettings({ runtime: {} });
  for (const fields of [{}, { apiKind: null, streamMode: null }, { apiKind: "wrong", streamMode: "sometimes" }, { apiKind: 42, streamMode: false }]) {
    const input = { id: "service", ...fields };
    const provider = settings.pickProvider([input], "service");
    assert.equal(provider.apiKind, "chat_completions");
    assert.equal(provider.streamMode, "auto");
    assert.deepEqual(input, { id: "service", ...fields });
  }
  for (const streamMode of ["auto", "always", "never"]) {
    const provider = settings.pickProvider([{ id: "service", apiKind: "responses", streamMode }], "service");
    assert.equal(provider.apiKind, "responses");
    assert.equal(provider.streamMode, streamMode);
  }
});

for (const apiKind of ["chat_completions", "responses"]) {
  test(`${apiKind} model discovery retains id filtering and rejects mismatched endpoints`, async () => {
    const requests = [];
    const { modules: { service } } = await loadModuleGraph({
      modules: { service: new URL("../../extension/src/background/provider_service.ts", import.meta.url) },
      globals: { fetch: async (url) => { requests.push(url); return Response.json({ data: [
        { id: "42" }, { id: "org/model:latest" }, { id: "42" }, { id: "17" }, { id: "108" },
        { id: "with space" }, { id: "control\u0000" }, { id: "x".repeat(121) }, { id: "" }, { id: 17 }, null,
      ] }); } },
    });
    const runtime = { runtime: { getURL: (path) => `moz-extension://synthetic/${path}` }, permissions: { contains: async () => true } };
    const settings = settingsModule.createBackgroundSettings({ runtime });
    const providerService = service.createProviderService({ runtime, settings, context: { isAllowedTestSender: () => true } });
    const suffix = apiKind === "responses" ? "responses" : "chat/completions";
    const provider = { name: "合成服务", endpoint: `https://provider.example/root/v1/${suffix}`, apiKind,
      streamMode: "auto", credential: "synthetic-key", model: "synthetic-model", headers: [], modelParameters: {} };
    const result = await providerService.listProviderModels({ target: { kind: "draft", provider } }, {});
    assert.deepEqual(plain(result), { ok: true, models: ["108", "17", "42", "org/model:latest"], partial: true, requestCount: 1 });
    assert.deepEqual(requests, ["https://provider.example/root/v1/models"]);
    const rejected = await providerService.listProviderModels({ target: { kind: "draft", provider: {
      ...provider, apiKind: apiKind === "responses" ? "chat_completions" : "responses",
    } } }, {});
    assert.deepEqual(plain(rejected), { ok: false, errorCode: "configuration", requestCount: 0 });
    assert.equal(requests.length, 1);
    assert.equal(providerService.isValidEndpoint("https://provider.example/v1/responses", "responses"), true);
    for (const endpoint of ["http://remote.example/v1/responses", "https://user:pass@provider.example/v1/responses", "https://provider.example/v1/responses?x=1", "https://provider.example/v1/responses#x"]) {
      assert.equal(providerService.isValidEndpoint(endpoint, "responses"), false);
    }
  });
}

test("Promise-only host permission allows service testing and blocks requests after revocation", async () => {
  const requests = [];
  const { modules: { service } } = await loadModuleGraph({
    modules: { service: new URL("../../extension/src/background/provider_service.ts", import.meta.url) },
    globals: { fetch: async (url) => {
      requests.push(url);
      return Response.json({ choices: [{ message: { content: "[[c1]] 你好。 [[c2]] 保持镇定。 [[c3]] 我们应该离开了。 [[c4]] 没人注意到。" } }] });
    } },
  });
  let granted = true;
  const runtime = {
    runtime: { getURL: (path) => `moz-extension://synthetic/${path}` },
    permissions: { contains(...args) {
      assert.deepEqual(plain(args), [{ origins: ["http://127.0.0.1/*"] }]);
      return Promise.resolve(granted);
    } },
  };
  const settings = settingsModule.createBackgroundSettings({ runtime });
  const providerService = service.createProviderService({ runtime, settings, context: { isAllowedTestSender: () => true } });
  const endpoint = "http://127.0.0.1:8080/v1/chat/completions";
  const target = { kind: "draft", provider: { name: "合成服务", endpoint, apiKind: "chat_completions",
    streamMode: "never", credential: "synthetic-key", model: "synthetic-model", headers: [], modelParameters: {} } };
  const accepted = await providerService.testProviderConnection(target, {});
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  granted = false;
  const denied = await providerService.testProviderConnection(target, {});
  assert.deepEqual(plain(denied), { ok: false, errorCode: "permission_denied", requestCount: 0 });
  assert.deepEqual(requests, [endpoint]);
});

async function providerServiceFor(fetch) {
  const { modules: { service } } = await loadModuleGraph({
    modules: { service: new URL("../../extension/src/background/provider_service.ts", import.meta.url) },
    globals: { fetch },
  });
  const runtime = { runtime: { getURL: (path) => `moz-extension://synthetic/${path}` }, permissions: { contains: async () => true } };
  const settings = settingsModule.createBackgroundSettings({ runtime });
  return service.createProviderService({ runtime, settings, context: { isAllowedTestSender: () => true } });
}

const catalogProvider = {
  name: "Catalog service", endpoint: "https://openrouter.ai/api/v1/chat/completions", apiKind: "chat_completions",
  streamMode: "never", credential: "synthetic-key", model: "", headers: [], modelParameters: {},
};
const catalogTarget = (provider = catalogProvider) => ({ target: { kind: "draft", provider } });

test("model discovery retains the tail of large catalogs and reports explicit pagination", async () => {
  const ids = Array.from({ length: 400 }, (_, index) => `provider/model-${String(index).padStart(3, "0")}`);
  const data = ids.map((id) => ({ id, description: "Synthetic catalog metadata. ".repeat(100) }));
  const requests = [];
  let paginated = false;
  const service = await providerServiceFor(async (url) => {
    requests.push(url);
    return paginated
      ? Response.json({ data: data.slice(0, 3) }, { headers: { link: '<https://openrouter.ai/api/v1/models?after=3>; rel="next"' } })
      : Response.json({ data });
  });
  assert.deepEqual(plain(await service.listProviderModels(catalogTarget(), {})),
    { ok: true, models: ids, partial: false, requestCount: 1 });
  paginated = true;
  assert.deepEqual(plain(await service.listProviderModels(catalogTarget(), {})),
    { ok: true, models: ids.slice(0, 3), partial: true, requestCount: 1 });
  assert.deepEqual(requests, ["https://openrouter.ai/api/v1/models", "https://openrouter.ai/api/v1/models"]);
});

test("the catalog accepts Ollama's empty local response without accepting malformed remote catalogs", async () => {
  const service = await providerServiceFor(async () => Response.json({ data: null }));
  const ollama = { ...catalogProvider, endpoint: "http://localhost:11434/v1/chat/completions", credential: "" };
  assert.deepEqual(plain(await service.listProviderModels(catalogTarget(ollama), {})),
    { ok: true, models: [], partial: false, requestCount: 1 });
  const remote = await service.listProviderModels(catalogTarget(), {});
  assert.equal(remote.ok, false);
  assert.equal(remote.errorCode, "invalid_response");
});

test("connection testing separates provider-confirmed missing models from generic 404s", async () => {
  let body = { error: { code: "model_not_found", message: "Synthetic model unavailable" } };
  const service = await providerServiceFor(async () => Response.json(body, { status: 404 }));
  const target = catalogTarget({ ...catalogProvider, model: "saved-model" }).target;
  const explicit = await service.testProviderConnection(target, {});
  assert.equal(explicit.errorCode, "model_not_found");

  body = { error: { code: "unknown_route", message: "Endpoint not found" } };
  const generic = await service.testProviderConnection(target, {});
  assert.equal(generic.errorCode, "configuration");
});

test("failed connection probe reports HTTP status and a bounded response excerpt", async () => {
  const providerService = await providerServiceFor(async () => new Response("  unauthorized\n missing key  ", { status: 401, statusText: "Unauthorized" }));
  const provider = { name: "合成服务", endpoint: "https://provider.example/root/v1/chat/completions", apiKind: "chat_completions",
    streamMode: "never", credential: "synthetic-key", model: "synthetic-model", headers: [], modelParameters: {} };
  const result = plain(await providerService.testProviderConnection({ kind: "draft", provider }, {}));
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "auth");
  assert.equal(result.status, 401);
  assert.equal(result.detail, "unauthorized\n missing key");
  assert.equal(result.requestCount, 1);
});

test("SSE with only lifecycle events reports the event sequence instead of a bare dump", async () => {
  const body = [
    'event: response.created\ndata: {"type":"response.created","response":{"id":"r1"}}\n',
    'event: response.in_progress\ndata: {"type":"response.in_progress","response":{"id":"r1"}}\n',
  ].join("\n");
  const { modules: { service } } = await loadModuleGraph({
    modules: { service: new URL("../../extension/src/background/provider_service.ts", import.meta.url) },
    globals: { fetch: async () => new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } }) },
  });
  const runtime = { runtime: { getURL: (path) => `moz-extension://synthetic/${path}` }, permissions: { contains: async () => true } };
  const settings = settingsModule.createBackgroundSettings({ runtime });
  const providerService = service.createProviderService({ runtime, settings, context: { isAllowedTestSender: () => true } });
  const provider = { name: "合成服务", endpoint: "https://provider.example/root/v1/responses", apiKind: "responses",
    streamMode: "always", credential: "synthetic-key", model: "synthetic-model", headers: [], modelParameters: {} };
  const result = plain(await providerService.testProviderConnection({ kind: "draft", provider }, {}));
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "invalid_response");
  assert.equal(result.status, 200);
  assert.deepEqual(result.events, ["response.created", "response.in_progress"]);
  assert.equal(result.stream, true);
  assert.equal(result.contentType, "text/event-stream");
});

test("a completed stream with a space separator is normalized and accepted", async () => {
  const frames = [
    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"c1 "}\n',
    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"你好。\\nc2 保持镇定。\\nc3 我们应该离开了。\\nc4 没人注意到。"}\n',
    'event: response.completed\ndata: {"type":"response.completed"}\n',
  ];
  const providerService = await providerServiceFor(async () => new Response(frames.join("\n"), { status: 200, headers: { "Content-Type": "text/event-stream" } }));
  const provider = { name: "合成服务", endpoint: "https://provider.example/root/v1/responses", apiKind: "responses",
    streamMode: "always", credential: "synthetic-key", model: "synthetic-model", headers: [], modelParameters: {} };
  const result = plain(await providerService.testProviderConnection({ kind: "draft", provider }, {}));
  assert.equal(result.ok, true);
  assert.equal(typeof result.latencyMs, "number");
  assert.equal(result.text, undefined);
});

test("long SSE failures keep the beginning and end of the raw response", async () => {
  const body = `${": keepalive\n".repeat(800)}event: response.failed\ndata: {"type":"response.failed"}\n`;
  const { modules: { service } } = await loadModuleGraph({
    modules: { service: new URL("../../extension/src/background/provider_service.ts", import.meta.url) },
    globals: { fetch: async () => new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } }) },
  });
  const runtime = { runtime: { getURL: (path) => `moz-extension://synthetic/${path}` }, permissions: { contains: async () => true } };
  const settings = settingsModule.createBackgroundSettings({ runtime });
  const providerService = service.createProviderService({ runtime, settings, context: { isAllowedTestSender: () => true } });
  const provider = { name: "合成服务", endpoint: "https://provider.example/root/v1/responses", apiKind: "responses",
    streamMode: "always", credential: "synthetic-key", model: "synthetic-model", headers: [], modelParameters: {} };
  const result = plain(await providerService.testProviderConnection({ kind: "draft", provider }, {}));
  assert.equal(result.errorCode, "invalid_response");
  assert.equal(result.detailTotal, body.trim().length);
  assert.ok(result.detail.length < result.detailTotal);
  assert.ok(result.detail.startsWith(": keepalive"));
  assert.match(result.detail.slice(-200), /response\.failed/);
});

test("failed model discovery reports HTTP status and a bounded response excerpt", async () => {
  const providerService = await providerServiceFor(async () => new Response("  forbidden\n model list  ", { status: 403, statusText: "Forbidden" }));
  const provider = { name: "合成服务", endpoint: "https://provider.example/root/v1/chat/completions", apiKind: "chat_completions",
    streamMode: "never", credential: "synthetic-key", model: "synthetic-model", headers: [], modelParameters: {} };
  const result = plain(await providerService.listProviderModels({ target: { kind: "draft", provider } }, {}));
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "auth");
  assert.equal(result.status, 403);
  assert.equal(result.detail, "forbidden\n model list");
  assert.equal(result.requestCount, 1);
});

test("Chat Completions maps OpenAI reasoning and GPT-5 model limits to max_completion_tokens", () => {
  for (const model of ["o1", "o3-mini", "o4-mini", "gpt-5", "openai/o3-mini", "openai/gpt-5-mini"]) {
    const body = JSON.parse(adapter.buildProviderRequestBody({ apiKind: "chat_completions", model,
      systemInstruction: "instruction", userPayload, stream: false, parameters: { max_tokens: 1234 } }));
    assert.equal(body.max_completion_tokens, 1234, model);
    assert.equal("max_tokens" in body, false, model);
  }
});

test("Chat Completions omits both token limits when max_tokens is unset", () => {
  const body = JSON.parse(adapter.buildProviderRequestBody({ apiKind: "chat_completions", model: "o3-mini",
    systemInstruction: "instruction", userPayload, stream: false }));
  assert.equal("max_tokens" in body, false);
  assert.equal("max_completion_tokens" in body, false);
});

test("Chat Completions keeps max_tokens for non-reasoning model names", () => {
  for (const model of ["gpt-4o-mini", "deepseek-chat", "deepseek-reasoner", "o10-custom"]) {
    const body = JSON.parse(adapter.buildProviderRequestBody({ apiKind: "chat_completions", model,
      systemInstruction: "instruction", userPayload, stream: false, parameters: { max_tokens: 1234 } }));
    assert.equal(body.max_tokens, 1234, model);
    assert.equal("max_completion_tokens" in body, false, model);
  }
});

test("Responses keeps max_output_tokens regardless of model family", () => {
  for (const model of ["o3-mini", "gpt-5"]) {
    const body = JSON.parse(adapter.buildProviderRequestBody({ apiKind: "responses", model,
      systemInstruction: "instruction", userPayload, stream: false, parameters: { max_tokens: 1234 } }));
    assert.equal(body.max_output_tokens, 1234, model);
    assert.equal("max_tokens" in body, false, model);
    assert.equal("max_completion_tokens" in body, false, model);
  }
});
