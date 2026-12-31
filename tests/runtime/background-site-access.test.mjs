// [INPUT]: 依赖后台工作线程测试宿主。
// [OUTPUT]: 验证站点授权与消息来源。
// [POS]: 运行时回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test } from "vitest";
import assert from "node:assert/strict";
import { createWorker, plain, settingsSender } from "./helpers/translationWorkerHarness.mjs";

const request = { type: "BILAYER_GET_CONTENT_SITE_ACCESS" };
const senderFor = (url, id = 51) => ({ id: "extension-id", frameId: 0, url, tab: { id, url } });
const noNetwork = async () => assert.fail("权限查询不得触发上游请求");
const flush = () => new Promise((resolve) => setImmediate(resolve));

test("content queries only its current origin, including homepages, without exposing other sites", async () => {
  const worker = createWorker(noNetwork);
  await flush();
  for (const url of [
    "https://www.netflix.com/browse",
    "https://www.youtube.com/",
    "https://www.bilibili.com/video/BV1TEST00001?p=1",
  ]) {
    const before = worker.permissionQueries.length;
    const response = await worker({ ...request, siteId: "other", origins: ["https://private.invalid/*"], tabId: 900 }, senderFor(url));
    assert.deepEqual(plain(response), { ok: true, granted: true });
    assert.deepEqual(plain(worker.permissionQueries.slice(before)), [{ origins: [`${new URL(url).origin}/*`] }]);
  }
  await worker.changePermission(false);
  assert.deepEqual(plain(await worker(request, senderFor("https://www.youtube.com/watch?v=abcdefgh"))), {
    ok: true, granted: false,
  });
});

test("content permission queries reject forged identity, frames, missing tabs and mismatched origins before contains", async () => {
  const worker = createWorker(noNetwork);
  await flush();
  const from = senderFor("https://www.youtube.com/watch?v=abcdefgh");
  const before = worker.permissionQueries.length;
  for (const sender of [
    { ...from, id: "foreign" },
    { ...from, frameId: 1 },
    { ...from, frameId: undefined },
    { ...from, tab: undefined },
    { ...from, tab: { id: -1, url: from.url } },
    { ...from, tab: { id: 1.5, url: from.url } },
    { ...from, url: "https://attacker.invalid/" },
    { ...from, tab: { id: 51, url: "https://www.netflix.com/watch/42" } },
    settingsSender,
    { id: "extension-id", url: "extension://popup.html" },
  ]) {
    assert.deepEqual(plain(await worker(request, sender)), { ok: false, errorCode: "configuration" });
  }
  assert.equal(worker.permissionQueries.length, before, "无效 sender 不得触及权限 API");
});

test("content cannot use the UI site inventory or synchronization messages", async () => {
  const worker = createWorker(noNetwork);
  const from = senderFor("https://www.netflix.com/watch/42");
  for (const type of ["BILAYER_GET_SITE_ACCESS", "BILAYER_SYNC_SITE_ACCESS"]) {
    assert.equal((await worker({ type }, from)).errorCode, "configuration");
    for (const page of ["settings", "onboarding", "popup"]) {
      const response = await worker({ type }, { id: "extension-id", url: `extension://${page}.html?tab=ai#access` });
      assert.deepEqual(Array.from(response.sites, (site) => site.siteId), ["netflix", "youtube", "bilibili"]);
    }
  }
});

test("live tab navigation and unreadable tab URLs fail closed", async () => {
  const from = senderFor("https://www.youtube.com/watch?v=abcdefgh");
  let liveUrl = from.url;
  const worker = createWorker(noNetwork, {}, true, {}, {}, {
    getTab: (id) => ({ id, url: liveUrl }),
  });
  assert.equal((await worker(request, from)).granted, true);
  for (const url of ["https://www.netflix.com/watch/42", "https://attacker.invalid/", ""]) {
    liveUrl = url;
    assert.equal((await worker(request, from)).errorCode, "configuration");
  }
});

test("a tab changing origin while contains is pending cannot receive a stale grant", async () => {
  const from = senderFor("https://www.youtube.com/watch?v=abcdefgh");
  let liveUrl = from.url;
  let pending;
  let hold = false;
  const worker = createWorker(noNetwork, {}, true, {}, {}, {
    getTab: (id) => ({ id, url: liveUrl }),
    permissionContains: ({ origins }) => new Promise((resolve) => {
      if (hold && origins.length === 1 && origins[0] === "https://www.youtube.com/*") pending = resolve;
      else resolve(true);
    }),
  });
  await flush();
  hold = true;
  const response = worker(request, from);
  await flush();
  assert.equal(typeof pending, "function");
  liveUrl = "https://www.netflix.com/watch/42";
  pending(true);
  assert.equal((await response).errorCode, "configuration");
});

test("permission failures return permission_unavailable instead of a fabricated grant", async () => {
  const worker = createWorker(noNetwork, {}, true, {}, {}, {
    permissionContains: () => { throw new Error("permission service unavailable"); },
  });
  assert.deepEqual(plain(await worker(request, senderFor("https://www.netflix.com/watch/42"))), {
    ok: false, errorCode: "permission_unavailable",
  });
});

test("grant and revoke notify supported top-level tabs without exposing permission inventories", async () => {
  const worker = createWorker(noNetwork);
  worker.setTabUrl(51, "https://www.netflix.com/browse");
  worker.setTabUrl(52, "https://www.youtube.com/watch?v=abcdefgh");
  worker.setTabUrl(53, "https://www.bilibili.com/");
  worker.setTabUrl(54, "https://attacker.invalid/");
  worker.setTabUrl(55, "extension://settings.html");
  for (const granted of [false, true]) {
    const before = worker.tabCalls.sendMessage.length;
    await worker.changePermission(granted);
    assert.deepEqual(plain(worker.tabCalls.sendMessage.slice(before)), [51, 52, 53].map((tabId) => ({
      tabId,
      request: { type: "BILAYER_CONTENT_SITE_ACCESS_CHANGED" },
      options: { frameId: 0 },
    })));
    assert.equal((await worker(request, senderFor("https://www.netflix.com/browse"))).granted, granted);
  }
});

test("privacy-enhanced YouTube embeds follow the default YouTube switch when no site preference is stored", async () => {
  const worker = createWorker(noNetwork, {}, true, {}, {}, { manifest: { optional_host_permissions: ["https://*/*"] } });
  await flush();
  const response = await worker({ type: "BILAYER_SYNC_SITE_ACCESS" }, settingsSender);
  const entry = response.sites.find((site) => site.siteId === "youtube-nocookie");
  assert.equal(entry.granted, true);
  assert.notEqual(entry.registration, "disabled");
  assert.equal(response.sites.find((site) => site.siteId === "vimeo").registration, "disabled");
});

test("revocation still notifies existing content when host permission loss hides its tab URL", async () => {
  const hiddenTabIds = [];
  const worker = createWorker(noNetwork, {}, true, {}, {}, { hiddenTabIds });
  const from = senderFor("https://www.netflix.com/watch/42");
  assert.equal((await worker(request, from)).granted, true);
  hiddenTabIds.push(from.tab.id);
  worker.setTabUrl(52, "https://attacker.invalid/");
  await worker.changePermission(false);
  assert.deepEqual(plain(worker.tabCalls.sendMessage), [{
    tabId: from.tab.id,
    request: { type: "BILAYER_CONTENT_SITE_ACCESS_CHANGED" },
    options: { frameId: 0 },
  }]);
});
