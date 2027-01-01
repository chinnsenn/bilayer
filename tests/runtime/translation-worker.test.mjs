import { test } from "vitest";
import assert from "node:assert/strict";
import { createIndexedDBHarness } from "./helpers/indexeddb-harness.mjs";
import {
  parameterKey,
  sender,
  message,
  BILIBILI_CONTEXT_P1,
  BILIBILI_CONTEXT_P2,
  BILIBILI_MEDIA_P1,
  BILIBILI_MEDIA_P2,
  bilibiliPageUrl,
  createBilibiliFetcher,
  bilibiliSender,
  testProvider,
  providerResponse,
  createWorker,
  blockStream,
  plain,
} from "./helpers/translationWorkerHarness.mjs";
test("429 responses return bounded Retry-After seconds, HTTP dates, and defaults", async () => {
  const cases = [
    [{ "Retry-After": "7" }, (wait) => wait >= 6900 && wait <= 7500],
    [{ "Retry-After": "9999" }, (wait) => wait >= 119900 && wait <= 120600],
    [{}, (wait) => wait >= 29900 && wait <= 30600],
    [{ "Retry-After": new Date(Date.now() + 7000).toUTCString() }, (wait) => wait >= 5000 && wait <= 120000],
  ];
  for (const [headers, matches] of cases) {
    const worker = createWorker(async () => new Response("busy", { status: 429, headers }));
    const port = worker.connectBlock();
    const startedAt = Date.now();
    port.open();
    for (let attempt = 0; attempt < 400 && !port.messages.some((value) => value?.type === "block.failed"); attempt++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    const failure = port.messages.find((value) => value?.type === "block.failed");
    assert.equal(failure.classification, "rate_limit");
    assert.equal(matches(failure.retryAt - startedAt), true, JSON.stringify({ headers, retryAt: failure.retryAt, startedAt }));
  }
});

test("worker broadcasts only committed metadata and notification failure preserves translation", async () => {
  const worker = createWorker(
    async () => blockStream(["0\t你好"]),
    {},
    true,
    {},
    {},
    { broadcastThrows: true },
  );
  await worker.asSettings({ type: "BILAYER_SET_RAW_DIAGNOSTICS", enabled: true });
  const port = worker.connectBlock();
  port.open();
  for (let attempt = 0; attempt < 400 && !port.messages.some((value) => value?.type === "block.completed"); attempt++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(port.accepted().length, 1);
  // 广播失败不影响提交：块记录仍然落盘并只广播版本与编号。
  const diagnosticBroadcasts = worker.broadcasts.filter((entry) => entry.change.type === "BILAYER_DIAGNOSTICS_CHANGED");
  assert.deepEqual(diagnosticBroadcasts.map((entry) => entry.change.kind), ["start", "finish"]);
  assert.deepEqual(Object.keys(diagnosticBroadcasts[0].change).sort(), ["changedIds", "generation", "kind", "type", "version"]);
  const status = await worker.asSettings({ type: "BILAYER_QUERY_RAW_DIAGNOSTICS", view: "status" });
  assert.equal(status.counts.normal, 1);
  const loaded = await worker.asSettings({
    type: "BILAYER_QUERY_RAW_DIAGNOSTICS",
    view: "summaries",
    ids: [1],
    filter: "normal",
  });
  assert.equal(loaded.matched[0].state, "normal");
  assert.equal("request" in loaded.matched[0], false);
  assert.equal((await worker({ type: "BILAYER_QUERY_RAW_DIAGNOSTICS", view: "status" }, sender)).errorCode, "configuration");
  await worker.asSettings({ type: "BILAYER_CLEAR_RAW_DIAGNOSTICS" });
  assert.equal(worker.broadcasts.at(-1).change.kind, "clear");
  assert.equal(worker.broadcasts.at(-1).rows.length, 0);
});

test("daily translation usage counts dispatched calls, inserted cues and cache reads with request recording off", async () => {
  const fetcher = async () => new Response([
    `data: ${JSON.stringify({ choices: [{ delta: { content: "0\t你好\n" } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 } })}\n\n`,
    "data: [DONE]\n\n",
  ].join(""), { headers: { "Content-Type": "text/event-stream" } });
  const worker = createWorker(fetcher);
  const stopped = await worker.asSettings({ type: "BILAYER_SET_RAW_DIAGNOSTICS", enabled: false });
  assert.equal(stopped.ok, true);
  assert.equal(stopped.persisted, true);
  const port = worker.connectBlock();
  port.open();
  for (let attempt = 0; attempt < 400 && !port.messages.some((value) => value?.type === "block.completed"); attempt++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(port.accepted().length, 1);
  const history = await worker.asSettings({ type: "BILAYER_QUERY_RAW_DIAGNOSTICS", filter: "all" });
  assert.equal(history.records.length, 1, "safe history is retained when raw capture is off");
  const request = await worker.asSettings({ type: "BILAYER_GET_RAW_DIAGNOSTIC", id: history.records[0].id, generation: history.generation });
  assert.equal(request.record.request?.body, undefined);
  assert.equal(request.record.response?.block, undefined);
  const cacheIdentity = { providerId: "openai", model: "gpt-4o-mini", modelParametersKey: parameterKey({}) };
  const readCache = { type: "BILAYER_READ_TRANSLATION_CUES", mediaId: "netflix:42", contextKey: "netflix:42",
    sourceTrackKey: "en", sourceVersion: "a".repeat(64), sourceLanguage: "en", targetLanguage: "zh-Hans", cacheIdentity };
  const cached = await worker(readCache, sender);
  assert.equal(cached.ok, true);
  assert.deepEqual(plain(cached.rows), [{ id: "0", text: "你好" }]);
  const usage = await worker.asSettings({ type: "BILAYER_GET_DAILY_USAGE" });
  assert.equal(usage.ok, true);
  assert.deepEqual(usage.rows.map(({ providerId, providerName, model, upstreamCalls, translatedCues, cacheHits, reportedCalls,
    inputTokens, outputTokens, totalTokens }) => ({ providerId, providerName, model, upstreamCalls, translatedCues, cacheHits, reportedCalls,
    inputTokens, outputTokens, totalTokens })), [{ providerId: "openai", providerName: "OpenAI 官方", model: "gpt-4o-mini",
    upstreamCalls: 1, translatedCues: 1, cacheHits: 1, reportedCalls: 1, inputTokens: 12, outputTokens: 3, totalTokens: 15 }]);

  const clearUsage = { type: "BILAYER_CLEAR_DAILY_USAGE" };
  assert.equal((await worker(clearUsage, sender)).errorCode, "configuration");
  assert.equal((await worker.asSettings({ type: "BILAYER_GET_DAILY_USAGE" })).rows.length, 1);
  assert.equal((await worker.asSettings(clearUsage)).ok, true);
  assert.equal((await worker.asSettings({ type: "BILAYER_GET_DAILY_USAGE" })).rows.length, 0);
  assert.deepEqual(plain((await worker(readCache, sender)).rows), [{ id: "0", text: "你好" }]);
});

test("runtime routing preserves unknown-message silence and synchronous cancellation", () => {
  const worker = createWorker(
    () => {
      throw new Error("must not fetch");
    },
    {},
    true,
    {},
    {
      get() {
        throw new Error("must not load storage during registration");
      },
    },
  );
  for (const request of [null, "BILAYER_REMOVED_MESSAGE", {}, { type: "UNKNOWN" }]) {
    let responded = false;
    assert.equal(
      worker.dispatch(request, sender, () => {
        responded = true;
      }),
      false,
    );
    assert.equal(responded, false);
  }
  let response;
  assert.equal(
    worker.dispatch({ type: "BILAYER_CANCEL_JA_ANNOTATION" }, sender, (value) => {
      response = value;
    }),
    false,
  );
  assert.equal(response.ok, false);
  assert.equal(response.errorCode, "configuration");
  assert.equal(
    worker.dispatch({ type: "BILAYER_QUERY_RAW_DIAGNOSTICS" }, sender, (value) => {
      response = value;
    }),
    true,
  );
  assert.equal(response.errorCode, "configuration");
});

test("cache management remains available when diagnostic preference storage fails", async () => {
  let diagnosticReads = 0;
  const worker = createWorker(
    () => {
      throw new Error("must not fetch");
    },
    {},
    true,
    {},
    {
      get(defaults, _callback, _store, fallback) {
        if (Array.isArray(defaults) && defaults.includes("__raw_capture_enabled__")) {
          diagnosticReads += 1;
          throw new Error("diagnostic preferences unavailable");
        }
        fallback();
      },
    },
  );
  const diagnostic = await worker.asSettings({ type: "BILAYER_QUERY_RAW_DIAGNOSTICS" });
  assert.equal(diagnostic.errorCode, "storage_unavailable");
  const stats = await worker.asSettings({ type: "BILAYER_GET_TRANSLATION_CACHE_STATS" });
  assert.equal(stats.ok, true);
  const cleared = await worker.asSettings({ type: "BILAYER_CLEAR_TRANSLATION_CACHE" });
  assert.equal(cleared.ok, true);
  assert.equal(diagnosticReads, 1);
});

test("selected subtitle text is sent only to fixed OpenAI host and the key never returns", async () => {
  let request;
  const worker = createWorker(async (url, options) => {
    request = { url, options };
    return blockStream(["0\t你好"]);
  });
  const port = worker.connectBlock();
  port.open();
  for (let attempt = 0; attempt < 400 && !port.messages.some((value) => value?.type === "block.completed"); attempt++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(request.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(request.options.headers.authorization, "Bearer private-key");
  assert.equal(request.options.credentials, "omit");
  assert.equal(request.options.redirect, "error");
  const body = JSON.parse(request.options.body);
  assert.equal(body.messages[1].content.includes("www.netflix.com/watch"), false);
  assert.equal(JSON.stringify(port.messages).includes("private-key"), false);
  assert.deepEqual(structuredClone(port.accepted().map(({ id, text }) => ({ id, text }))), [{ id: "0", text: "你好" }]);
});

test("non-Netflix senders and duplicate subtitle IDs cannot spend the key", async () => {
  let calls = 0;
  const worker = createWorker(async () => {
    calls++;
    throw new Error("should not reach network");
  });
  const forged = worker.connectBlock({ id: "extension-id", frameId: 0, tab: { id: 7403, url: "https://evil.example/watch/42" } });
  assert.deepEqual(plain(forged.open()), { ok: false, reason: "content_sender" });
  assert.equal(forged.disconnected, true, "非受支持站点开块立即拒绝");
  const duplicate = worker.connectBlock();
  duplicate.open({ items: [{ id: "0", text: "Hello" }, { id: "0", text: "Hello" }], expectedIds: ["0", "0"] });
  for (let attempt = 0; attempt < 400 && !duplicate.disconnected; attempt++) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(duplicate.messages.some((value) => value?.type === "block.failed" && value.reason === "invalid_block"));
  assert.equal(calls, 0);
});

test("a subframe block message is rejected before any provider request or cache write", async () => {
  let calls = 0;
  const worker = createWorker(async () => {
    calls++;
    return blockStream(["0\t你好"]);
  });
  // id、tab、URL 全部合法，只有 frameId=3：块消息信任边界是唯一防线。
  const subframe = worker.connectBlock({ id: "extension-id", frameId: 3, tab: { id: 7404, url: "https://www.netflix.com/watch/42" } });
  assert.deepEqual(plain(subframe.open()), { ok: false, reason: "frame" });
  assert.equal(subframe.disconnected, true, "非顶层 frame 的块消息必须立即拒绝");
  for (let attempt = 0; attempt < 50; attempt++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 0, "断开后不得发起任何 provider 请求");
  const snapshot = worker.idbSnapshot() ?? {};
  assert.equal((snapshot.cues ?? []).length, 0, "断开后不得写入任何 cue 缓存");
  assert.equal((snapshot.diagnosticSummaries ?? []).length, 1, "信任边界拒绝仍保留块诊断");
  assert.equal(snapshot.diagnosticSummaries[0].task, "translation");
  assert.deepEqual(subframe.messages, [], "断开后不再回任何消息");
});

test("subtitle download requires the real Netflix sender and rejects redirect escape", async () => {
  const calls = [];
  const worker = createWorker(async (url, options) => {
    calls.push({ url, options });
    if (options.redirect === "error") throw new Error("redirect blocked");
    return new Response("caption", { status: 200 });
  });
  const url = "https://assets.nflxvideo.net/text.vtt";
  const child = await worker({ type: "BILAYER_FETCH_SUBTITLE", url }, { ...sender, frameId: 1 });
  assert.equal(child.ok, false);
  const rejected = await worker({ type: "BILAYER_FETCH_SUBTITLE", url: "https://evil.example/payload" });
  assert.equal(rejected.ok, false);
  assert.equal(calls.length, 0, "untrusted URL must be rejected before fetch");

  const redirected = await worker({ type: "BILAYER_FETCH_SUBTITLE", url });
  assert.equal(redirected.ok, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.redirect, "error", "background must refuse all redirect hops");
  assert.equal(calls[0].options.credentials, "omit");
  const forgedSender = await worker(
    { type: "BILAYER_FETCH_SUBTITLE", url },
    { id: "extension-id", tab: { url: "https://evil.example/watch/42" } },
  );
  assert.equal(forgedSender.ok, false);
  assert.equal(calls.length, 1);
});

const youtubePage = "https://www.youtube.com/watch?v=abcdefgh";
const youtubeBodyRequest = { type: "BILAYER_FETCH_SUBTITLE", url: "https://www.youtube.com/api/timedtext?v=abcdefgh" };
const bilibiliBodyRequest = {
  type: "BILAYER_FETCH_BILIBILI_SUBTITLE",
  contextKey: BILIBILI_CONTEXT_P1,
  mediaId: BILIBILI_MEDIA_P1,
  trackKey: "bilibili:101:en:u-u",
};

test("YouTube timedtext reads are bound to the sender tab's current video and reject redirects", async () => {
  const calls = [];
  const worker = createWorker(async (url, options) => {
    calls.push({ url, options });
    return new Response('{"events":[]}', { status: 200, headers: { "content-type": "application/json" } });
  });
  const currentSender = { id: "extension-id", frameId: 0, url: youtubePage, tab: { id: 7403, url: youtubePage } };
  const currentTrackUrl = `${youtubeBodyRequest.url}&lang=en&sig=synthetic`;

  const fetched = await worker({ type: "BILAYER_FETCH_SUBTITLE", url: currentTrackUrl }, currentSender);
  assert.equal(fetched.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.credentials, "omit");
  assert.equal(calls[0].options.redirect, "error");

  for (const url of [
    "https://www.youtube.com/api/timedtext?v=ijklmnop",
    "https://www.youtube.com/api/player?videoId=abcdefgh",
    "https://youtube.com/api/timedtext?v=abcdefgh",
  ]) {
    assert.equal((await worker({ type: "BILAYER_FETCH_SUBTITLE", url }, currentSender)).ok, false, url);
  }
  assert.equal(
    (
      await worker(
        { type: "BILAYER_FETCH_SUBTITLE", url: currentTrackUrl },
        {
          ...currentSender,
          url: "https://www.youtube.com/watch?v=ijklmnop",
          tab: { id: 7403, url: "https://www.youtube.com/watch?v=ijklmnop" },
        },
      )
    ).ok,
    false,
    "an old track URL cannot be fetched after SPA navigation",
  );
  assert.equal(
    (
      await worker(
        { type: "BILAYER_FETCH_SUBTITLE", url: currentTrackUrl },
        {
          ...currentSender,
          url: "https://www.youtube.com/shorts/abcdefgh",
          tab: { id: 7403, url: "https://www.youtube.com/shorts/abcdefgh" },
        },
      )
    ).ok,
    false,
    "unsupported page routes cannot use the timedtext bridge",
  );
  assert.equal(calls.length, 1, "every rejected request is stopped before fetch");

  const redirectWorker = createWorker(async (_url, options) => {
    assert.equal(options.redirect, "error");
    throw new Error("redirect blocked");
  });
  assert.equal((await redirectWorker({ type: "BILAYER_FETCH_SUBTITLE", url: currentTrackUrl }, currentSender)).ok, false);
});

test.each([
  ["YouTube", youtubePage, "https://www.youtube.com/watch?v=ijklmnop", youtubeBodyRequest],
  ["Bilibili", bilibiliPageUrl(1), bilibiliPageUrl(2), bilibiliBodyRequest],
])("%s subtitle reads authorize the real sender before touching the page or network", async (_name, url, nextUrl, request) => {
  const origin = new URL(url).origin;
  const withoutFrame = { id: "extension-id", url, origin, tab: { id: 7401, url } };
  const top = { ...withoutFrame, frameId: 0 };
  const site = createBilibiliFetcher({ subtitle: "subtitle-available.json" });
  const network = [];
  let live = { url };
  let reads = 0;
  let navigateOnBody = false;
  const fetcher = async (input, options) => {
    const target = new URL(input);
    network.push(target.pathname);
    if (navigateOnBody && target.pathname !== "/x/player/pagelist") live = { url: nextUrl };
    return target.hostname === "www.youtube.com" ? new Response("subtitle body") : site.fetcher(input, options);
  };
  fetcher.readBilibiliPage = site.fetcher.readBilibiliPage;
  const worker = createWorker(fetcher, {}, true, {}, {}, {
    getTab() { reads++; return live; },
  });

  for (const source of [top, withoutFrame]) {
    const response = await worker(request, source);
    assert.equal(response.ok, true, JSON.stringify(response));
    assert.match(response.text, /subtitle body|Synthetic line one/);
  }
  assert.equal(network.filter((path) => path !== "/x/player/pagelist").length, 2);
  for (const { options } of worker.tabCalls.sendMessage) assert.equal(options.frameId, 0);
  network.length = 0;
  worker.tabCalls.sendMessage.length = 0;
  reads = 0;

  for (const source of [
    { ...top, frameId: 1 },
    { ...top, frameId: 7 },
    { ...top, id: "other-extension" },
    { ...top, url: "https://unexpected.example/watch" },
    { ...top, url: nextUrl },
    { ...withoutFrame, origin: "null" },
    { ...withoutFrame, url: "https://unexpected.example/watch" },
    { ...top, tab: { ...top.tab, id: -1 } },
    { ...top, tab: { ...top.tab, pendingUrl: nextUrl } },
  ]) {
    const response = await worker(request, source);
    assert.equal(response.ok, false, JSON.stringify(source));
    assert.equal(Object.hasOwn(response, "text"), false);
  }
  assert.deepEqual(plain(await worker(request, { ...top, tab: { ...top.tab, incognito: true } })),
    { ok: false, errorCode: "private_window" });
  assert.equal(reads, 0, "event sender rejection must precede even the live tab lookup");

  for (const tab of [{ url: nextUrl }, { url, pendingUrl: nextUrl }, { url, incognito: true }, {}]) {
    live = tab;
    assert.equal((await worker(request, top)).ok, false, JSON.stringify(tab));
  }
  assert.deepEqual(network, [], "denials must precede any pagelist, CDN or HTTP cache access");
  assert.deepEqual(worker.tabCalls.sendMessage, []);

  live = { url };
  navigateOnBody = true;
  const stale = await worker(request, top);
  assert.equal(stale.ok, false);
  assert.equal(stale.errorCode ?? stale.error, "context_changed");
  assert.equal(Object.hasOwn(stale, "text"), false, "a body from the previous route must not reach content");
  assert.ok(network.length > 0);
});

test("Bilibili rechecks the playback part between the player snapshot and the CDN read", async () => {
  const site = createBilibiliFetcher({ subtitle: "subtitle-available.json" });
  const from = bilibiliSender(1);
  let liveUrl = from.tab.url;
  let snapshotReceived = false;
  const readPlayer = site.fetcher.readBilibiliPage;
  site.fetcher.readBilibiliPage = (...args) => {
    snapshotReceived = true;
    return readPlayer(...args);
  };
  const worker = createWorker(site.fetcher, {}, true, {}, {}, {
    getTab() {
      const tab = { url: liveUrl };
      // 桥响应刚复核完 p=1。下一次读正文前，浏览器已经导航到 p=2。
      if (snapshotReceived) liveUrl = bilibiliPageUrl(2);
      return tab;
    },
  });
  const response = await worker(bilibiliBodyRequest, from);
  assert.deepEqual(plain(response), { ok: false, errorCode: "context_changed" });
  assert.equal(site.pageCalls.length, 1);
  assert.deepEqual(site.calls.map(({ url }) => url.pathname), ["/x/player/pagelist"]);
});

test("Bilibili background binds current bvid and p to pagelist, ignores page-claimed cid and rejects a forged sender", async () => {
  const { fetcher, calls } = createBilibiliFetcher();
  const worker = createWorker(fetcher);
  const response = await worker(
    { type: "BILAYER_GET_BILIBILI_CONTEXT", contextKey: BILIBILI_CONTEXT_P1, cid: 99887767, mediaId: BILIBILI_MEDIA_P2 },
    bilibiliSender(1),
  );
  assert.equal(response.ok, true);
  assert.equal(response.mediaId, BILIBILI_MEDIA_P1);
  assert.deepEqual(plain(response.readDiagnostic), { stage: "tracks", reason: "none", httpStatus: 200 });
  assert.equal(response.cid, 99887766, "content receives only the CID proved by the backend pagelist");
  assert.equal(Object.hasOwn(response, "subtitle"), false);
  assert.deepEqual(
    calls.map(({ url }) => url.pathname),
    ["/x/player/pagelist"],
  );
  assert.deepEqual(
    calls.map(({ options }) => [options.credentials, options.redirect]),
    [["omit", "error"]],
  );
  assert.equal(worker.tabCalls.sendMessage.length, 1);
  assert.equal(worker.tabCalls.sendMessage[0].request.cid, 99887766);
  assert.equal(worker.tabCalls.sendMessage[0].request.contextKey, BILIBILI_CONTEXT_P1);
  assert.equal(worker.tabCalls.sendMessage[0].request.type, "BILAYER_READ_BILIBILI_PLAYER_V2");

  assert.equal(
    (await worker({ type: "BILAYER_GET_BILIBILI_CONTEXT", contextKey: BILIBILI_CONTEXT_P2 }, bilibiliSender(1))).ok,
    false,
    "a claimed page 2 cannot authorize the actual page 1 tab",
  );
  assert.equal(
    (
      await worker(
        { type: "BILAYER_GET_BILIBILI_CONTEXT", contextKey: BILIBILI_CONTEXT_P1 },
        {
          id: "other-extension",
          tab: { id: 7401, url: bilibiliPageUrl(1) },
        },
      )
    ).ok,
    false,
  );
  assert.equal(calls.length, 1, "mismatched route and extension sender stop before further network access");
  assert.equal(worker.tabCalls.sendMessage.length, 1, "only the verified real tab receives a page-player request");
});

test("Bilibili authorization rereads the real tab URL after API work and recovers after worker restart", async () => {
  let startedResolve;
  const started = new Promise((resolve) => {
    startedResolve = resolve;
  });
  let releaseResolve;
  const held = new Promise((resolve) => {
    releaseResolve = resolve;
  });
  const base = createBilibiliFetcher();
  let holdFirstPageList = true;
  const fetcher = async (input, options) => {
    if (holdFirstPageList && new URL(input).pathname === "/x/player/pagelist") {
      holdFirstPageList = false;
      startedResolve();
      await held;
    }
    return base.fetcher(input, options);
  };
  const worker = createWorker(fetcher);
  const pending = worker({ type: "BILAYER_GET_BILIBILI_CONTEXT", contextKey: BILIBILI_CONTEXT_P1 }, bilibiliSender(1));
  await started;
  worker.setTabUrl(7401, bilibiliPageUrl(2));
  releaseResolve();
  assert.equal((await pending).errorCode, "context_changed");

  const { fetcher: restartFetcher, calls } = createBilibiliFetcher();
  const durableStorage = {};
  const idb = createIndexedDBHarness();
  const firstWorker = createWorker(restartFetcher, {}, true, durableStorage, {}, {}, idb);
  assert.equal(
    (await firstWorker({ type: "BILAYER_GET_BILIBILI_CONTEXT", contextKey: BILIBILI_CONTEXT_P1 }, bilibiliSender(1))).mediaId,
    BILIBILI_MEDIA_P1,
  );
  const restartedWorker = createWorker(restartFetcher, {}, true, durableStorage, {}, {}, idb);
  assert.equal(
    (await restartedWorker({ type: "BILAYER_GET_BILIBILI_CONTEXT", contextKey: BILIBILI_CONTEXT_P2 }, bilibiliSender(2))).mediaId,
    BILIBILI_MEDIA_P2,
  );
  assert.equal(
    calls.filter(({ url }) => url.pathname === "/x/player/pagelist").length,
    2,
    "a new worker independently reconstructs p-to-cid proof from pagelist",
  );
});

test("Bilibili subtitle fetch accepts no content URL, refetches its track and isolates cache by cid", async () => {
  const site = createBilibiliFetcher({ subtitle: "subtitle-available.json" });
  const store = {
    aiProviderId: testProvider.id,
    providers: [testProvider],
    aiCacheMode: "local",
    __raw_capture_enabled__: false,
  };
  let providerCalls = 0;
  const mixedFetcher = async (input, options) => {
    const url = new URL(input);
    if (url.hostname === "api.bilibili.com" || url.hostname === "aisubtitle.hdslb.com") return site.fetcher(input, options);
    providerCalls++;
    return blockStream(["0\ttranslated"]);
  };
  mixedFetcher.readBilibiliPage = site.fetcher.readBilibiliPage;
  const worker = createWorker(mixedFetcher, store, true, store);

  const subtitle = await worker(
    {
      ...bilibiliBodyRequest,
      url: "https://evil.example/steal",
    },
    bilibiliSender(1),
  );
  assert.equal(subtitle.ok, true);
  assert.match(subtitle.text, /Synthetic line one/);
  const cdnCall = site.calls.at(-1);
  assert.equal(cdnCall.url.href, "https://aisubtitle.hdslb.com/synthetic/path/subtitle.json");
  assert.deepEqual([cdnCall.options.credentials, cdnCall.options.redirect], ["omit", "error"]);
  const beforeWrongCid = site.calls.length;
  const wrongCid = await worker(
    {
      ...bilibiliBodyRequest,
      mediaId: BILIBILI_MEDIA_P2,
    },
    bilibiliSender(1),
  );
  assert.equal(wrongCid.ok, false);
  assert.equal(site.calls.length, beforeWrongCid + 1, "wrong media id rechecks pagelist but never fetches a CDN URL");
  assert.equal(
    site.calls.slice(beforeWrongCid).some(({ url }) => url.hostname === "aisubtitle.hdslb.com"),
    false,
  );

  // 分 P 身份隔离：每块只用自己的 sender 证明出的 mediaId，伪造旧分集身份花不到 provider。
  const openFor = (page, mediaId) => {
    const port = worker.connectBlock(bilibiliSender(page));
    port.open({
      contextKey: page === 1 ? BILIBILI_CONTEXT_P1 : BILIBILI_CONTEXT_P2,
      mediaId,
      sourceTrackKey: "track-en",
      items: [{ id: "0", text: `source p${page}` }],
      expectedIds: ["0"],
    });
    return port;
  };
  const settle = async (port) => {
    for (let attempt = 0; attempt < 400 && !port.disconnected; attempt++) await new Promise((resolve) => setImmediate(resolve));
    return port;
  };
  const p1 = await settle(openFor(1, BILIBILI_MEDIA_P1));
  assert.equal(p1.accepted().length, 1, JSON.stringify(p1.messages));
  const p2 = await settle(openFor(2, BILIBILI_MEDIA_P2));
  assert.equal(p2.accepted().length, 1, JSON.stringify(p2.messages));

  const providerBefore = providerCalls;
  const forged = await settle(openFor(2, BILIBILI_MEDIA_P1));
  assert.equal(forged.accepted().length, 0, "伪造旧分集 mediaId 不得消费 provider");
  assert.equal(providerCalls, providerBefore);

  const readScope = (mediaId) => ({
    type: "BILAYER_READ_TRANSLATION_CUES",
    contextKey: BILIBILI_CONTEXT_P2,
    mediaId,
    sourceTrackKey: "track-en",
    sourceVersion: "a".repeat(64),
    sourceLanguage: "en",
    targetLanguage: "zh-Hans",
    cacheIdentity: { providerId: testProvider.id, model: testProvider.model, modelParametersKey: parameterKey(testProvider) },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(await worker(readScope(BILIBILI_MEDIA_P2), bilibiliSender(2)))),
    { ok: true, rows: [{ id: "0", text: "translated" }] });
  assert.equal((await worker(readScope(BILIBILI_MEDIA_P1), bilibiliSender(2))).errorCode, "configuration");
  assert.equal((await worker({ ...readScope(BILIBILI_MEDIA_P2),
    cacheIdentity: { ...readScope(BILIBILI_MEDIA_P2).cacheIdentity, model: "obsolete-model" } }, bilibiliSender(2))).errorCode,
  "context_changed");
});

test("Bilibili body HTTP failures return only the bounded read diagnostic", async () => {
  const site = createBilibiliFetcher({ subtitle: "subtitle-available.json" });
  const fetcher = async (input, options = {}) => {
    const url = new URL(input);
    if (url.hostname === "aisubtitle.hdslb.com") return new Response("private CDN response", { status: 403 });
    return site.fetcher(input, options);
  };
  fetcher.readBilibiliPage = site.fetcher.readBilibiliPage;
  const worker = createWorker(fetcher);
  const response = await worker(
    {
      ...bilibiliBodyRequest,
      url: "https://evil.example/page-claimed-url",
    },
    bilibiliSender(1),
  );

  assert.equal(response.ok, false);
  assert.deepEqual(plain(response.readDiagnostic), {
    stage: "subtitle",
    reason: "http_error",
    httpStatus: 403,
  });
  assert.equal(JSON.stringify(response).includes("private CDN response"), false);
  assert.equal(JSON.stringify(response).includes("page-claimed-url"), false);

  const lookupFetcher = createBilibiliFetcher({ subtitle: "subtitle-available.json" });
  const lookupWorker = createWorker(lookupFetcher.fetcher);
  const missingTrack = await lookupWorker(
    {
      type: "BILAYER_FETCH_BILIBILI_SUBTITLE",
      contextKey: BILIBILI_CONTEXT_P1,
      mediaId: BILIBILI_MEDIA_P1,
      trackKey: "bilibili:999:en:u-u",
    },
    bilibiliSender(1),
  );
  assert.deepEqual(plain(missingTrack.readDiagnostic), {
    stage: "tracks",
    reason: "track_unavailable",
    httpStatus: 200,
    trackLookup: {
      source: "native-wbi",
      requestedTrackKey: "bilibili:999:en:u-u",
      availableTrackCount: 1,
      availableTrackKeys: ["bilibili:101:en:u-u"],
    },
  });
  assert.equal(JSON.stringify(missingTrack).includes("subtitle_url"), false);
});
