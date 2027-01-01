// [INPUT]: 后台安装器、嵌入帧消息与隔离播放器样本。
// [OUTPUT]: 验证媒体身份、安装目标、焦点帧快照与字幕外观同步。
// [POS]: 运行时测试，覆盖主页面和嵌入帧的路由切换。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test } from "vitest";
import assert from "node:assert/strict";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";

const graph = await prepareModuleGraph({ modules: {
  installer: new URL("../../extension/src/background/youtube_bridge.ts", import.meta.url)
} });
const videoId = "arj7oStGLkU";
const otherId = "ijklmnop";
const pageUrl = (id = videoId) => `https://www.youtube.com/watch?v=${id}`;
const message = (id = videoId) => ({ type: "BILAYER_INSTALL_YOUTUBE_BRIDGE", videoId: id });
const sender = (id = videoId, tabId = 7) => ({
  id: "extension-id", frameId: 0, url: pageUrl(id), tab: { id: tabId, url: pageUrl(id) }
});
const plain = (value) => structuredClone(value);

function harness() {
  let url = pageUrl();
  const reads = [];
  const calls = [];
  const runtime = {
    runtime: { id: "extension-id" },
    tabs: { async get(tabId) { reads.push(tabId); return { url }; } },
    scripting: { async executeScript(options) { calls.push(plain(options)); } }
  };
  const installer = graph.run().modules.installer.createInstaller({ runtime });
  return { runtime, reads, calls, install: installer.install, setUrl(value) { url = value; } };
}

function gate() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

const invalidSenders = [
  ["absent", undefined],
  ["foreign extension", { ...sender(), id: "foreign" }],
  ["missing extension", { ...sender(), id: undefined }],
  ["subframe", { ...sender(), frameId: 1 }],
  ["missing frame", { ...sender(), frameId: undefined }],
  ["missing tab", { ...sender(), tab: undefined }],
  ["unsafe tab ID", { ...sender(), tab: { id: 1.5, url: pageUrl() } }],
  ["missing sender URL", { ...sender(), url: undefined }],
  ["missing tab URL", { ...sender(), tab: { id: 7 } }],
  ["sender media mismatch", { ...sender(), url: pageUrl(otherId) }],
  ["tab media mismatch", { ...sender(), tab: { id: 7, url: pageUrl(otherId) } }],
  ["non-playback sender", { ...sender(), url: "https://www.youtube.com/" }],
  ["foreign host", { ...sender(), url: "https://www.youtube.com.evil/watch?v=arj7oStGLkU" }],
  ["HTTP", { ...sender(), url: pageUrl().replace("https:", "http:") }],
  ["duplicate video query", { ...sender(), url: `${pageUrl()}&v=${videoId}` }],
  ["other site", { ...sender(), url: "https://www.netflix.com/watch/arj7oStGLkU" }]
];
for (const [label, from] of invalidSenders) {
  test(`installer rejects ${label} before tab lookup or injection`, async () => {
    const h = harness();
    assert.deepEqual(plain(await h.install(message(), from)), { ok: false, errorCode: "configuration" });
    assert.deepEqual(h.reads, []);
    assert.deepEqual(h.calls, []);
  });
}

for (const request of [null, {}, { ...message(), type: "other" }, { ...message(), videoId: 123456 },
  message("short"), { ...message(), files: ["evil.js"] }, { ...message(), target: { tabId: 99 } }]) {
  test(`installer rejects malformed or caller-controlled intent ${JSON.stringify(request)}`, async () => {
    const h = harness();
    assert.deepEqual(plain(await h.install(request, sender())), { ok: false, errorCode: "configuration" });
    assert.deepEqual(h.calls, []);
  });
}

test("installer executes the fixed MAIN file only in the sender tab and rechecks its URL", async () => {
  const h = harness();
  assert.deepEqual(plain(await h.install(message(), sender())), { ok: true, videoId });
  assert.deepEqual(h.reads, [7, 7]);
  assert.deepEqual(h.calls, [{ target: { tabId: 7 }, world: "MAIN", files: ["/youtube-page-bridge.js"] }]);
});

test("current-tab context changes before injection prevent execution", async () => {
  const h = harness();
  h.setUrl(pageUrl(otherId));
  assert.deepEqual(plain(await h.install(message(), sender())), { ok: false, errorCode: "context_changed" });
  assert.deepEqual(h.calls, []);
});

test("navigation while executeScript is pending invalidates the acknowledgement", async () => {
  const h = harness();
  h.runtime.scripting.executeScript = async () => { h.setUrl(pageUrl(otherId)); };
  assert.deepEqual(plain(await h.install(message(), sender())), { ok: false, errorCode: "context_changed" });
  assert.deepEqual(h.reads, [7, 7]);
});

test("missing tabs API or rejected URL lookup fails closed", async () => {
  for (const tabs of [undefined, {}, { get() { throw new Error(pageUrl()); } }, { async get() { return {}; } }]) {
    const h = harness();
    h.runtime.tabs = tabs;
    assert.deepEqual(plain(await h.install(message(), sender())), { ok: false, errorCode: "context_changed" });
    assert.deepEqual(h.calls, []);
  }
});

test("missing executeScript and injection failure return only unavailable and allow retry", async () => {
  const h = harness();
  const scripting = h.runtime.scripting;
  for (const value of [undefined, {}, { executeScript() { throw new Error(pageUrl()); } },
    { async executeScript() { throw new Error(pageUrl()); } }]) {
    h.runtime.scripting = value;
    assert.deepEqual(plain(await h.install(message(), sender())), { ok: false, errorCode: "unavailable" });
  }
  h.runtime.scripting = scripting;
  assert.deepEqual(plain(await h.install(message(), sender())), { ok: true, videoId });
  assert.equal(h.calls.length, 1);
});

test("same tab and video coalesce execution; different tabs can install independently", async () => {
  const h = harness();
  const held = gate();
  const entered = gate();
  h.runtime.scripting.executeScript = async (options) => {
    h.calls.push(plain(options));
    if (h.calls.length === 2) entered.resolve();
    await held.promise;
  };
  const first = h.install(message(), sender());
  const second = h.install(message(), sender());
  const anotherTab = h.install(message(), sender(videoId, 8));
  await entered.promise;
  assert.deepEqual(h.calls.map((call) => call.target.tabId), [7, 8]);
  held.resolve();
  const results = await Promise.all([first, second, anotherTab]);
  for (const result of results) assert.deepEqual(plain(result), { ok: true, videoId });
  await h.install(message(), sender());
  assert.equal(h.calls.length, 3, "completed flight is released for handshake retry");
});

test("another video in the same tab waits for the old flight and revalidates the current URL", async () => {
  const h = harness();
  const entered = gate();
  const held = gate();
  h.runtime.scripting.executeScript = async (options) => {
    h.calls.push(plain(options));
    if (h.calls.length === 1) { entered.resolve(); await held.promise; }
  };
  const first = h.install(message(), sender());
  await entered.promise;
  h.setUrl(pageUrl(otherId));
  const next = h.install(message(otherId), sender(otherId));
  await Promise.resolve();
  assert.equal(h.calls.length, 1);
  held.resolve();
  assert.deepEqual(plain(await first), { ok: false, errorCode: "context_changed" });
  assert.deepEqual(plain(await next), { ok: true, videoId: otherId });
  assert.equal(h.calls.length, 2);
});

test("embedded players in one unprivileged tab probe only their own frame and never coalesce across documents", async () => {
  const h = harness();
  const url = "https://www.youtube-nocookie.com/embed/" + videoId;
  const from = { id: "extension-id", frameId: 3, url, tab: { id: 7 } };
  const probes = [];
  h.runtime.tabs.sendMessage = async (tabId, request, target) => {
    probes.push([tabId, request.type, target.frameId]);
    return url;
  };
  const replies = await Promise.all([h.install(message(), from),
    h.install(message(), { ...from, frameId: 6, documentId: "document-six" })]);
  assert.ok(replies.every((result) => result.ok));
  assert.deepEqual(h.reads, []);
  assert.deepEqual(h.calls.map(call => call.target), [{ tabId: 7, frameIds: [3] }, { tabId: 7, documentIds: ["document-six"] }]);
  assert.deepEqual(probes.map(([, , id]) => id).sort(), [3, 3, 6, 6]);
  h.runtime.tabs.sendMessage = async () => url.replace(videoId, otherId);
  assert.equal((await h.install(message(), from)).errorCode, "context_changed");
  assert.equal((await h.install(message(), { ...from, origin: "null" })).errorCode, "configuration");
  assert.equal(h.calls.length, 2);
});

test("an embed can change video in place only when the live frame confirms its path and origin", async () => {
  const h = harness();
  const url = "https://www.youtube-nocookie.com/embed/" + videoId;
  const frame = { id: "extension-id", tab: { id: 7 }, frameId: 6, documentId: "same-document", url };
  const nextUrl = url.replace(videoId, otherId);
  let current = nextUrl;
  h.runtime.tabs.sendMessage = async () => current;
  assert.deepEqual(plain(await h.install(message(otherId), frame)), { ok: true, videoId: otherId });
  assert.deepEqual(h.calls[0].target, { tabId: 7, documentIds: ["same-document"] });
  for (current of [url, nextUrl.replace("-nocookie", ""), pageUrl(otherId), undefined]) {
    assert.equal((await h.install(message(otherId), frame)).errorCode, "context_changed");
  }
  assert.equal(h.calls.length, 1);
});

test("focus switches disclose no subtitles or URLs to siblings and ignore parent claims", async () => {
  const h = harness();
  const broadcasts = [];
  const token = "a".repeat(32);
  const claim = { type: "BILAYER_FOCUS_YOUTUBE_EMBED", token, videoId };
  const frame = { ...sender(), frameId: 4, url: "https://www.youtube.com/embed/" + videoId };
  h.runtime.tabs.sendMessage = async (...args) => {
    if (args[2]) {
      assert.deepEqual(plain(args), [7, { type: "BILAYER_YOUTUBE_EMBED_PROBE", token }, { frameId: 4 }]);
      return frame.url.replace(videoId, otherId);
    }
    broadcasts.push(plain(args));
  };
  assert.equal((await h.install(claim, sender())).ok, false);
  assert.equal((await h.install(claim, frame)).errorCode, "context_changed");
  assert.equal((await h.install({ ...claim, videoId: otherId }, frame)).ok, true);
  assert.deepEqual(broadcasts, [[7, { type: "BILAYER_YOUTUBE_EMBED_TARGET", token }]]);
  assert.deepEqual(h.calls, []);
});

test("two embedded players switch focus across origins, reject page claims and unload on pagehide", async () => {
  const graph = await prepareModuleGraph({
    modules: { embed: new URL("../../extension/src/content/youtubeEmbed.ts", import.meta.url) },
    stubs: [
      { specifier: "./youtubeAdapter", code: "export function createYouTubeAdapter() { return adapter; }" },
      { specifier: "./overlay", code: "export function createSubtitleOverlay() { return overlay; }" },
    ],
  });
  const listeners = new Set();
  const owner = { id: "self" };
  function states(sender = owner) {
    const replies = [];
    for (const receive of listeners) {
      receive({ type: "BILAYER_GET_YOUTUBE_EMBED_STATE" }, sender, value => replies.push(plain(value)));
    }
    return replies;
  }
  function frame(host) {
    const events = new Map();
    const target = {
      addEventListener(type, listener) { events.set(type, listener); },
      removeEventListener(type) { events.delete(type); },
    };
    let mounted = false;
    let mountCount = 0;
    let changed;
    let access = true;
    let starts = 0;
    const appearances = [];
    const compact = host === "www.youtube-nocookie.com";
    const element = { setAttribute() {}, remove() { mounted = false; } };
    const toolbar = { firstElementChild: {}, insertBefore(node, before) {
      assert.equal(node.className, compact ? "icon-button" : "ytp-button");
      assert.equal(before, compact ? this.firstElementChild : null);
      mounted = true;
      node.isConnected = true;
      mountCount++;
    } };
    const noop = () => {};
    const observe = () => noop;
    const adapter = {
      controls: { observe, getMount: () => compact ? null : { host: toolbar, before: null } },
      geometry: { observe }, setTranslationLanguage: noop, observePageData: observe, observeVideos: observe,
      setNativeSubtitlesHidden: noop, dispose: noop,
    };
    const { modules } = graph.run({
      location: new URL(`https://${host}/embed/${videoId}?origin=https://example.org`),
      document: { ...target, createElement: () => element, fullscreenElement: element,
        querySelector: selector => compact && selector === ".player-controls-top-right" ? toolbar : null },
      window: target, navigator: { language: "en" }, adapter,
      overlay: { render: noop, applySettings(settings) { appearances.push(plain(settings)); }, unmount: noop },
    });
    const api = {
      runtime: {
        id: owner.id,
        onMessage: { addListener: listener => listeners.add(listener), removeListener: listener => listeners.delete(listener) },
        async sendMessage({ type, token }) {
          if (type === "BILAYER_GET_CONTENT_SITE_ACCESS") return { ok: true, granted: access };
          for (const receive of listeners) receive({ type: "BILAYER_YOUTUBE_EMBED_TARGET", token }, owner, noop);
        },
      },
      storage: { local: { get: async () => ({}) }, onChanged: {
        addListener(listener) { changed = listener; starts++; }, removeListener: noop,
      } },
    };
    const controller = modules.embed.startYouTubeEmbed(api);
    return {
      ...controller, mounted: () => mounted, mountCount: () => mountCount, appearances,
      change: patch => changed(patch, "local"), starts: () => starts,
      again: () => modules.embed.startYouTubeEmbed(api),
      async setAccess(value) {
        access = value;
        for (const receive of [...listeners]) receive({ type: "BILAYER_CONTENT_SITE_ACCESS_CHANGED" }, owner, noop);
        await new Promise(resolve => setTimeout(resolve, 0));
      },
      toggle: () => element.onclick({ isTrusted: true, stopPropagation: noop }),
      async emit(type, isTrusted = true) {
        events.get(type)({ isTrusted, type });
        await new Promise(resolve => setTimeout(resolve, 0));
      },
    };
  }
  const first = frame("www.youtube.com");
  const second = frame("www.youtube-nocookie.com");
  try {
    await first.emit("pointerdown", false);
    assert.equal(first.mounted(), false);
    assert.deepEqual(states(), []);
    await first.emit("pointerdown");
    assert.deepEqual([first.mounted(), second.mounted()], [true, false]);
    assert.deepEqual(states(), [{
      url: "https://www.youtube.com/embed/" + videoId,
      siteId: "youtube", mediaId: "youtube:" + videoId, contextKey: "youtube:" + videoId,
      subtitleAvailability: "unknown",
    }]);
    assert.deepEqual(states({ id: "self", tab: { id: 7 }, frameId: 1 }), []);
    assert.deepEqual(states({ id: "other" }), []);
    first.toggle();
    first.change({ primaryFontSize: { newValue: 36 }, secondaryCenterY: { newValue: 72 },
      firstSubtitleOnTop: { newValue: false } });
    assert.equal(first.appearances.at(-1).primaryFontSize, 36);
    assert.equal(first.appearances.at(-1).secondaryCenterY, 72);
    assert.equal(first.appearances.at(-1).firstSubtitleOnTop, false);
    first.change({ primaryFontSize: { oldValue: 36 } });
    assert.equal(first.appearances.at(-1).primaryFontSize, 24);
    assert.equal(first.mountCount(), 1);
    assert.equal(states()[0].embedOff, true);
    await second.emit("fullscreenchange");
    assert.deepEqual([first.mounted(), second.mounted()], [false, true]);
    assert.deepEqual(states().map(value => value.url), ["https://www.youtube-nocookie.com/embed/" + videoId]);
    second.again();
    assert.equal(second.starts(), 1, "attaching after a grant must not start a second instance in the same document");
    await second.setAccess(true);
    assert.equal(second.mountCount(), 1, "an unrelated permission change keeps the player");
    await second.setAccess(false);
    assert.equal(second.mounted(), false, "revoking the privacy-enhanced host stops its subtitles");
    await second.setAccess(true);
    assert.deepEqual([second.mounted(), second.mountCount()], [true, 2]);
    await first.emit("pointerdown");
    const mounts = first.mountCount();
    await first.setAccess(false);
    assert.deepEqual([first.mounted(), first.mountCount()], [true, mounts], "standard embeds do not depend on the optional grant");
    await second.setAccess(true);
    await second.emit("pointerdown");
    await second.emit("pagehide");
    assert.equal(second.mounted(), false);
    assert.deepEqual(states(), []);
  } finally {
    first.dispose();
    second.dispose();
  }
  assert.equal(listeners.size, 0);
});
