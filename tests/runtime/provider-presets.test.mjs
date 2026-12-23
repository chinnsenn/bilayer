
import assert from "node:assert/strict";
import { test } from "vitest";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const plain = (value) => JSON.parse(JSON.stringify(value));
const presets = (await loadModuleGraph({
  modules: { presets: new URL("../../extension/src/providerPresets.ts", import.meta.url) }
})).modules.presets;

// 固定期望：抄自已退役的 settings.js LLM_PRESETS。nameKey 非空表示名称走 i18n，否则 name 为字面名称；
// 服务品牌名不翻译（原型格子同样显示品牌），只有产品词“自定义”走 i18n
const EXPECTED = {
  openai: { name: "OpenAI", nameKey: null, endpoint: "", model: "gpt-4o-mini",
    models: ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini", "gpt-4.1", "chatgpt-4o-latest"] },
  deepseek: { name: "DeepSeek", nameKey: null, endpoint: "https://api.deepseek.com/v1/chat/completions", model: "deepseek-chat",
    models: ["deepseek-chat", "deepseek-reasoner"] },
  openrouter: { name: "OpenRouter", nameKey: null, endpoint: "https://openrouter.ai/api/v1/chat/completions", model: "google/gemini-2.5-flash",
    models: ["google/gemini-2.5-flash", "anthropic/claude-3.5-haiku", "openai/gpt-4o-mini", "deepseek/deepseek-chat"] },
  groq: { name: "Groq", nameKey: null, endpoint: "https://api.groq.com/openai/v1/chat/completions", model: "llama-3.3-70b-versatile",
    models: ["llama-3.3-70b-versatile", "llama-3.1-8b-instant"] },
  siliconflow: { name: "SiliconFlow", nameKey: null, endpoint: "https://api.siliconflow.cn/v1/chat/completions", model: "deepseek-ai/DeepSeek-V3",
    models: ["deepseek-ai/DeepSeek-V3", "deepseek-ai/DeepSeek-R1", "Qwen/Qwen2.5-7B-Instruct"] },
  ollama: { name: "Ollama", nameKey: null, endpoint: "http://localhost:11434/v1/chat/completions", model: "qwen2.5:7b",
    models: ["qwen2.5:7b", "llama3.2", "deepseek-r1:8b"] }
};

test("module and every preset are frozen", () => {
  assert.ok(Object.isFrozen(presets));
  assert.ok(Object.isFrozen(presets.PRESETS));
  assert.ok(Object.isFrozen(presets.PRESET_ORDER));
  assert.ok(Object.isFrozen(presets.CUSTOM_PRESET));
  for (const preset of Object.values(presets.PRESETS)) {
    assert.ok(Object.isFrozen(preset));
    assert.ok(Object.isFrozen(preset.models));
  }
  assert.equal(Object.hasOwn(presets.CUSTOM_PRESET, "pricingUrl"), false);
});

test("six presets keep their fixed field values", () => {
  assert.deepEqual(Object.keys(presets.PRESETS), Object.keys(EXPECTED));
  assert.deepEqual([...presets.PRESET_ORDER], Object.keys(EXPECTED));
  for (const [key, expected] of Object.entries(EXPECTED)) {
    const next = presets.PRESETS[key];
    assert.equal(next.id, key);
    assert.equal(next.endpoint, expected.endpoint, `${key}.endpoint`);
    assert.equal(next.model, expected.model, `${key}.model`);
    assert.deepEqual(plain(next.models), expected.models, `${key}.models`);
    assert.equal(next.nameKey, expected.nameKey, `${key}.nameKey`);
    assert.equal(Object.hasOwn(next, "pricingUrl"), false);
    if (expected.name) assert.equal(next.name, expected.name, `${key}.name`);
  }
});

test("choosing a template creates independent drafts without a stored provider identity", () => {
  const a = presets.createProviderFromPreset(presets.PRESETS.openai, (key) => `$${key}`);
  const b = presets.createProviderFromPreset(presets.PRESETS.openai);
  assert.equal(a.name, "OpenAI");
  assert.equal(b.name, "OpenAI");
  assert.equal(a.templateId, "openai");
  assert.equal(Object.hasOwn(a, "id"), false);
  a.credential = "private";
  assert.equal(b.credential, "");
});

test("presetName translates only the presets that carry a name key", () => {
  const { openai, deepseek } = presets.PRESETS;
  assert.equal(presets.presetName(openai, () => "ignored"), "OpenAI");
  assert.equal(presets.presetName(deepseek, () => "ignored"), "DeepSeek");
  assert.equal(presets.presetName(presets.CUSTOM_PRESET, () => "自定义"), "自定义");
});

test("custom template is blank and local host recognition covers loopback", () => {
  const custom = presets.createProviderFromPreset(presets.CUSTOM_PRESET, (key) => key);
  assert.equal(custom.endpoint, "");
  assert.equal(custom.model, "");
  assert.equal(custom.templateId, "custom");
  assert.equal(presets.LOCAL_ENDPOINT, "http://localhost:11434/v1/chat/completions");
  for (const url of ["http://localhost:1/a", "https://LOCALHOST/", "http://127.0.0.1:9000/x", "http://127.200.30.40/x", "http://[::1]:9999/path"]) {
    assert.equal(presets.isLocalCostEndpoint(url), true, url);
  }
  for (const url of ["http://localhost.example/a", "http://127.0.0.1.example/a", "http://128.0.0.2/a", "file://localhost/a", "ftp://localhost/a", "not a url"]) {
    assert.equal(presets.isLocalCostEndpoint(url), false, url);
  }
});

test("all cost states offer the same static model price reference", () => {
  const pricingUrl = "https://modelpricing.ai/compare";
  const deepseek = { templateId: "deepseek", endpoint: presets.PRESETS.deepseek.endpoint };
  const proxy = { ...deepseek, endpoint: "https://proxy.example/v1?key=secret", model: "private-model", pricingUrl: "https://attacker.example" };
  assert.equal(presets.MODEL_PRICING_COMPARE_URL, pricingUrl);
  assert.deepEqual(plain(presets.providerCostInfo(null)), { kind: "none", pricingUrl });
  assert.deepEqual(plain(presets.providerCostInfo({ ...deepseek, endpoint: "http://127.2.3.4:11434/custom" })), { kind: "local", pricingUrl });
  for (const provider of [deepseek, proxy, { endpoint: "" }]) {
    assert.deepEqual(plain(presets.providerCostInfo(provider)), { kind: "provider", pricingUrl });
  }
});
