import { test } from "vitest";
import assert from "node:assert/strict";
import { createWorker, blockStream, parameterKey } from "./helpers/translationWorkerHarness.mjs";

// ===== 通过后台消息入口验证扩展页发送者，避免抽取私有函数源码 =====
test("settings messages accept own pages with query or hash and reject forged senders", async () => {
  const worker = createWorker(async () => {
    throw new Error("must not reach the network");
  });
  const request = { type: "BILAYER_AI_READINESS" };
  for (const suffix of ["", "?tab=usage", "#about", "?tab=ai#x"]) {
    const result = await worker(request, { id: "extension-id", url: `extension://settings.html${suffix}` });
    assert.equal(result.ok, true, suffix);
  }
  for (const from of [
    { id: "other-extension", url: "extension://settings.html" },
    { id: "extension-id", url: "extension://settings.html.evil" },
    { id: "extension-id", url: "extension://settings.html.evil?tab=ai" },
    { id: "extension-id", url: "extension://src/settings/settings.html" },
    { id: "extension-id" },
    null,
  ]) {
    const result = await worker(request, from);
    assert.deepEqual(JSON.parse(JSON.stringify(result)), { ok: false, errorCode: "configuration" });
  }
});

test("block port messages never carry credentials, custom headers or provider bodies", async () => {
  const store = {
    providers: [{
      id: "custom", name: "Custom", endpoint: "https://provider.example/v1/chat/completions",
      model: "m", credential: "private-key", headers: [{ name: "X-Private", value: "header-secret" }],
    }],
    aiProviderId: "custom",
  };
  let request;
  const worker = createWorker(async (url, options) => {
    request = { url, options };
    return blockStream(["0\t你好"]);
  }, store);
  const port = worker.connectBlock();
  port.open({ identity: { providerId: "custom", model: "m", modelParametersKey: parameterKey(store.providers[0]) } });
  for (let attempt = 0; attempt < 400 && !port.disconnected; attempt++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(port.messages.some((value) => value?.type === "block.completed"), true, JSON.stringify(port.messages));
  // 凭证与自定义头只出现在后台发出的请求里。
  assert.equal(request.options.headers.authorization, "Bearer private-key");
  assert.equal(request.options.headers["x-private"], "header-secret");
  const visible = JSON.stringify(port.messages);
  for (const secret of ["private-key", "header-secret", "Bearer"]) {
    assert.equal(visible.includes(secret), false, secret);
  }
  assert.equal(visible.includes("messages"), false, "content 不接收请求报文");
});

test("a block whose identity no longer matches the stored provider never reaches the network", async () => {
  let calls = 0;
  const worker = createWorker(async () => {
    calls++;
    return blockStream(["0\t你好"]);
  });
  const port = worker.connectBlock();
  port.open({ identity: { providerId: "openai", model: "other-model", modelParametersKey: '{"temperature":0.2}' } });
  for (let attempt = 0; attempt < 400 && !port.disconnected; attempt++) await new Promise((resolve) => setImmediate(resolve));
  const failure = port.messages.find((value) => value?.type === "block.failed");
  assert.equal(failure.reason, "context_changed");
  assert.equal(calls, 0);
});
