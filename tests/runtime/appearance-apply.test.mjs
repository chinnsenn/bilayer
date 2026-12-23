import { test } from "vitest";
import assert from "node:assert/strict";
import { createWorker, sender, settingsSender } from "./helpers/translationWorkerHarness.mjs";

const noNetwork = async () => {
  throw new Error("appearance writes must not use the network");
};

const message = (edit) => ({ type: "BILAYER_APPLY_APPEARANCE", edit });

test("播放页 content 可写单个白名单键，成功只写一次", async () => {
  const store = {};
  const worker = createWorker(noNetwork, store, true, store);
  const result = await worker(message({ role: "primary", field: "FontSize", value: 40 }), sender);
  assert.equal(result.ok, true);
  assert.deepEqual({ ...store }, { primaryFontSize: 40 });
  assert.equal(store.primaryCenterY, undefined, "一次拖动只落一个键");
});

test("设置页与 popup 不能使用外观写入面", async () => {
  const store = {};
  const worker = createWorker(noNetwork, store, true, store);
  for (const from of [
    settingsSender,
    { id: "extension-id", url: "extension://popup.html", tab: { id: 9, url: "extension://popup.html" } },
    { id: "other-extension", tab: sender.tab },
    { id: "extension-id", tab: { id: 1, url: "https://example.com/watch/42" } },
  ]) {
    const result = await worker(message({ role: "primary", field: "CenterY", value: 30 }), from);
    assert.equal(result.ok, false);
    assert.equal(result.errorCode, "configuration");
  }
  assert.deepEqual({ ...store }, {});
});

test("角色、字段与范围白名单拒绝非法请求且不写存储", async () => {
  const store = {};
  const worker = createWorker(noNetwork, store, true, store);
  for (const edit of [
    undefined,
    {},
    { role: "tertiary", field: "CenterY", value: 30 },
    { role: "primary", field: "LineHeight", value: 1.2 },
    { role: "primary", field: "CenterY", value: 4 },
    { role: "secondary", field: "CenterY", value: 96 },
    { role: "primary", field: "FontSize", value: 17 },
    { role: "secondary", field: "FontSize", value: 30.5 },
    { role: "primary", field: "MaxWidth", value: 97 },
    { role: "primary", field: "MaxWidth", value: "92" },
  ]) {
    const result = await worker(message(edit), sender);
    assert.equal(result.ok, false);
    assert.equal(result.errorCode, "invalid_edit");
  }
  assert.deepEqual({ ...store }, {});
});

test("存储失败回 storage_unavailable，不伪造成功", async () => {
  const store = {};
  const worker = createWorker(noNetwork, store, true, store, {
    set() {
      throw new Error("quota exceeded");
    },
  });
  const result = await worker(message({ role: "secondary", field: "MaxWidth", value: 92 }), sender);
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "storage_unavailable");
  assert.deepEqual({ ...store }, {});
});
