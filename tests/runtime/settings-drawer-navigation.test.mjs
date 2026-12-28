// [INPUT]: 后台设置导航、模拟标签页与站点访问授权。
// [OUTPUT]: 验证设置抽屉的媒体身份、权限与定位令牌。
// [POS]: 设置导航回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test } from "vitest";
import assert from "node:assert/strict";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";

const graph = await prepareModuleGraph({ modules: {
  navigation: new URL("../../extension/src/background/settings_navigation.ts", import.meta.url),
} });
const plain = (value) => JSON.parse(JSON.stringify(value));
function fixture(hasOptionalAccess = async () => false) {
  const stored = {};
  const calls = [];
  const urls = new Map([
    [7, "https://www.youtube.com/watch?v=abcdefghijk"],
    [8, "https://www.youtube.com/watch?v=abcdefghijk"],
    [10, "https://www.netflix.com/browse"],
  ]);
  const tabUpdates = [];
  const windowUpdates = [];
  const area = {
    get(key, callback) { callback({ [key]: stored[key] }); },
    set(values, callback) { Object.assign(stored, values); callback?.(); },
    remove(key, callback) { delete stored[key]; callback(); },
  };
  const runtime = {
    runtime: { id: "test", getURL: (page) => `chrome-extension://test/${page}` },
    storage: { session: area },
    tabs: {
      query() {
        return Promise.resolve([...urls].map(([id, url]) => ({ id, url, title: `Video ${id}`, windowId: 31 })));
      },
      update(tabId, updateInfo) { tabUpdates.push({ tabId, updateInfo }); return Promise.resolve({ id: tabId }); },
      sendMessage(tabId, message, options, callback) {
        calls.push({ tabId, message, options }); callback({ ok: true });
      },
    },
    windows: {
      update(windowId, updateInfo) { windowUpdates.push({ windowId, updateInfo }); return Promise.resolve({ id: windowId }); },
    },
  };
  const resolved = [];
  const diagnostics = {
    async resolveCueRequest(query) {
      resolved.push(query);
      if (query.batchId === "block-a") return { ok: true, record: { id: 12, generation: 0, task: query.task } };
      if (query.batchId === "ann-b") return { ok: true, record: { id: 13, generation: 0, task: query.task } };
      return { ok: false, errorCode: "not_found" };
    },
  };
  const { modules } = graph.run();
  const navigation = modules.navigation.createSettingsNavigation({ runtime, diagnostics, hasOptionalAccess, senderContext: {
    currentTabUrl: async (id) => urls.get(id) ?? "",
    stripQueryAndHash: (value) => value.split(/[?#]/)[0],
    isOwnUiSender: (sender) => sender.id === "test" && sender.url === runtime.runtime.getURL("popup.html"),
    isSettingsSender: (sender) => sender.id === "test" && sender.url?.split(/[?#]/)[0] === runtime.runtime.getURL("settings.html"),
    isPotentialContentSender: (sender) => sender?.id === "test" && typeof sender.tab?.url === "string",
    verifiedPlaybackMediaId: async (sender, mediaId, contextKey) =>
      contextKey === "youtube:abcdefghijk" && mediaId === "youtube:abcdefghijk" ? mediaId : "",
  } });
  const sender = { id: "test", frameId: 0, url: urls.get(7), tab: { id: 7, url: urls.get(7) } };
  const framed = (url, id = 7) => ({ id: "test", frameId: 2, url, tab: { id, url: urls.get(id) } });
  const settingsSender = { id: "test", frameId: 0, url: "chrome-extension://test/settings.html" };
  return { navigation, calls, urls, sender, settingsSender, framed, resolved, tabUpdates, windowUpdates, stored, area };
}

const tedTalk = "https://www.ted.com/talks/some_talk";
const tedTarget = { tabId: 7, contextKey: "ted:some_talk" };
const tedSender = { id: "test", frameId: 0, url: tedTalk, tab: { id: 7, url: tedTalk } };
const ownPopup = { id: "test", url: "chrome-extension://test/popup.html" };

test("TED popup and top-frame panel share the current talk, then reject a new talk or revoked access", async () => {
  let allowed = true;
  const f = fixture(async (siteId) => siteId === "ted" && allowed);
  f.urls.set(7, tedTalk);
  assert.deepEqual(plain(await f.navigation.openDrawer({ target: tedTarget }, ownPopup)), { ok: true });
  assert.deepEqual(plain(await f.navigation.openDrawer({}, tedSender)), { ok: true });
  assert.deepEqual(f.calls.map(({ tabId, options }) => [tabId, options.frameId]), [[7, 0], [7, 0]]);
  const frame = f.framed(f.calls[0].message.url);
  assert.deepEqual(plain(await f.navigation.authorizeDrawer(frame)), { ok: true });
  assert.deepEqual(plain(await f.navigation.getSource(frame)), { ok: true, source: { ...tedTarget, siteId: "ted" } });
  f.urls.set(7, "https://www.ted.com/talks/another_talk");
  assert.equal((await f.navigation.authorizeDrawer(frame)).ok, false);
  assert.equal((await f.navigation.openDrawer({ target: tedTarget }, ownPopup)).ok, false);
  f.urls.set(7, tedTalk);
  allowed = false;
  assert.equal((await f.navigation.authorizeDrawer(frame)).ok, false);
  assert.equal((await f.navigation.getSource(frame)).source, null);
  assert.equal((await f.navigation.openDrawer({ target: tedTarget }, ownPopup)).ok, false);
  assert.equal((await f.navigation.openDrawer({}, tedSender)).ok, false);
  assert.equal(f.calls.length, 2);
});

test("TED rejects untrusted senders, non-player pages and talk changes during permission checks", async () => {
  const f = fixture(async () => true);
  f.urls.set(7, tedTalk);
  for (const patch of [{ frameId: 2 }, { frameId: undefined }, { id: "other" }, { url: "https://www.ted.com/talks/other" }]) {
    assert.equal((await f.navigation.openDrawer({}, { ...tedSender, ...patch })).ok, false);
  }
  f.urls.set(7, "https://www.ted.com/talks");
  assert.equal((await f.navigation.openDrawer({ target: tedTarget }, ownPopup)).ok, false);
  assert.equal(f.calls.length, 0);
  const changing = fixture(async () => {
    changing.urls.set(7, "https://www.ted.com/talks/other");
    return true;
  });
  changing.urls.set(7, tedTalk);
  assert.equal((await changing.navigation.openDrawer({ target: tedTarget }, ownPopup)).ok, false);
  assert.equal(changing.calls.length, 0);
  const broken = fixture(async () => { throw new Error("permission_unavailable"); });
  broken.urls.set(7, tedTalk);
  assert.equal((await broken.navigation.openDrawer({}, tedSender)).ok, false);
  assert.equal(broken.calls.length, 0);
});

test("settings drawer targets only the verified playback tab and revokes authorization on close", async () => {
  const f = fixture();
  assert.deepEqual(plain(await f.navigation.openDrawer({ tab: "ai", tabId: 8 }, f.sender)), { ok: true });
  assert.equal(f.calls.length, 1);
  const { tabId, message, options } = f.calls[0];
  assert.equal(tabId, 7);
  assert.deepEqual(plain(options), { frameId: 0 });
  const url = new URL(message.url);
  assert.equal(url.searchParams.get("tab"), "ai");
  assert.equal(url.searchParams.get("drawer"), "1");
  assert.ok(url.hash.length > 30);
  await f.navigation.openDrawer({ tab: "about" }, f.sender);
  assert.equal(f.calls[1].message.tab, "about");
  assert.deepEqual(plain(await f.navigation.authorizeDrawer(f.framed(url.href))), { ok: true },
    "a second open must not invalidate the first iframe while it is still loading");
  assert.deepEqual(plain(await f.navigation.authorizeDrawer(f.framed(url.href, 8))), { ok: false });
  assert.deepEqual(plain(await f.navigation.authorizeDrawer({ ...f.framed(url.href), frameId: 0 })), { ok: false });
  assert.deepEqual(plain(await f.navigation.authorizeDrawer(f.framed(url.href.replace(url.hash, "#wrong")))), { ok: false });
  assert.deepEqual(plain(await f.navigation.authorizeDrawer(f.framed(url.href))), { ok: true });
  assert.deepEqual(plain(await f.navigation.authorizeDrawer(f.framed(url.href))), { ok: true });
  assert.deepEqual(plain(await f.navigation.revokeDrawer({ token: url.hash.slice(1) }, f.sender)), { ok: true });
  assert.deepEqual(plain(await f.navigation.authorizeDrawer(f.framed(url.href))), { ok: false });
});

test("drawer authorization rejects navigation to another video and reports the owning tab as source", async () => {
  const f = fixture();
  await f.navigation.openDrawer({ tab: "removed" }, f.sender);
  const url = f.calls[0].message.url;
  assert.equal(new URL(url).searchParams.get("tab"), "subtitles");
  assert.deepEqual(plain(await f.navigation.getSource(f.framed(url))), {
    ok: true, source: { tabId: 7, siteId: "youtube", contextKey: "youtube:abcdefghijk" },
  });
  f.urls.set(7, "https://www.youtube.com/watch?v=zyxwvutsrqp");
  assert.deepEqual(plain(await f.navigation.authorizeDrawer(f.framed(url))), { ok: false });
});

test("unverified and child-frame content cannot request a settings drawer", async () => {
  const f = fixture();
  for (const sender of [{ ...f.sender, id: "other" }, { ...f.sender, frameId: 2 },
    { ...f.sender, url: "https://example.org/" }]) {
    assert.deepEqual(plain(await f.navigation.openDrawer({}, sender)), { ok: false, errorCode: "configuration" });
  }
  assert.equal(f.calls.length, 0);
});
test("settings tab proxy lists safe titles and activates only a current playback page", async () => {
  const f = fixture();
  assert.deepEqual(plain(await f.navigation.handleTabProxy({
    type: "BILAYER_SETTINGS_ACTIVATE_PLAYBACK_TAB", tabId: 7,
  }, f.sender)), { ok: false, errorCode: "configuration" });
  assert.deepEqual(plain(await f.navigation.handleTabProxy({
    type: "BILAYER_SETTINGS_QUERY_ACTIVE_TABS",
  }, f.settingsSender)), {
    ok: true,
    tabs: [
      { id: 7, url: "https://www.youtube.com/watch?v=abcdefghijk", title: "Video 7" },
      { id: 8, url: "https://www.youtube.com/watch?v=abcdefghijk", title: "Video 8" },
      { id: 10, url: "https://www.netflix.com/browse" },
    ],
  });
  assert.deepEqual(plain(await f.navigation.handleTabProxy({
    type: "BILAYER_SETTINGS_ACTIVATE_PLAYBACK_TAB", tabId: 7,
  }, f.settingsSender)), { ok: true });
  assert.deepEqual(plain(f.tabUpdates), [{ tabId: 7, updateInfo: { active: true } }]);
  assert.deepEqual(plain(f.windowUpdates), [{ windowId: 31, updateInfo: { focused: true } }]);
  f.urls.set(9, "https://example.org/");
  assert.deepEqual(plain(await f.navigation.handleTabProxy({
    type: "BILAYER_SETTINGS_ACTIVATE_PLAYBACK_TAB", tabId: 9,
  }, f.settingsSender)), { ok: false, errorCode: "not_found" });
  assert.deepEqual(plain(await f.navigation.handleTabProxy({
    type: "BILAYER_SETTINGS_ACTIVATE_PLAYBACK_TAB", tabId: 10,
  }, f.settingsSender)), { ok: false, errorCode: "not_found" });
  assert.equal(f.tabUpdates.length, 1);
});

test("a cue request stores only its non-secret record selection in the drawer grant", async () => {
  const f = fixture();
  assert.deepEqual(plain(await f.navigation.openCueDiagnostics({
    mediaId: "youtube:abcdefghijk", contextKey: "youtube:abcdefghijk",
    task: "translation", batchId: "block-a", cueId: "0",
    related: { task: "annotation", batchId: "ann-b", cueId: "a1", response: "must not pass" },
  }, f.sender)), { ok: true });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].message.tab, "data");
  const url = new URL(f.calls[0].message.url);
  assert.equal(url.searchParams.get("tab"), "data");
  const authorized = plain(await f.navigation.authorizeDrawer(f.framed(url.href)));
  assert.equal(authorized.ok, true);
  assert.deepEqual(authorized.request.primary, { id: 12, generation: 0, task: "translation" });
  assert.deepEqual(authorized.request.related, { id: 13, generation: 0, task: "annotation" });
  assert.equal(typeof authorized.request.token, "string");
  assert.equal(JSON.stringify(authorized).includes("must not pass"), false);
});

test("cue diagnostics fail closed for wrong playback, unknown batches and unverified senders", async () => {
  const f = fixture();
  const request = { mediaId: "youtube:abcdefghijk", contextKey: "youtube:abcdefghijk",
    task: "translation", batchId: "block-a", cueId: "0" };
  assert.deepEqual(plain(await f.navigation.openCueDiagnostics({ ...request, mediaId: "youtube:other" }, f.sender)),
    { ok: false, errorCode: "context_changed" });
  assert.deepEqual(plain(await f.navigation.openCueDiagnostics({ ...request, batchId: "missing" }, f.sender)),
    { ok: false, errorCode: "not_found" });
  assert.deepEqual(plain(await f.navigation.openCueDiagnostics(request, { ...f.sender, id: "other" })),
    { ok: false, errorCode: "configuration" });
  assert.deepEqual(plain(await f.navigation.openCueDiagnostics(request, { ...f.sender, frameId: 2 })),
    { ok: false, errorCode: "configuration" });
  assert.equal(f.calls.length, 0);
});

const glossaryTarget = { mediaId: "youtube:abcdefghijk", contextKey: "youtube:abcdefghijk",
  sourceLanguage: "es", targetLanguage: "ko", workId: "wikidata:Q123", entityId: "Q17", intent: "edit" };

test("glossary deep links use the verified tab grant without putting names or subtitle text in URLs", async () => {
  const f = fixture();
  const target = { ...glossaryTarget, intent: "add", sourceText: "PRIVATE_SUBTITLE\nSecond line", title: "PRIVATE_TITLE" };
  assert.deepEqual(plain(await f.navigation.openGlossary({ target, tabId: 8 }, f.sender)), { ok: true });
  const call = f.calls[0];
  assert.equal(call.tabId, 7);
  assert.equal(call.message.tab, "ai");
  const url = new URL(call.message.url);
  assert.equal(url.searchParams.get("tab"), "ai");
  assert.deepEqual([...url.searchParams.keys()], ["drawer", "tab"]);
  assert.equal(JSON.stringify(call).includes("PRIVATE_"), false);
  const authorized = plain(await f.navigation.authorizeDrawer(f.framed(url.href)));
  assert.deepEqual(authorized.glossary, { ...target, token: authorized.glossary.token });
  assert.equal(typeof authorized.glossary.token, "string");
  assert.equal(authorized.request, undefined);
  assert.deepEqual(plain(await f.navigation.authorizeDrawer(f.framed(url.href, 8))), { ok: false });
  f.urls.set(7, "https://www.youtube.com/watch?v=zyxwvutsrqp");
  assert.deepEqual(plain(await f.navigation.authorizeDrawer(f.framed(url.href))), { ok: false });
});

test("glossary requests reject foreign senders, child frames and changed playback identities", async () => {
  const f = fixture();
  for (const sender of [{ ...f.sender, id: "other" }, { ...f.sender, frameId: 2 }, { ...f.sender, tab: { ...f.sender.tab, incognito: true } }]) {
    assert.equal((await f.navigation.openGlossary({ target: glossaryTarget }, sender)).ok, false);
  }
  for (const target of [{ ...glossaryTarget, mediaId: "youtube:zyxwvutsrqp" },
    { ...glossaryTarget, contextKey: "youtube:zyxwvutsrqp" }, { ...glossaryTarget, mediaId: "", contextKey: "" }]) {
    assert.deepEqual(plain(await f.navigation.openGlossary({ target }, f.sender)), { ok: false, errorCode: "context_changed" });
  }
  f.urls.set(7, "https://www.youtube.com/watch?v=zyxwvutsrqp");
  assert.equal((await f.navigation.openGlossary({ target: glossaryTarget }, f.sender)).ok, false);
  assert.equal(f.calls.length, 0);
});

test("glossary navigation rejects unknown, oversized and malformed fields before granting access", async () => {
  const f = fixture();
  for (const patch of [{ token: "forged" }, { request: { body: "private" } }, { constructor: "private" },
    { sourceLanguage: "es_XX" }, { targetLanguage: "x" }, { mediaId: "youtube:" + "a".repeat(1000) },
    { contextKey: "x".repeat(1025) }, { title: "x".repeat(501) }, { title: "bad\u0000title" },
    { workId: "https://example.org/Q123" }, { workId: "wikidata:Q0" }, { workId: "local:%ZZ" },
    { entityId: "Q0" }, { entityId: "../../private" }, { entityId: "x".repeat(129) },
    { netflixId: "123" }, { intent: "unknown" }, { sourceText: "private" },
    { intent: "add", sourceText: "x".repeat(4001) }, { intent: "add", sourceText: "bad\u0000text" }]) {
    assert.deepEqual(plain(await f.navigation.openGlossary({ target: { ...glossaryTarget, ...patch } }, f.sender)),
      { ok: false, errorCode: "configuration" });
  }
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.stored, {});
});

test("own settings pages navigate the library locally while embedded pages still need a live grant", async () => {
  const f = fixture();
  const target = { ...glossaryTarget, mediaId: "", contextKey: "" };
  const direct = plain(await f.navigation.openGlossary({ target }, f.settingsSender));
  assert.equal(direct.ok, true);
  assert.deepEqual(direct.glossary, { ...target, token: direct.glossary.token });
  assert.equal(f.calls.length, 0);
  const fakeUrl = "chrome-extension://test/settings.html?drawer=1#fake";
  assert.deepEqual(plain(await f.navigation.openGlossary({ target }, f.framed(fakeUrl))), { ok: false, errorCode: "context_changed" });
  await f.navigation.openDrawer({ tab: "data" }, f.sender);
  const sender = f.framed(f.calls[0].message.url);
  assert.equal((await f.navigation.openGlossary({ target: glossaryTarget }, sender)).ok, true);
  assert.equal((await f.navigation.openGlossary({ target: { ...glossaryTarget, contextKey: "youtube:zyxwvutsrqp" } }, sender)).ok, false);
  assert.equal((await f.navigation.openGlossary({ target: { ...glossaryTarget, intent: "add", sourceText: "PRIVATE" } }, sender)).ok, false);
});

test("queued glossary navigation retains the latest selection through repeated authorization", async () => {
  const f = fixture();
  await f.navigation.openGlossary({ target: glossaryTarget }, f.sender);
  const firstUrl = f.calls[0].message.url;
  const first = plain(await f.navigation.authorizeDrawer(f.framed(firstUrl))).glossary;
  await Promise.all([f.navigation.authorizeDrawer(f.framed(firstUrl)),
    f.navigation.openGlossary({ target: { ...glossaryTarget, entityId: "Q18" } }, f.sender)]);
  assert.equal(f.calls[1].message.url, firstUrl);
  const latest = plain(await f.navigation.authorizeDrawer(f.framed(firstUrl))).glossary;
  assert.equal(latest.entityId, "Q18");
  assert.notEqual(latest.token, first.token);
  assert.deepEqual(plain(await f.navigation.authorizeDrawer(f.framed(firstUrl))).glossary, latest);
  await f.navigation.openCueDiagnostics({ mediaId: glossaryTarget.mediaId, contextKey: glossaryTarget.contextKey,
    task: "translation", batchId: "block-a", cueId: "0" }, f.sender);
  const diagnostic = plain(await f.navigation.authorizeDrawer(f.framed(firstUrl)));
  assert.equal(diagnostic.request.primary.id, 12);
  assert.equal(diagnostic.glossary, undefined);
});

test("authorization refuses a token replaced while reading the latest grant", async () => {
  const f = fixture();
  await f.navigation.openGlossary({ target: glossaryTarget }, f.sender);
  let reads = 0;
  f.area.get = (key, callback) => {
    if (++reads === 2) f.stored[key] = { ...f.stored[key], token: "replacement" };
    callback({ [key]: f.stored[key] });
  };
  assert.deepEqual(plain(await f.navigation.authorizeDrawer(f.framed(f.calls[0].message.url))), { ok: false });
  assert.equal(f.stored.__settings_drawer_7__.token, "replacement");
});

test("a normal drawer open clears a previous cue selection", async () => {
  const f = fixture();
  await f.navigation.openCueDiagnostics({ mediaId: "youtube:abcdefghijk", contextKey: "youtube:abcdefghijk",
    task: "translation", batchId: "block-a", cueId: "0" }, f.sender);
  const cueUrl = f.calls[0].message.url;
  assert.equal(plain(await f.navigation.authorizeDrawer(f.framed(cueUrl))).request.primary.id, 12);
  await f.navigation.openDrawer({ tab: "ai" }, f.sender);
  const normalUrl = f.calls[1].message.url;
  assert.deepEqual(plain(await f.navigation.authorizeDrawer(f.framed(normalUrl))), { ok: true });
});
