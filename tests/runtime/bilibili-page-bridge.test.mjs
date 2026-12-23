import { test } from "vitest";
import assert from "node:assert/strict";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";

const bridgeGraph = await prepareModuleGraph({
  modules: { bridge: new URL("../../extension/src/page/bilibili-page-bridge.ts", import.meta.url) }
});

// 协议用例跑真实 adapter：它消费同一套消息形状，需要自己的模块图与最小 document。
const adapterGraph = await prepareModuleGraph({
  modules: {
    registry: new URL("../../extension/src/siteRegistry.ts", import.meta.url),
    adapter: new URL("../../extension/src/content/bilibiliAdapter.ts", import.meta.url)
  },
  stubs: [{
    specifier: /^wxt\/utils\/inject-script$/,
    code: [
      "export async function injectScript(path, options) {",
      "  globalThis.__injectScriptCalls.push({ path, options });",
      "  if (globalThis.__injectScriptFailures > 0) {",
      "    globalThis.__injectScriptFailures -= 1;",
      "    throw new Error(\"transient injection failure\");",
      "  }",
      "  return { script: {} };",
      "}",
      ""
    ].join("\n")
  }]
});

function adapterDocument(querySelector = () => null) {
  return {
    documentElement: {},
    head: {},
    querySelector,
    createElement: () => ({ remove() {} }),
    addEventListener() {},
    removeEventListener() {}
  };
}

function playerPayload({ aid = 123, bvid = "BV1TEST00001", cid = 99887767, id = "101", account = "private-account" } = {}) {
  return { code: 0, data: {
    aid, bvid, cid, need_login_subtitle: false, account,
    subtitle: { subtitles: [{
      id: Number(id), id_str: id, lan: "zh-CN", lan_doc: "中文（简体）", type: 0, ai_type: 0,
      ai_status: 2, is_lock: false,
      subtitle_url: "//aisubtitle.hdslb.com/bfs/subtitle/synthetic.json?signature=body-only",
      credential: "must-not-cross"
    }] }
  } };
}

function harness({ href = "https://www.bilibili.com/video/BV1TEST00001?p=1", fetchImpl = async () => {
  throw new Error("the bridge must not issue its own API request");
} } = {}) {
  // 桥的有界等待走注入的定时器：测试可以推进时间而不依赖真实等待。
  const timers = [];
  const setTimeoutStub = (callback, delay) => {
    const handle = { callback, delay, cancelled: false };
    timers.push(handle);
    return handle;
  };
  const clearTimeoutStub = (handle) => {
    if (handle) handle.cancelled = true;
  };
  const messages = [];
  const listeners = new Map();
  const xhrInstances = [];
  class FakeXHR {
    constructor() { this.listeners = new Map(); this.status = 0; this.responseType = ""; xhrInstances.push(this); }
    addEventListener(type, callback) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(callback);
    }
    open(method, url) { this.method = method; this.url = url; }
    send() { this.sent = true; }
    complete(payload, status = 200) {
      this.status = status;
      this.responseText = JSON.stringify(payload);
      for (const callback of this.listeners.get("load") ?? []) callback.call(this);
    }
    completeText(text, status = 200) {
      this.status = status;
      this.responseText = text;
      for (const callback of this.listeners.get("load") ?? []) callback.call(this);
    }
  }
  const pageWindow = {
    location: new URL(href),
    addEventListener(type, callback) { listeners.set(type, callback); },
    postMessage(data, origin) { messages.push({ data, origin }); },
    fetch: fetchImpl,
    XMLHttpRequest: FakeXHR,
    player: null,
    nano: null
  };
  pageWindow.top = pageWindow;
  bridgeGraph.run({
    window: pageWindow,
    setTimeout: setTimeoutStub,
    clearTimeout: clearTimeoutStub
  }).modules.bridge.installBilibiliPageBridge();
  return {
    messages, xhrInstances, pageWindow, timers,
    /** 推进注入的定时器：只触发未取消且到期的等待。 */
    advance(ms) {
      for (const handle of [...timers]) {
        if (handle.cancelled || handle.delay > ms) continue;
        handle.cancelled = true;
        handle.callback();
      }
    },
    dispatch(data) {
      listeners.get("message")({ source: pageWindow, origin: pageWindow.location.origin, data });
    },
    openNativeXhr({ aid = 123, bvid = "BV1TEST00001", cid = 99887767, path = "/x/player/wbi/v2",
      signed = true } = {}) {
      const xhr = new pageWindow.XMLHttpRequest();
      const params = new URLSearchParams({ aid: String(aid), cid: String(cid) });
      if (signed) {
        params.set("w_rid", "private-request-signature");
        params.set("wts", "private-time");
      }
      xhr.open("GET", `https://api.bilibili.com${path}?${params}`);
      xhr.send();
      return xhr;
    }
  };
}

function readRequest(requestId = "bili-request-1234", cid = 99887767, contextKey = "bilibili:BV1TEST00001:p:1") {
  return { source: "bilayer-bridge", type: "read-bilibili-player-v2", requestId, contextKey, cid };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("bridge passively observes native WBI XHR and publishes only player identity and subtitle fields", async () => {
  const page = harness();
  page.dispatch(readRequest());
  assert.equal(page.xhrInstances.length, 0);
  const xhr = page.openNativeXhr();
  xhr.complete(playerPayload());
  await tick();

  assert.equal(page.messages.some(({ data }) => data.requestId === "bili-request-1234" && data.type === "bilibili-player-v2-result"), true);
  assert.equal(page.messages.some(({ data }) => data.type === "bilibili-player-v2-result" && data.player?.bvid === "BV1TEST00001"), true);
  const result = page.messages.find(({ data }) => data.requestId === "bili-request-1234").data;
  assert.deepEqual(JSON.parse(JSON.stringify(result.player)), {
    bvid: "BV1TEST00001", aid: 123, cid: 99887767, needLogin: false,
    subtitles: [{ id: 101, id_str: "101", lan: "zh-CN", lan_doc: "中文（简体）", type: 0, ai_type: 0,
      ai_status: 2, is_lock: false,
      subtitle_url: "https://aisubtitle.hdslb.com/bfs/subtitle/synthetic.json?signature=body-only" }],
    reportedTrackCount: 1, trackListComplete: true
  });
  assert.equal(JSON.stringify(result).includes("private-account"), false);
  assert.equal(JSON.stringify(result).includes("must-not-cross"), false);
  assert.equal(JSON.stringify(result).includes("private-request-signature"), false);
  assert.equal(JSON.stringify(result).includes("private-time"), false);
  assert.equal(JSON.stringify(result).includes("/x/player/wbi/v2"), false);
  assert.equal(page.messages.some(({ data }) => data.type === "bilibili-player-v2-observed" &&
    data.videoId === "BV1TEST00001" && data.cid === 99887767), true);
});

test("a locale-prefixed playback page keeps the canonical route and settles native reads", async () => {
  const page = harness({ href: "https://www.bilibili.com/ja/video/BV1TEST00001?p=1" });
  page.dispatch(readRequest());
  page.openNativeXhr().complete(playerPayload());
  await tick();
  const result = page.messages.find(({ data }) => data.requestId === "bili-request-1234");
  assert.equal(result.data.ok, true);
  assert.equal(result.data.contextKey, "bilibili:BV1TEST00001:p:1",
    "the locale prefix never enters the route identity");

  // 同一视频在前缀与非前缀页面之间切换不是换片：观察与原生事件绑定都应保留。
  page.pageWindow.location = new URL("https://www.bilibili.com/video/BV1TEST00001?p=1");
  page.dispatch(readRequest("bili-request-5678"));
  await tick();
  const reused = page.messages.find(({ data }) => data.requestId === "bili-request-5678");
  assert.equal(reused.data.ok, true, "the same video resolved from the cached observation");
  assert.equal(reused.data.contextKey, "bilibili:BV1TEST00001:p:1");
});

test("a non-locale extra path segment is not a playback route", async () => {
  const page = harness({ href: "https://www.bilibili.com/foo/bar/video/BV1TEST00001?p=1" });
  page.dispatch(readRequest());
  page.openNativeXhr().complete(playerPayload());
  await tick();
  const result = page.messages.find(({ data }) => data.requestId === "bili-request-1234");
  assert.equal(result.data.ok, false);
  assert.equal(result.data.reason, "page_changed");
});

test("observer accepts a bounded same-route native WBI fetch response without changing the page response", async () => {
  const payload = playerPayload({ id: "102" });
  const response = {
    ok: true,
    status: 200,
    clone() { return { async text() { return JSON.stringify(payload); } }; }
  };
  let returnedResponse;
  const page = harness({ fetchImpl: async () => response });
  page.dispatch(readRequest());
  returnedResponse = await page.pageWindow.fetch(
    "https://api.bilibili.com/x/player/wbi/v2?aid=123&cid=99887767&w_rid=private-signature",
    { method: "GET" }
  );
  await tick();
  const result = page.messages.find(({ data }) => data.requestId === "bili-request-1234");
  assert.equal(returnedResponse, response);
  assert.equal(result.data.player.subtitles[0].id_str, "102");
  assert.equal(JSON.stringify(result).includes("private-signature"), false);
});

test("observer ignores wrong route, wrong CID, non-native endpoints, and unsuccessful HTTP responses", async () => {
  const page = harness();
  page.dispatch(readRequest());
  const wrongEndpoint = new page.pageWindow.XMLHttpRequest();
  wrongEndpoint.open("GET", "https://api.bilibili.com/x/player/v2?aid=123&cid=99887767");
  wrongEndpoint.send();
  wrongEndpoint.complete(playerPayload());
  const wrongCid = page.openNativeXhr({ cid: 99887766 });
  wrongCid.complete(playerPayload({ cid: 99887766 }));
  const failed = page.openNativeXhr();
  failed.complete(playerPayload(), 403);
  const oversized = page.openNativeXhr();
  oversized.completeText(" ".repeat(2_000_001));
  await tick();

  assert.equal(page.messages.some(({ data }) => data.requestId === "bili-request-1234"), false);
  const valid = page.openNativeXhr();
  valid.complete(playerPayload());
  await tick();
  assert.equal(page.messages.filter(({ data }) => data.requestId === "bili-request-1234").length, 1);
});

test("route transition keeps a B request and directory captured before content cleanup", async () => {
  const page = harness();
  page.pageWindow.location = new URL("https://www.bilibili.com/video/BV1NEXT00002?p=1");
  const bContext = "bilibili:BV1NEXT00002:p:1";
  const xhr = page.openNativeXhr({ aid: 456, bvid: "BV1NEXT00002", cid: 88990011 });
  page.dispatch({ source: "bilayer-bridge", type: "clear-bilibili-player-observations",
    routeTransition: true, preserveContextKey: bContext });
  page.dispatch(readRequest("bili-b-request-1234", 88990011, bContext));
  xhr.complete(playerPayload({ aid: 456, bvid: "BV1NEXT00002", cid: 88990011, id: "303" }));
  await tick();

  const result = page.messages.find(({ data }) => data.requestId === "bili-b-request-1234");
  assert.equal(result.data.ok, true);
  assert.equal(result.data.player.bvid, "BV1NEXT00002");
  assert.equal(result.data.player.subtitles[0].id_str, "303");
});

for (const completeBeforeRewrite of [true, false]) {
  test(`part 2 native response survives URL rewrite (completed before: ${completeBeforeRewrite})`, () => {
    const page = harness();
    const xhr = page.openNativeXhr({ cid: 99887768 });
    if (completeBeforeRewrite) xhr.complete(playerPayload({ cid: 99887768, id: "202" }));
    page.pageWindow.location = new URL("https://www.bilibili.com/video/BV1TEST00001?p=2&vd_source=synthetic");
    page.dispatch({ source: "bilayer-bridge", type: "clear-bilibili-player-observations",
      routeTransition: true, preserveContextKey: "bilibili:BV1TEST00001:p:2" });
    page.dispatch(readRequest("bili-part-two-read", 99887768, "bilibili:BV1TEST00001:p:2"));
    if (!completeBeforeRewrite) xhr.complete(playerPayload({ cid: 99887768, id: "202" }));
    page.advance(7500);
    const result = page.messages.find(({ data }) => data.requestId === "bili-part-two-read").data;
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.player.subtitles[0].id_str, "202");
    assert.equal(result.contextKey, "bilibili:BV1TEST00001:p:2");
  });
}

test("part 1 observations remain readable after part 1 to part 2 to part 1 without a new request", () => {
  const page = harness();
  page.openNativeXhr().complete(playerPayload({ id: "first-part" }));
  page.pageWindow.location = new URL("https://www.bilibili.com/video/BV1TEST00001?p=2");
  page.openNativeXhr({ cid: 99887768 }).complete(playerPayload({ cid: 99887768, id: "second-part" }));
  page.pageWindow.location = new URL("https://www.bilibili.com/video/BV1TEST00001?spm_id_from=synthetic");
  page.dispatch({ source: "bilayer-bridge", type: "clear-bilibili-player-observations",
    routeTransition: true, preserveContextKey: "bilibili:BV1TEST00001:p:1" });
  page.dispatch(readRequest("bili-return-to-first"));
  page.advance(7500);
  const result = page.messages.find(({ data }) => data.requestId === "bili-return-to-first").data;
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.player.subtitles[0].id_str, "first-part");
});

test("a mismatched video payload cannot become the current video's observation", () => {
  const page = harness();
  page.openNativeXhr().complete(playerPayload({ bvid: "BV1NEXT00002", id: "other-video" }));
  page.dispatch(readRequest("bili-cross-video-read"));
  page.advance(7500);
  const rejected = page.messages.find(({ data }) => data.requestId === "bili-cross-video-read").data;
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, "native_unobserved");
  page.openNativeXhr().complete(playerPayload({ id: "current-video" }));
  page.dispatch(readRequest("bili-current-video-read"));
  const accepted = page.messages.find(({ data }) => data.requestId === "bili-current-video-read").data;
  assert.equal(accepted.player.subtitles[0].id_str, "current-video");
});

test("changing videos clears retained part observations and rejects late first-video responses", () => {
  const page = harness();
  page.openNativeXhr().complete(playerPayload({ id: "first-video" }));
  const late = page.openNativeXhr();
  page.pageWindow.location = new URL("https://www.bilibili.com/video/BV1NEXT00002");
  page.dispatch(readRequest("bili-next-video-read", 99887767, "bilibili:BV1NEXT00002:p:1"));
  late.complete(playerPayload({ id: "late-first-video" }));
  page.advance(7500);
  const result = page.messages.find(({ data }) => data.requestId === "bili-next-video-read").data;
  assert.equal(result.reason, "native_unobserved");
  page.pageWindow.location = new URL("https://www.bilibili.com/video/BV1TEST00001");
  page.dispatch(readRequest("bili-old-video-cleared"));
  page.advance(7500);
  const cleared = page.messages.find(({ data }) => data.requestId === "bili-old-video-cleared").data;
  assert.equal(cleared.reason, "native_unobserved");
});

test("A-to-B-to-A route epochs reject a stale first-A response and read the new-A response", async () => {
  const page = harness();
  const staleA = page.openNativeXhr();
  page.pageWindow.location = new URL("https://www.bilibili.com/video/BV1NEXT00002?p=1");
  page.dispatch({ source: "bilayer-bridge", type: "clear-bilibili-player-observations",
    routeTransition: true, preserveContextKey: "bilibili:BV1NEXT00002:p:1" });
  page.pageWindow.location = new URL("https://www.bilibili.com/video/BV1TEST00001?p=1");
  page.dispatch({ source: "bilayer-bridge", type: "clear-bilibili-player-observations",
    routeTransition: true, preserveContextKey: "bilibili:BV1TEST00001:p:1" });

  staleA.complete(playerPayload({ id: "stale-a" }));
  await tick();
  page.dispatch(readRequest("bili-stale-rejected"));
  page.advance(7500);
  assert.equal(page.messages.find(({ data }) => data.requestId === "bili-stale-rejected").data.reason, "native_unobserved");

  page.dispatch(readRequest("bili-fresh-a-1234"));
  const freshA = page.openNativeXhr();
  freshA.complete(playerPayload({ id: "fresh-a" }));
  await tick();
  const result = page.messages.find(({ data }) => data.requestId === "bili-fresh-a-1234");
  assert.equal(result.data.player.subtitles[0].id_str, "fresh-a");
});

test("a read that never sees its native response reports native_unobserved instead of a generic failure", () => {
  const page = harness();
  page.dispatch(readRequest());
  assert.equal(page.messages.some(({ data }) => data.requestId === "bili-request-1234"), false,
    "the bridge waits for the page's own native response instead of issuing a request");
  page.advance(7500);
  const result = page.messages.find(({ data }) => data.requestId === "bili-request-1234");
  assert.equal(result.data.ok, false);
  assert.equal(result.data.reason, "native_unobserved",
    "the bridge is installed but the player's native response was never observed");
});

test("native Player_Subtitle_Change only notifies the content world, it does not invent a track", async () => {
  const page = harness();
  const handlers = new Map();
  page.pageWindow.nano = { EventType: { Player_Subtitle_Change: "Player_Subtitle_Change" } };
  page.pageWindow.player = {
    on(eventType, handler) {
      handlers.set(eventType, handler);
    }
  };

  // 事件绑定发生在首条同 route/CID 原生响应之后（此时播放器对象必然已就绪）。
  page.openNativeXhr().complete(playerPayload());
  await tick();
  assert.deepEqual([...handlers.keys()], ["Player_Subtitle_Change"]);
  const state = page.messages.find(({ data }) => data.type === "bilibili-native-subtitle-event-state");
  assert.deepEqual(JSON.parse(JSON.stringify(state.data)), {
    source: "bilayer-bridge", type: "bilibili-native-subtitle-event-state", bound: true, unavailable: false
  });

  handlers.get("Player_Subtitle_Change")();
  const change = page.messages.find(({ data }) => data.type === "bilibili-native-subtitle-change");
  assert.equal(change.data.contextKey, "bilibili:BV1TEST00001:p:1");
  assert.equal(Number.isSafeInteger(change.data.observationId), true);
  assert.equal(Object.hasOwn(change.data, "track"), false);
  assert.equal(Object.hasOwn(change.data, "data-lan"), false);
});

test("a page without the native player API reports the event subscription as unavailable", async () => {
  const page = harness();
  page.openNativeXhr().complete(playerPayload());
  await tick();
  const state = page.messages.find(({ data }) => data.type === "bilibili-native-subtitle-event-state");
  assert.deepEqual(JSON.parse(JSON.stringify(state.data)), {
    source: "bilayer-bridge", type: "bilibili-native-subtitle-event-state", bound: false, unavailable: true
  }, "a missing nano.EventType is reported, never replaced with a guessed event name");
});

test("a native response without bvid/aid in its query is still observed for the matching CID", async () => {
  const page = harness();
  page.dispatch(readRequest());
  page.openNativeXhr({ signed: false }).complete(playerPayload());
  await tick();
  const result = page.messages.find(({ data }) => data.requestId === "bili-request-1234");
  assert.equal(result.data.ok, true,
    "identity is re-verified by the background pagelist chain, so the bridge does not need the query string");
  assert.equal(result.data.player.subtitles[0].id_str, "101");
});

test("a prefetched response for another P never settles the current read", async () => {
  const page = harness();
  page.dispatch(readRequest("bili-request-1234", 99887767));
  const other = page.openNativeXhr({ cid: 11223344 });
  other.complete(playerPayload({ cid: 11223344, id: "999" }));
  await tick();
  assert.equal(page.messages.some(({ data }) => data.requestId === "bili-request-1234"), false,
    "a different CID is not this context's playback response");
  page.openNativeXhr({ cid: 99887767 }).complete(playerPayload({ id: "101" }));
  await tick();
  const result = page.messages.find(({ data }) => data.requestId === "bili-request-1234");
  assert.equal(result.data.player.subtitles[0].id_str, "101");
});

test("a slow older request cannot overwrite the newer snapshot for the same route and CID", async () => {
  const page = harness();
  // 两个并发原生请求：较早发起的那个晚完成，并且内容更差（错误码或旧轨道）。
  const older = page.openNativeXhr();
  const newer = page.openNativeXhr();
  const stale = { code: 0, data: { ...playerPayload({ id: "stale" }).data } };
  newer.complete({ code: 0, data: { ...playerPayload({ id: "fresh" }).data } });
  await tick();
  older.complete(stale);
  await tick();

  page.dispatch(readRequest("bili-after-1234"));
  await tick();
  const result = page.messages.find(({ data }) => data.requestId === "bili-after-1234");
  assert.equal(result.data.player.subtitles[0].id_str, "fresh",
    "the newest observed request stays authoritative regardless of completion order");
});

test("an older failed response never replaces the newer successful snapshot", async () => {
  const page = harness();
  const older = page.openNativeXhr();
  const newer = page.openNativeXhr();
  newer.complete(playerPayload({ id: "fresh" }));
  await tick();
  older.complete({ code: -404, message: "late failure" });
  await tick();

  page.dispatch(readRequest("bili-after-failure"));
  await tick();
  const result = page.messages.find(({ data }) => data.requestId === "bili-after-failure");
  assert.equal(result.data.ok, true);
  assert.equal(result.data.player.subtitles[0].id_str, "fresh");
});

test("native subtitle events unbind from the old player and rebind on a new one", async () => {
  const page = harness();
  const firstHandlers = new Map();
  const firstOffCalls = [];
  page.pageWindow.nano = { EventType: { Player_Subtitle_Change: "Player_Subtitle_Change" } };
  page.pageWindow.player = {
    on(eventType, handler) { firstHandlers.set(eventType, handler); },
    off(eventType, handler) { firstOffCalls.push([eventType, handler]); }
  };

  page.openNativeXhr().complete(playerPayload());
  await tick();
  assert.equal(firstHandlers.size, 1);

  // 换片：新播放器实例从未注册过，必须重新绑定；旧实例必须先解绑。
  const nextHandlers = new Map();
  const nextOffCalls = [];
  page.pageWindow.player = {
    on(eventType, handler) { nextHandlers.set(eventType, handler); },
    off(eventType, handler) { nextOffCalls.push([eventType, handler]); }
  };
  page.pageWindow.location = new URL("https://www.bilibili.com/video/BV1NEXT00002?p=1");
  page.dispatch({ source: "bilayer-bridge", type: "clear-bilibili-player-observations" });
  assert.equal(firstOffCalls.length, 1, "the stale player handler is removed, not leaked");
  assert.equal(firstOffCalls[0][1], firstHandlers.get("Player_Subtitle_Change"));

  page.openNativeXhr({ bvid: "BV1NEXT00002", cid: 88990011 }).complete(
    playerPayload({ bvid: "BV1NEXT00002", cid: 88990011 }));
  await tick();
  assert.equal(nextHandlers.size, 1, "the new player is subscribed after the route change");

  const boundState = page.messages.filter(({ data }) => data.type === "bilibili-native-subtitle-event-state").at(-1);
  assert.equal(boundState.data.bound, true);
  assert.equal(boundState.data.unavailable, false);
});

test("a player that appears only later re-binds on the next native response", async () => {
  const page = harness();
  page.openNativeXhr().complete(playerPayload());
  await tick();
  const unavailable = page.messages.filter(({ data }) => data.type === "bilibili-native-subtitle-event-state").at(-1);
  assert.equal(unavailable.data.unavailable, true, "no player API yet: reported, never guessed");

  const handlers = new Map();
  page.pageWindow.nano = { EventType: { Player_Subtitle_Change: "Player_Subtitle_Change" } };
  page.pageWindow.player = { on(eventType, handler) { handlers.set(eventType, handler); } };
  page.openNativeXhr().complete(playerPayload());
  await tick();
  assert.equal(handlers.size, 1, "the next native response retries binding on the now-present player");
  const bound = page.messages.filter(({ data }) => data.type === "bilibili-native-subtitle-event-state").at(-1);
  assert.equal(bound.data.bound, true);
  assert.equal(bound.data.unavailable, false, "the stale unavailable verdict is cleared once binding succeeds");
});


test("the passive bridge is injected once at construction and a failure releases the gate", async () => {
  const injectCalls = [];
  const observers = [];
  class FakeMutationObserver {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe() {}
    disconnect() {}
  }
  const pageWindow = {
    location: {
      href: "https://www.bilibili.com/video/BV1TEST00001?p=1",
      hostname: "www.bilibili.com",
      origin: "https://www.bilibili.com"
    },
    addEventListener() {},
    removeEventListener() {},
    postMessage() {},
    MutationObserver: FakeMutationObserver
  };
  pageWindow.top = pageWindow;
  const pageDocument = {
    documentElement: null,
    head: null,
    querySelector: () => null,
    addEventListener() {},
    removeEventListener() {}
  };
  const runtime = { runtime: { id: "extension-id", onMessage: { addListener() {}, removeListener() {} } } };
  const { modules } = adapterGraph.run({
    document: pageDocument, window: pageWindow,
    __injectScriptCalls: injectCalls, __injectScriptFailures: 1
  });
  const adapter = modules.adapter.createBilibiliAdapter({
    runtime, registry: modules.registry, pageWindow, pageDocument
  });
  assert.equal(injectCalls.length, 0, "injection waits for a document root");
  pageDocument.documentElement = { append() {} };
  for (const observer of observers) observer.callback();
  assert.equal(injectCalls.length >= 1, true, "the root appearing lets the pending injection run");
  assert.equal(injectCalls.every((call) => call.path === "/bilibili-page-bridge.js"), true);
  assert.equal(await adapter.injectBridge(), false, "the attempt failed because the stub throws once");
  await Promise.resolve();
  assert.equal(await adapter.injectBridge(), true,
    "a failed injection released the cached promise so the retry succeeds");
  const settledCalls = injectCalls.length;
  for (const observer of observers) observer.callback();
  assert.equal(injectCalls.length, settledCalls, "a settled injection never appends the bridge twice");
  adapter.dispose();
});

test("page-player requests accept only the exact extension runtime and drop stale or unsafe response fields", async () => {
  const listeners = new Map();
  const runtimeListeners = [];
  const posted = [];
  const pageWindow = {
    location: {
      href: "https://www.bilibili.com/video/BV1TEST00001?p=1",
      origin: "https://www.bilibili.com",
      hostname: "www.bilibili.com"
    },
    addEventListener(type, listener) { listeners.set(type, listener); },
    removeEventListener(type, listener) { if (listeners.get(type) === listener) listeners.delete(type); },
    postMessage(message) { posted.push(message); },
    MutationObserver: class { observe() {} disconnect() {} }
  };
  pageWindow.top = pageWindow;
  const runtime = {
    runtime: {
      id: "extension-id",
      onMessage: {
        addListener(listener) { runtimeListeners.push(listener); },
        removeListener() {}
      }
    }
  };
  const pageDocument = {
    documentElement: {},
    head: {},
    querySelector: () => null,
    createElement: () => ({ remove() {} }),
    addEventListener() {},
    removeEventListener() {}
  };
  const { modules } = adapterGraph.run({
    document: pageDocument, window: pageWindow,
    __injectScriptCalls: [], __injectScriptFailures: 0
  });
  const adapter = modules.adapter.createBilibiliAdapter({
    runtime, registry: modules.registry, pageWindow, pageDocument
  });
  const requestListener = runtimeListeners.at(-1);
  const request = {
    type: "BILAYER_READ_BILIBILI_PLAYER_V2",
    requestId: "bili-request-1234",
    contextKey: "bilibili:BV1TEST00001:p:1",
    cid: 99887766
  };
  assert.equal(requestListener(request, { id: "webpage-script" },
    () => assert.fail("forged page sender got a response")), false);

  let firstResponse;
  assert.equal(requestListener(request, { id: "extension-id" }, (value) => { firstResponse = value; }), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(posted.at(-1).type, "read-bilibili-player-v2");
  assert.equal(posted.at(-1).cid, 99887766);
  assert.equal(posted.at(-1).origin, undefined, "the bridge only sees the fixed message shape");

  listeners.get("message")({
    source: pageWindow,
    origin: pageWindow.location.origin,
    data: {
      source: "bilayer-bridge",
      type: "bilibili-player-v2-result",
      requestId: request.requestId,
      contextKey: request.contextKey,
      ok: true,
      status: 200,
      apiCode: 0,
      player: {
        bvid: "BV1TEST00001",
        aid: 123,
        cid: 99887766,
        needLogin: false,
        reportedTrackCount: 2,
        trackListComplete: true,
        account: "ignored",
        subtitles: [
          {
            id: 101,
            id_str: "101",
            lan: "zh-CN",
            lan_doc: "中文",
            type: 0,
            ai_type: 0,
            subtitle_url: "https://aisubtitle.hdslb.com/bfs/subtitle/synthetic.json?sig=redacted"
          },
          {
            id: 102,
            lan: "zh-CN",
            lan_doc: "伪造 URL",
            type: 1,
            ai_type: 1,
            subtitle_url: "https://evil.example/signed"
          }
        ]
      }
    }
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(firstResponse.ok, true);
  assert.equal(firstResponse.requestId, request.requestId);
  assert.equal(firstResponse.player.reportedTrackCount, 2);
  assert.equal(firstResponse.player.subtitles.length, 1, "a non-allowlisted subtitle host is dropped");
  assert.equal(firstResponse.player.subtitles[0].subtitle_url,
    "https://aisubtitle.hdslb.com/bfs/subtitle/synthetic.json?sig=redacted");
  assert.equal(firstResponse.player.account, undefined);

  pageWindow.location.href = "https://www.bilibili.com/video/BV1TEST00001?p=2";
  let staleResponse;
  const next = {
    ...request,
    requestId: "bili-request-5678",
    contextKey: "bilibili:BV1TEST00001:p:2",
    cid: 99887767
  };
  requestListener(next, { id: "extension-id" }, (value) => { staleResponse = value; });
  await new Promise((resolve) => setImmediate(resolve));
  pageWindow.location.href = "https://www.bilibili.com/video/BV1TEST00001?p=1";
  listeners.get("message")({
    source: pageWindow,
    origin: pageWindow.location.origin,
    data: {
      source: "bilayer-bridge",
      type: "bilibili-player-v2-result",
      requestId: next.requestId,
      contextKey: next.contextKey,
      ok: true,
      status: 200,
      apiCode: 0,
      player: { bvid: "BV1TEST00001", aid: 123, cid: 99887767, needLogin: false, subtitles: [] }
    }
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(staleResponse.reason, "page_changed",
    "a response for another P cannot settle the current read");
  adapter.dispose();
});

test("a part observation delivered after a URL rewrite wakes the current route and rejects other videos", () => {
  const pageWindow = {
    location: new URL("https://www.bilibili.com/video/BV1TEST00001?p=1"),
    top: null,
    addEventListener() {},
    removeEventListener() {},
    postMessage() {}
  };
  pageWindow.top = pageWindow;
  let receive;
  pageWindow.addEventListener = (_type, listener) => { receive = listener; };
  const requests = [];
  const callbacks = [];
  const runtime = {
    runtime: {
      id: "extension-id",
      sendMessage(message, callback) {
        requests.push(message);
        callbacks.push(callback);
      }
    }
  };
  const pageDocument = adapterDocument();
  const { modules } = adapterGraph.run({
    document: pageDocument, window: pageWindow,
    __injectScriptCalls: [], __injectScriptFailures: 0
  });
  const adapter = modules.adapter.createBilibiliAdapter({
    runtime, registry: modules.registry, pageWindow, pageDocument
  });
  const notify = (videoId, cid, observationId) => receive({
    source: pageWindow, origin: pageWindow.location.origin,
    data: { source: "bilayer-bridge", type: "bilibili-player-v2-observed", videoId, cid, observationId }
  });
  try {
    pageWindow.location = new URL("https://www.bilibili.com/video/BV1TEST00001?p=2");
    notify("BV1NEXT00002", 99887768, 1);
    notify("BV1TEST00001", 0, 2);
    assert.equal(requests.length, 0);
    notify("BV1TEST00001", 99887768, 3);
    assert.equal(requests.length, 1, "a queued notification from p1 must wake p2");
    assert.equal(requests[0].contextKey, "bilibili:BV1TEST00001:p:2");
    adapter.mediaContext();
    callbacks[0]({ ok: false });
    notify("BV1TEST00001", 99887768, 3);
    assert.equal(requests.length, 1, "duplicate observation cannot repeat the read");
    pageWindow.location = new URL("https://www.bilibili.com/video/BV1TEST00001?p=1");
    adapter.mediaContext();
    assert.equal(requests.length, 2, "route discovery starts a read even without a queued notification");
    assert.equal(requests[1].contextKey, "bilibili:BV1TEST00001:p:1");
    adapter.mediaContext();
    assert.equal(requests.length, 2, "the same route cannot repeatedly queue forced reads");
  } finally {
    adapter.dispose();
  }
});

test("non-target fetch and XHR requests short-circuit before reading bodies or parsing JSON", async () => {
  let fetchClones = 0;
  let fetchReads = 0;
  const nonTargetResponse = {
    ok: true,
    status: 200,
    clone() {
      fetchClones += 1;
      return this;
    },
    async text() {
      fetchReads += 1;
      return JSON.stringify(playerPayload());
    }
  };
  const page = harness({ fetchImpl: async () => nonTargetResponse });

  const returned = await page.pageWindow.fetch("https://api.bilibili.com/x/web-interface/nav?cid=99887767");
  await page.pageWindow.fetch("https://api.bilibili.com/x/player/wbi/v2?aid=123&cid=99887767", { method: "POST" });
  await tick();
  assert.equal(returned, nonTargetResponse, "non-target fetch preserves response identity");
  assert.equal(fetchClones, 0, "non-target fetch must never clone response");
  assert.equal(fetchReads, 0, "non-target fetch must never read response body");

  let xhrTextReads = 0;
  const xhr = new page.pageWindow.XMLHttpRequest();
  Object.defineProperty(xhr, "responseText", {
    get() {
      xhrTextReads += 1;
      return JSON.stringify(playerPayload());
    },
    set() {}
  });
  xhr.open("GET", "https://api.bilibili.com/x/web-interface/view?bvid=BV1TEST00001");
  xhr.send();
  xhr.status = 200;
  for (const callback of xhr.listeners.get("load") ?? []) callback.call(xhr);
  await tick();
  assert.equal(xhrTextReads, 0, "non-target XHR must never read responseText");
  assert.equal(page.messages.length, 0);
});
