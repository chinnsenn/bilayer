import assert from "node:assert/strict";
import { test } from "vitest";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const { headers: api } = (await loadModuleGraph({
  modules: { headers: new URL("../../extension/src/providerHeaders.ts", import.meta.url) },
})).modules;
const plain = (value) => JSON.parse(JSON.stringify(value));

test("有效名称按小写规范化，密钥及合法空值保持原样，空草稿行剔除", () => {
  assert.deepEqual(plain(api.normalizeProviderHeaders([
    { name: "X-API-Key", value: " keep space " }, { name: "", value: "" }, { name: "HTTP-Referer", value: "" },
  ])), { ok: true, headers: [{ name: "x-api-key", value: " keep space " }, { name: "http-referer", value: "" }] });
});

function rejected(input, reason, row) {
  const result = plain(api.normalizeProviderHeaders(input));
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.reason === reason && (row === undefined || error.row === row)), JSON.stringify(result));
  assert.ok(result.errors.every((error) => Object.keys(error).sort().join(",") === "reason,row"));
}

test("缺省头为空，存在但格式非法不能回退为空头", () => {
  assert.deepEqual(plain(api.normalizeProviderHeaders(undefined)), { ok: true, headers: [] });
  assert.deepEqual(plain(api.normalizeProviderHeaders([])), { ok: true, headers: [] });
  for (const input of [null, {}, "x", 1, true]) rejected(input, "invalid_list", null);
  for (const input of [null, {}, "x", { name: "x" }, { value: "secret" }]) rejected([input], "invalid_row", 0);
  rejected([{ name: "", value: "secret" }], "invalid_name", 0);
  rejected([{ name: "x", value: null }], "invalid_value", 0);
  rejected([{ name: 1, value: "secret" }], "invalid_name", 0);
});

test("名称接受全部 RFC token 标点，不 trim 非法名称，大小写重复拒绝整份配置", () => {
  assert.equal(api.normalizeProviderHeaders([{ name: "!#$%&'*+-.^_`|~012Az", value: "" }]).ok, true);
  for (const name of [" x", "x ", "x y", "x:y", "中", "é", "x\t", "x\n", "x\0", "x\x7f", "(x)", "x/y", "x@y"]) rejected([{ name, value: "secret" }], "invalid_name", 0);
  rejected([{ name: "X-Key", value: "first" }, { name: "x-kEY", value: "second" }], "duplicate_name", 1);
});

test("值只接受可见 ASCII 与空格，拒绝全部控制字符及非 ASCII", () => {
  assert.equal(api.normalizeProviderHeaders([{ name: "api-key", value: " !~\"\\" }]).ok, true);
  for (let code = 0; code < 32; code++) rejected([{ name: "api-key", value: `a${String.fromCharCode(code)}z` }], "invalid_value", 0);
  for (const value of ["\x7f", "é", "中文", "\u00a0"]) rejected([{ name: "api-key", value }], "invalid_value", 0);
});

test("每个禁止头及受管头不分大小写拒绝，普通非 X 前缀头不受限制", () => {
  const names = ["Host", "Cookie", "Cookie2", "Origin", "Content-Length", "Connection", "Keep-Alive", "Transfer-Encoding", "TE", "Trailer", "Upgrade", "Via", "Expect", "Date", "DNT", "Accept-Charset", "Accept-Encoding", "Referer", "Set-Cookie", "Access-Control-Request-Method", "Access-Control-Request-Headers", "Access-Control-Request-Anything", "Proxy-Authorization", "Proxy-Anything", "Sec-Fetch-Site", "Sec-Anything", "X-HTTP-Method", "X-HTTP-Method-Override", "X-Method-Override", "Authorization", "Content-Type"];
  for (const name of names) rejected([{ name, value: "secret" }], "forbidden_header", 0);
  for (const name of ["X-API-Key", "api-key", "HTTP-Referer", "Accept", "User-Agent", "__proto__", "constructor"]) assert.equal(api.normalizeProviderHeaders([{ name, value: "" }]).ok, true, name);
});

test("名称、值、行数及总字节上限均含端点，空草稿行不占名额", () => {
  assert.equal(api.normalizeProviderHeaders([{ name: "x".repeat(128), value: "v".repeat(4096) }]).ok, true);
  rejected([{ name: "x".repeat(129), value: "" }], "name_too_long", 0);
  rejected([{ name: "x", value: "v".repeat(4097) }], "value_too_long", 0);
  const rows = Array.from({ length: 16 }, (_, i) => ({ name: `x-${i}`, value: "" }));
  assert.equal(api.normalizeProviderHeaders([...rows, { name: "", value: "" }]).ok, true);
  rejected([...rows, { name: "x-extra", value: "" }], "too_many_rows", null);
  const total = Array.from({ length: 4 }, (_, i) => ({ name: `x-${i}`, value: "v".repeat(4093) }));
  assert.equal(api.normalizeProviderHeaders(total).ok, true);
  rejected([{ ...total[0], value: "v".repeat(4094) }, ...total.slice(1)], "total_too_large", null);
});

test("GET / POST 共用头快照，Bearer / JSON 由 Bilayer 管理，合法原型名不会丢失", () => {
  const custom = api.normalizeProviderHeaders([{ name: "api-key", value: "secret" }, { name: "__proto__", value: "token" }]).headers;
  const get = api.buildProviderHeaders(custom, { method: "GET", credential: "key", userAgentTransport: "fetch" });
  const post = api.buildProviderHeaders(custom, { method: "POST", credential: "key", userAgentTransport: "fetch" });
  assert.equal(get.headers.authorization, "Bearer key");
  assert.equal(Object.hasOwn(get.headers, "content-type"), false);
  assert.equal(post.headers["content-type"], "application/json");
  assert.equal(get.headers["api-key"], "secret");
  assert.equal(get.headers.__proto__, "token");
  assert.equal(Object.hasOwn(api.buildProviderHeaders([], { method: "GET", credential: "", userAgentTransport: "unknown" }).headers, "authorization"), false);
  assert.equal(Object.hasOwn(api.buildProviderHeaders([], { method: "POST", credential: "   ", userAgentTransport: "fetch" }).headers, "authorization"), false);
  assert.equal(api.buildProviderHeaders([], { method: "GET", credential: " key ", userAgentTransport: "fetch" }).headers.authorization, "Bearer key");
  assert.deepEqual(plain(custom), [{ name: "api-key", value: "secret" }, { name: "__proto__", value: "token" }]);
});

test("UA 按明确能力发送，unsupported / unknown 整次拒绝，空 UA 也不能静默丢弃", () => {
  for (const value of ["Bilayer-Test", ""]) {
    const custom = [{ name: "user-agent", value }];
    for (const mode of ["unsupported", "unknown"]) assert.deepEqual(plain(api.buildProviderHeaders(custom, { method: "GET", credential: "", userAgentTransport: mode })), { ok: false, reason: "headers_unsupported" });
    const direct = api.buildProviderHeaders(custom, { method: "GET", credential: "", userAgentTransport: "fetch" });
    assert.equal(direct.headers["user-agent"], value);
    const dnr = api.buildProviderHeaders(custom, { method: "POST", credential: "", userAgentTransport: "dnr" });
    assert.equal(dnr.userAgent, value);
    assert.equal(Object.hasOwn(dnr.headers, "user-agent"), false);
  }
});

function parameters(input) {
  const result = plain(api.normalizeModelParameters(input));
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

test("模型参数缺省 temperature=0.2，显式清空不发送，其余默认不发送", () => {
  for (const input of [undefined, {}]) assert.deepEqual(parameters(input), { ok: true, parameters: { temperature: 0.2, top_p: null, max_tokens: null }, requestParameters: { temperature: 0.2 } });
  for (const value of [null, "", "  "]) assert.deepEqual(parameters({ temperature: value, top_p: value, max_tokens: value }).requestParameters, {});
});

test("参数支持合法十进制输入与各范围端点，max_tokens 不设置人为上限", () => {
  assert.deepEqual(parameters({ temperature: " 0 ", top_p: "1e-3", max_tokens: "123456789" }).requestParameters, { temperature: 0, top_p: 0.001, max_tokens: 123456789 });
  assert.deepEqual(parameters({ temperature: 2, top_p: 1, max_tokens: 1 }).requestParameters, { temperature: 2, top_p: 1, max_tokens: 1 });
  assert.equal(parameters({ max_tokens: 1e30 }).requestParameters.max_tokens, 1e30);
  assert.equal(parameters({ top_p: Number.MIN_VALUE }).requestParameters.top_p, Number.MIN_VALUE);
});

test("非法数值、越界和不可覆盖参数必须报有限错误而不截断", () => {
  for (const input of [null, [], "", true]) assert.equal(api.normalizeModelParameters(input).ok, false);
  for (const field of ["temperature", "top_p", "max_tokens"]) {
    for (const value of [true, {}, [], NaN, Infinity, -Infinity, "NaN", "Infinity", "0x10", "1px"]) {
      const result = plain(api.normalizeModelParameters({ [field]: value }));
      assert.deepEqual(result, { ok: false, errors: [{ field, reason: "invalid_number" }] });
    }
  }
  for (const input of [{ temperature: -0.01 }, { temperature: 2.01 }, { top_p: 0 }, { top_p: -1 }, { top_p: 1.01 }, { max_tokens: 0 }, { max_tokens: -1 }, { max_tokens: 1.5 }]) {
    assert.deepEqual(plain(api.normalizeModelParameters(input)), { ok: false, errors: [{ field: Object.keys(input)[0], reason: "out_of_range" }] });
  }
  for (const field of ["model", "messages", "response_format", "stream", "n", "seed", "presence_penalty", "reasoning_effort", "timeout", "max_completion_tokens", "unknown-secret-name"]) {
    assert.deepEqual(plain(api.normalizeModelParameters({ [field]: "secret" })), { ok: false, errors: [{ field: null, reason: "unsupported_parameter" }] });
  }
});

test("缓存摘要与输入顺序和空值表示无关，参数变更隔离，改回命中原身份", () => {
  const key = (input) => api.modelParametersKey(parameters(input).requestParameters);
  const original = key({ temperature: "0.2", top_p: "", max_tokens: null });
  assert.equal(original, key(undefined));
  assert.notEqual(original, key({ temperature: 0.3 }));
  assert.notEqual(original, key({ temperature: null }));
  assert.equal(key({ top_p: 0.9, temperature: 0.2, max_tokens: 100 }), key({ max_tokens: "1e2", temperature: ".2", top_p: ".9" }));
  assert.equal(original, key({ temperature: 0.2 }));
});
