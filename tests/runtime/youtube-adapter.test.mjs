import { readFileSync } from "node:fs";
import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph, prepareModuleGraph } from "./helpers/esm-test-loader.mjs";

const fixture = JSON.parse(readFileSync(new URL("../../cases/youtube/captions.json", import.meta.url), "utf8"));
const MODULES = {
  registry: new URL("../../extension/src/siteRegistry.ts", import.meta.url),
  bridge: new URL("../../extension/src/page/youtube-page-bridge.ts", import.meta.url),
  selection: new URL("../../extension/src/page/youtube-selection-bridge.ts", import.meta.url),
  adapter: new URL("../../extension/src/content/youtubeAdapter.ts", import.meta.url),
  parser: new URL("../../extension/src/content/subtitleParser.ts", import.meta.url),
  tracks: new URL("../../extension/src/content/youtubeTracks.ts", import.meta.url),
  geometry: new URL("../../extension/src/content/bilibiliGeometry.ts", import.meta.url)
};
const adapterGraph = await prepareModuleGraph({ modules: MODULES });
const registry = (await loadModuleGraph({ modules: { registry: MODULES.registry } })).modules.registry;
// 主世界桥自己只依赖 window/XHR/URL；单独一张图便于每个用例安装到各自的 window。
const bridgeGraph = await prepareModuleGraph({ modules: { bridge: MODULES.bridge } });
// ASR 整理只需要纯解析器模块图，避免把站点模块的全局依赖带进用例。
const parserGraph = await prepareModuleGraph({ modules: { parser: MODULES.parser } });

test("embedded SRT metadata is removed without deleting numeric dialogue", () => {
  const { tracks } = adapterGraph.run().modules;
  const normalize = (text) => JSON.parse(JSON.stringify(tracks.normalizeYouTubeCueResponse({
    text: JSON.stringify({ events: [{ tStartMs: 46704, dDurationMs: 6806, segs: [{ utf8: text }] }] })
  }, { key: "manual", type: "manual" }, new Set())));
  for (const text of [
    "9\n00:00:46,704 --> 00:00:53,510\n起床后，我会开灯洗手洗脸。",
    "9 00:00:46,704 --> 00:00:53,510 起床后，我会开灯洗手洗脸。"
  ]) {
    assert.deepEqual(normalize(text), [{ startMs: 46704, endMs: 53510, text: "起床后，我会开灯洗手洗脸。" }]);
  }
  for (const text of ["9", "2026 年有 12 个月。", "9\n正文里的数字", "时间 00:00:46,704 --> 00:00:53,510 是示例", "9 00:99:46,704 --> 00:00:53,510 无效时间"]) {
    assert.equal(normalize(text)[0].text, text);
  }
});

function makeResponse(videoId, captions) {
  return {
    playabilityStatus: { status: "OK" },
    videoDetails: { videoId, title: "private title must not cross" },
    ...(captions === undefined ? {} : { captions })
  };
}

function makeBridge(initialUrl, initialResponse, currentResponse) {
  const listeners = new Map();
  const addListener = (type, handler) => {
    const handlers = listeners.get(type) ?? new Set();
    handlers.add(handler);
    listeners.set(type, handlers);
  };
  const posted = [];
  const player = { getPlayerResponse: () => currentResponse() };
  const pageWindow = {
    location: new URL(initialUrl),
    document: { getElementById: (id) => id === "movie_player" ? player : null },
    ytInitialPlayerResponse: initialResponse,
    addEventListener: addListener,
    postMessage(message, origin) { posted.push({ message, origin }); }
  };
  bridgeGraph.run({ window: pageWindow }).modules.bridge.installYouTubePageBridge();
  return {
    pageWindow,
    posted,
    query(requestId = `youtube:${fixture.videoId}:1`) {
      for (const handler of listeners.get("message") ?? []) {
        handler({ source: pageWindow, origin: pageWindow.location.origin,
          data: { source: "bilayer-bridge", type: "query-youtube-caption-tracks", requestId } });
      }
    }
  };
}

function makeAdapter(initialUrl, {
  autoRespond = false,
  install = async (message) => ({ ok: true, videoId: message.videoId }),
  selectionReply = () => ({ state: "off" })
} = {}) {
  const registryModule = registry;
  const listeners = new Map();
  const posted = [];
  const installCalls = [];
  const timers = new Map();
  let timerSequence = 0;
  let pageWindow;
  const deliver = (requestId, videoId = fixture.videoId, captionTracks = fixture.captionTracks,
    translationLanguages = [], extra = {}) => {
    listeners.get("message")?.({ source: pageWindow, origin: pageWindow.location.origin, data: {
      source: "bilayer-bridge", type: "youtube-caption-tracks",
      payload: { source: "youtube-player", requestId, videoId, reportedTrackCount: captionTracks.length,
        captionTracks, translationLanguages, ...extra }
    } });
  };
  const deliverCue = (payload) => listeners.get("message")?.({ source: pageWindow,
    origin: pageWindow.location.origin,
    data: { source: "bilayer-bridge", type: "youtube-caption-body", payload } });
  const deliverSelection = (requestId, payload, videoId = fixture.videoId) => listeners.get("message")?.({
    source: pageWindow, origin: pageWindow.location.origin,
    data: { source: "bilayer-bridge", type: "youtube-caption-selection", payload: { requestId, videoId, ...payload } }
  });
  const deliverSet = (requestId, status, videoId = fixture.videoId) => listeners.get("message")?.({
    source: pageWindow, origin: pageWindow.location.origin,
    data: { source: "bilayer-bridge", type: "youtube-caption-set", payload: { requestId, videoId, status } }
  });
  const deliverChanged = (payload, videoId = fixture.videoId) => listeners.get("message")?.({
    source: pageWindow, origin: pageWindow.location.origin,
    data: { source: "bilayer-bridge", type: "youtube-caption-selection-changed", payload: { videoId, ...payload } }
  });
  pageWindow = {
    location: new URL(initialUrl),
    addEventListener(type, handler) { listeners.set(type, handler); },
    removeEventListener(type, handler) { if (listeners.get(type) === handler) listeners.delete(type); },
    postMessage(message, origin) {
      posted.push({ message, origin });
      if (!autoRespond) return;
      const videoId = new URL(pageWindow.location.href).searchParams.get("v") || fixture.videoId;
      if (message.type === "query-youtube-caption-tracks") {
        queueMicrotask(() => deliver(message.requestId, videoId));
      }
      if (message.type === "query-youtube-caption-selection") {
        queueMicrotask(() => deliverSelection(message.requestId, selectionReply(message), videoId));
      }
    }
  };
  let controlsRoot = null;
  const mutationObservers = [];
  class MutationObserver {
    constructor(callback) { this.callback = callback; this.connected = false; mutationObservers.push(this); }
    observe(target, options) { this.target = target; this.options = options; this.connected = true; }
    disconnect() { this.connected = false; }
  }
  const documentElement = { append() { throw new Error("YouTube MAIN bridge must not use DOM script injection"); } };
  const pageDocument = {
    documentElement,
    head: null,
    createElement() { throw new Error("YouTube MAIN bridge must not use DOM script injection"); },
    querySelector(selector) {
      return (selector === "ytd-player" || selector === "#movie_player") ? controlsRoot : null;
    }
  };
  pageWindow.MutationObserver = MutationObserver;
  const { modules: adapterModules } = adapterGraph.run({
    window: pageWindow, document: pageDocument,
    setTimeout: (callback) => { const id = ++timerSequence; timers.set(id, callback); return id; },
    clearTimeout: (id) => timers.delete(id)
  });
  const runtime = { runtime: { id: "extension-id", sendMessage(message) {
    installCalls.push(structuredClone(message));
    return install(message);
  } } };
  return {
    registry: registryModule,
    pageWindow,
    pageDocument,
    mutationObservers,
    setControlsRoot(root) { controlsRoot = root; },
    notifyControlMutation(target = documentElement, addedNodes = [], removedNodes = []) {
      for (const observer of mutationObservers) {
        if (observer.connected && observer.target === documentElement) observer.callback([{ target, addedNodes, removedNodes }]);
      }
    },
    listeners,
    posted,
    installCalls,
    deliver,
    deliverCue,
    deliverSelection,
    deliverSet,
    deliverChanged,
    fireTimers() { const callbacks = [...timers.values()]; timers.clear(); for (const callback of callbacks) callback(); },
    async flush() { for (let index = 0; index < 8; index += 1) await Promise.resolve(); },
    adapter: adapterModules.adapter.createYouTubeAdapter({
      runtime, registry: registryModule, pageWindow, pageDocument
    })
  };
}


test("controls observer follows player roots that appear, disappear, and return across SPA navigation", () => {
  const harness = makeAdapter(`https://www.youtube.com/watch?v=${fixture.videoId}`);
  harness.pageWindow.requestAnimationFrame = (callback) => { callback(); return 1; };
  let refreshes = 0;
  const stop = harness.adapter.controls.observe(() => { refreshes += 1; });
  assert.equal(harness.mutationObservers.at(-1).target, harness.pageDocument.documentElement,
    "a stable page boundary remains observed even before controls exist");

  const firstRoot = {
    nodeType: 1,
    matches: () => true,
    querySelector: () => null,
    contains: (node) => node === firstRoot
  };
  harness.setControlsRoot(firstRoot);
  harness.notifyControlMutation(harness.pageDocument.documentElement, [firstRoot]);
  assert.equal(refreshes, 1, "the first player root attaches after delayed navigation");

  harness.setControlsRoot(null);
  harness.notifyControlMutation(harness.pageDocument.documentElement, [], [firstRoot]);
  assert.equal(refreshes, 2, "root removal notifies controls clients");
  const replacement = {
    nodeType: 1,
    matches: () => true,
    querySelector: () => null,
    contains: (node) => node === replacement
  };
  harness.setControlsRoot(replacement);
  harness.notifyControlMutation(harness.pageDocument.documentElement, [replacement]);
  assert.equal(refreshes, 3, "a later SPA player root reattaches controls clients");
  harness.notifyControlMutation(replacement);
  assert.equal(refreshes, 4, "mutations inside the current player continue to refresh controls");

  stop();
  harness.notifyControlMutation();
  assert.equal(refreshes, 4, "dispose stops route and local control notifications");
  harness.adapter.dispose();
});

const MANUAL_IDENTITY = { languageCode: "en", vssId: ".en", kind: "", translationLanguageCode: "", name: "English" };

test("main-world bridge uses the current playable player response and exposes only caption metadata", () => {
  assert.equal(fixture.fixtureKind, "synthetic");
  const staleInitial = makeResponse("ijklmnop", { playerCaptionsTracklistRenderer: { captionTracks: [] } });
  let current = makeResponse(fixture.videoId, { playerCaptionsTracklistRenderer: { captionTracks: fixture.captionTracks } });
  const bridge = makeBridge(`https://www.youtube.com/watch?v=${fixture.videoId}`, staleInitial, () => current);
  bridge.query();

  const first = bridge.posted.at(-1).message;
  assert.equal(first.payload.requestId, `youtube:${fixture.videoId}:1`);
  assert.equal(first.payload.videoId, fixture.videoId);
  assert.equal(first.payload.reportedTrackCount, 2);
  assert.equal(first.payload.captionTracks.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(first.payload.captionTracks[0])), {
    languageCode: "en", name: "English", vssId: ".en"
  });
  assert.equal(first.payload.captionTracks[1].kind, "asr");
  assert.equal(JSON.stringify(first).includes("must-not-cross"), false);
  assert.equal(JSON.stringify(first).includes("private title"), false);
  assert.equal(JSON.stringify(first).includes("example.test"), false);
  assert.equal(JSON.stringify(first).includes("sig=synthetic"), false, "signed timedtext URLs never cross the page boundary");

  bridge.pageWindow.location = new URL("https://www.youtube.com/watch?v=ijklmnop");
  current = makeResponse("ijklmnop", { playerCaptionsTracklistRenderer: { captionTracks: [{
    languageCode: "fr",
    name: "Français",
    baseUrl: "https://www.youtube.com/api/timedtext?v=ijklmnop&sig=synthetic"
  }] } });
  bridge.query("youtube:ijklmnop:2");
  assert.equal(bridge.posted.at(-1).message.payload.videoId, "ijklmnop",
    "SPA reads the current player response, not the stale initial global");
  assert.equal(bridge.posted.at(-1).message.payload.requestId, "youtube:ijklmnop:2");
});

test("only a complete playable response can report none when captions renderer is absent", () => {
  let current = makeResponse(fixture.videoId);
  const bridge = makeBridge(`https://www.youtube.com/watch?v=${fixture.videoId}`, null, () => current);
  bridge.query();
  const payload = JSON.parse(JSON.stringify(bridge.posted.at(-1).message.payload));
  assert.equal(payload.reportedTrackCount, 0);
  assert.deepEqual(payload.captionTracks, []);
  assert.equal(payload.source, "youtube-player");

  const count = bridge.posted.length;
  current = { videoDetails: { videoId: fixture.videoId }, captions: { playerCaptionsTracklistRenderer: { captionTracks: [] } } };
  bridge.query();
  assert.equal(bridge.posted.length, count, "incomplete/unplayable response is unread, not an empty-track fact");

  current = makeResponse(fixture.videoId, { playerCaptionsTracklistRenderer: {} });
  bridge.query();
  assert.equal(bridge.posted.length, count, "a malformed track field is not proof that captions are absent");
});

test("R8 publishes only a bounded recommendation index and audio track id", () => {
  const tracks = fixture.captionTracks;
  const current = makeResponse(fixture.videoId, { playerCaptionsTracklistRenderer: {
    captionTracks: tracks,
    audioTracks: [
      { audioTrackId: "en.original", defaultCaptionTrackIndex: 1 },
      { audioTrackId: "ja.dub", defaultCaptionTrackIndex: 0 }
    ]
  } });
  const bridge = makeBridge(`https://www.youtube.com/watch?v=${fixture.videoId}`, null, () => current);
  bridge.query();
  const first = bridge.posted.at(-1).message.payload;
  assert.equal(first.recommendedCaptionIndex, null,
    "multiple default indexes without a readable current audio track stay unknown instead of guessing");
  assert.equal(first.audioLanguage, null);
  assert.equal(JSON.stringify(first).includes("audioTracks"), false, "audio track lists never cross the boundary");
  assert.equal(JSON.stringify(first).includes("en.original"), false);
});

test("adapter reports 规范 origin/format and keeps site-translation指向真实文本源", async () => {
  const harness = makeAdapter(`https://www.youtube.com/watch?v=${fixture.videoId}`);
  const reports = [];
  harness.adapter.observePageData((report) => reports.push(report));
  const installing = harness.adapter.injectBridge();
  await harness.flush();
  const requestId = harness.posted.at(-1).message.requestId;
  harness.deliver(requestId, fixture.videoId, fixture.captionTracks.map((track, index) =>
    index === 1 ? { ...track, isTranslatable: true } : track), [
    { languageCode: "zh-Hans", languageName: "Chinese (Simplified)" }
  ], { recommendedCaptionIndex: 1 });
  assert.equal(harness.adapter.capabilities, "L2");
  assert.equal(typeof harness.adapter.nativeMenu.observe, "function");
  assert.equal(typeof harness.adapter.nativeMenu.close, "function");
  assert.equal(await installing, true);

  const tracks = reports.at(-1).tracks;
  const manual = tracks.find((track) => track.origin === "human");
  const asr = tracks.find((track) => track.origin === "asr");
  const translated = tracks.find((track) => track.origin === "site-translation");
  assert.equal(manual.format, "text");
  assert.equal(asr.format, "text");
  assert.equal(Object.hasOwn(manual, "url") || Object.hasOwn(manual, "baseUrl"), false);
  assert.equal(translated.baseTrackKey, asr.key, "site-translation points at its real text base");
  assert.equal(tracks.filter((track) => track.origin === "site-translation").length, 1,
    "one offered target creates at most one translated variant per translatable base");
  assert.equal(tracks.every((track) => track.format === "text" && !("mediaId" in track)), true,
    "公共投影不含 URL 或站点私有字段");
  harness.adapter.dispose();
});

test("nativeSelection read maps bridge facts and separates unknown from off", async () => {
  let reply = { state: "unknown" };
  const harness = makeAdapter(`https://www.youtube.com/watch?v=${fixture.videoId}`, {
    autoRespond: true,
    selectionReply: () => reply
  });
  const unknown = await harness.adapter.nativeSelection.read();
  assert.equal(unknown.state, "unknown");
  assert.equal(unknown.trackKey, null);

  await harness.adapter.injectBridge();
  reply = { state: "off" };
  const off = await harness.adapter.nativeSelection.read();
  assert.equal(off.state, "off", "an explicit off with prepared tracks is Off");
  assert.equal(off.trackKey, null);

  harness.adapter.dispose();

  const isolated = makeAdapter(`https://www.youtube.com/watch?v=${fixture.videoId}`);
  const stale = isolated.adapter.nativeSelection.read();
  await isolated.flush();
  const staleRequest = isolated.posted.at(-1).message;
  isolated.deliverSelection(staleRequest.requestId, { state: "off" }, "ijklmnop");
  assert.equal((await stale).state, "unknown",
    "a reply for another video never becomes the current context");
  isolated.adapter.dispose();
});

test("nativeSelection resolves a native identity to the public track key and R8 recommendation", async () => {
  const harness = makeAdapter(`https://www.youtube.com/watch?v=${fixture.videoId}`, {
    autoRespond: true,
    selectionReply: () => ({ state: "selected", identity: MANUAL_IDENTITY, recommendedCaptionIndex: 1, audioLanguage: "en" })
  });
  const reports = [];
  harness.adapter.observePageData((report) => reports.push(report));
  await harness.adapter.injectBridge();
  const snapshot = await harness.adapter.nativeSelection.read();
  assert.equal(snapshot.state, "selected");
  assert.equal(snapshot.trackKey, reports.at(-1).tracks.find((track) => track.origin === "human").key);
  assert.equal(snapshot.audioLanguage, "en");
  assert.equal(snapshot.recommendedTrackKey, reports.at(-1).tracks.find((track) => track.origin === "asr").key,
    "the recommended index maps back to the offered track, not to an array position");
  harness.adapter.dispose();
});

test("nativeSelection select writes the exact track and reports user changes without persisting", async () => {
  const harness = makeAdapter(`https://www.youtube.com/watch?v=${fixture.videoId}`, { autoRespond: true });
  const reports = [];
  harness.adapter.observePageData((report) => reports.push(report));
  await harness.adapter.injectBridge();
  const manual = reports.at(-1).tracks.find((track) => track.origin === "human");

  const controller = new AbortController();
  const pending = harness.adapter.nativeSelection.select(manual.key, { signal: controller.signal });
  await harness.flush();
  const request = harness.posted.at(-1).message;
  assert.equal(request.type, "set-youtube-caption-track");
  assert.deepEqual(JSON.parse(JSON.stringify(request.identity)), MANUAL_IDENTITY);
  harness.deliverSet(request.requestId, "user_changed");
  assert.deepEqual(JSON.parse(JSON.stringify(await pending)), { ok: false, reason: "superseded" },
    "a later user selection wins over the extension write");

  const accepted = harness.adapter.nativeSelection.select(manual.key, { signal: new AbortController().signal });
  await harness.flush();
  harness.deliverSet(harness.posted.at(-1).message.requestId, "ok");
  assert.deepEqual(JSON.parse(JSON.stringify(await accepted)), { ok: true });

  const aborted = new AbortController();
  const abortedRead = harness.adapter.nativeSelection.select(manual.key, { signal: aborted.signal });
  aborted.abort();
  assert.deepEqual(JSON.parse(JSON.stringify(await abortedRead)), { ok: false, reason: "aborted" });
  harness.adapter.dispose();
});

test("nativeSelection observe delivers the current snapshot once and publishes external changes only", async () => {
  const harness = makeAdapter(`https://www.youtube.com/watch?v=${fixture.videoId}`, {
    autoRespond: true,
    selectionReply: () => ({ state: "selected", identity: MANUAL_IDENTITY })
  });
  await harness.adapter.injectBridge();
  const events = [];
  const dispose = harness.adapter.nativeSelection.observe((event) => events.push(event));
  await harness.flush();
  assert.equal(events.length, 1);
  assert.equal(events[0].cause, "extension", "the initial snapshot is a baseline, not a user action");

  harness.deliverChanged({ state: "off", cause: "extension" });
  await harness.flush();
  assert.equal(events.at(-1).snapshot.state, "off");
  assert.equal(events.at(-1).cause, "extension", "extension-owned writes never look like an external Off");

  harness.deliverChanged({ state: "off", cause: "external" });
  await harness.flush();
  assert.equal(events.at(-1).cause, "external");
  const revisions = events.map((event) => event.snapshot.revision);
  assert.deepEqual(revisions, [...revisions].sort((left, right) => left - right), "revisions are monotonic");
  dispose();
  harness.deliverChanged({ state: "off", cause: "external" });
  assert.equal(events.length, 3, "a disposed observer stops receiving");
  harness.adapter.dispose();
});

test("ASR cues go through the shared sentence normalizer while manual cues stay untouched", async () => {
  const harness = makeAdapter(`https://www.youtube.com/watch?v=${fixture.videoId}`, { autoRespond: true });
  const reports = [];
  harness.adapter.observePageData((report) => reports.push(report));
  await harness.adapter.injectBridge();
  const tracks = reports.at(-1).tracks;
  const manual = tracks.find((track) => track.origin === "human");
  const asr = tracks.find((track) => track.origin === "asr");

  const body = JSON.stringify({ events: [
    { tStartMs: 0, dDurationMs: 900, wWinId: 1, segs: [{ utf8: "first part" }] },
    { tStartMs: 1000, dDurationMs: 900, wWinId: 1, segs: [{ utf8: "second part." }] },
    { tStartMs: 3000, dDurationMs: 800, wWinId: 1, segs: [{ utf8: "next sentence" }] }
  ] });
  const responses = { manual: harness.adapter.normalizeSubtitleResponse({ text: body, contentType: "application/json" }, manual) };
  assert.equal(responses.manual.length, 3, "a manual track keeps one cue per native event");
  const asrCues = harness.adapter.normalizeSubtitleResponse({ text: body, contentType: "application/json" }, asr);
  assert.deepEqual(JSON.parse(JSON.stringify(asrCues)), [
    { startMs: 0, endMs: 1900, text: "first part second part." },
    { startMs: 3000, endMs: 3800, text: "next sentence" }
  ], "ASR merges complete sentences and flushes on the real ≥1000ms gap");
  harness.adapter.dispose();
});

test("ASR normalization never fabricates timing, drops the tail, or diverges across seek-style re-reads", () => {
  const { normalizeAsrCues } = parserGraph.run({}).modules.parser;
  const longSingle = [{ startMs: 0, endMs: 6000, text: "x".repeat(500) }];
  assert.deepEqual(JSON.parse(JSON.stringify(normalizeAsrCues(longSingle))), longSingle,
    "a single long cue keeps its real boundaries and full text");

  const many = [0, 1, 2, 3, 4].map((index) => ({
    startMs: index * 400, endMs: index * 400 + 300, text: `sentence ${index}`
  }));
  const groups = normalizeAsrCues(many);
  assert.equal(groups.length, 2, "at most three source cues per group");
  assert.deepEqual(JSON.parse(JSON.stringify(groups.map((group) => [group.startMs, group.endMs]))),
    [[0, 1100], [1200, 1900]], "group boundaries are the real source cue boundaries");
  assert.equal(groups[0].text, "sentence 0 sentence 1 sentence 2");

  const long = [0, 1, 2].map((index) => ({
    startMs: index * 100, endMs: index * 100 + 90, text: "y".repeat(100)
  }));
  const byLength = normalizeAsrCues(long);
  assert.equal(byLength.length, 2,
    "the 240-character cap flushes before a third 100-character cue joins the group");
  assert.deepEqual(JSON.parse(JSON.stringify(byLength.map((group) => group.text.length))), [201, 100],
    "each group stays under the character bound with its joining space");

  const mixed = [
    { startMs: 0, endMs: 400, text: "a" },
    { startMs: 400, endMs: 800, text: "b." },
    { startMs: 1200, endMs: 1500, text: "tail" }
  ];
  const first = normalizeAsrCues(mixed);
  const second = normalizeAsrCues(mixed);
  assert.deepEqual(JSON.parse(JSON.stringify(first)), JSON.parse(JSON.stringify(second)),
    "re-reading the same timeline after a seek yields the same groups");
  assert.equal(first.at(-1).text, "tail", "the trailing incomplete sentence is kept");
  assert.equal(first[0].endMs, 800, "a completed sentence flushes before the gap");
  assert.equal(first.length, 2, "the trailing cue becomes its own group");
  assert.equal(first[0].text, "a b.");
});

test("selection events keep their cause so a transaction Off never reads as an external Off", async () => {
  const harness = makeAdapter(`https://www.youtube.com/watch?v=${fixture.videoId}`, { autoRespond: true });
  const reports = [];
  harness.adapter.observePageData((report) => reports.push(report));
  await harness.adapter.injectBridge();
  const asr = reports.at(-1).tracks.find((track) => track.origin === "asr");
  const manual = reports.at(-1).tracks.find((track) => track.origin === "human");
  const changes = [];
  harness.adapter.nativeSelection.observe((event) => changes.push(event));

  const controller = new AbortController();
  const read = harness.adapter.loadTrack(asr, { signal: controller.signal });
  await harness.flush();
  const request = harness.posted.at(-1).message;
  assert.equal(request.type, "read-youtube-caption-body");
  assert.equal(request.identity.kind, "asr");

  harness.deliverChanged({ state: "off", cause: "extension" });
  await harness.flush();
  assert.equal(changes.at(-1).cause, "extension",
    "the bridge's own intermediate Off stays extension-owned so R3 never fires for it");

  harness.deliverChanged({ state: "selected", cause: "external", identity: MANUAL_IDENTITY });
  await harness.flush();
  assert.equal(changes.at(-1).cause, "external");
  assert.equal(changes.at(-1).snapshot.trackKey, manual.key, "a later user selection is published with its real key");

  harness.deliverCue({
    requestId: request.requestId, videoId: fixture.videoId, status: "user_changed",
    identity: { languageCode: "en", vssId: ".a.en", kind: "asr", translationLanguageCode: "", name: "English (automatic)" }
  });
  await assert.rejects(read, (error) => {
    assert.match(error.message, /user_changed/, "the transaction reports user takeover without restoring over it");
    assert.deepEqual(JSON.parse(JSON.stringify(error.readDiagnostic)), { stage: "subtitle", reason: "request_failed" });
    return true;
  });
  harness.adapter.dispose();
});

test("a player snapshot received before content subscribes is replayed once after late subscription", async () => {
  const harness = makeAdapter(`https://www.youtube.com/watch?v=${fixture.videoId}`, { autoRespond: true });
  assert.equal(await harness.adapter.injectBridge(), true);
  const reports = [];
  harness.adapter.observePageData((report) => reports.push(report));
  assert.equal(reports.length, 1, "the bounded current-route snapshot closes the boot/subscription race");
  harness.adapter.requestTracks();
  await harness.flush();
  assert.equal(reports.length, 1, "a repeated identical player snapshot is not delivered twice");
  harness.adapter.dispose();
});

test("a forced YouTube track reload redelivers an identical snapshot after content cleared its tracks", async () => {
  const harness = makeAdapter(`https://www.youtube.com/watch?v=${fixture.videoId}`, { autoRespond: true });
  assert.equal(await harness.adapter.injectBridge(), true);
  const reports = [];
  harness.adapter.observePageData((report) => reports.push(report));
  assert.equal(reports.length, 1, "the current track snapshot is available before reload");

  harness.adapter.requestTracks({ force: true });
  await harness.flush();
  assert.equal(reports.length, 2, "forced reload must re-deliver the same complete snapshot after content cleared state");
  assert.equal(reports[1].tracks.length, reports[0].tracks.length);

  harness.adapter.requestTracks();
  await harness.flush();
  assert.equal(reports.length, 2, "ordinary polling still suppresses an unchanged complete snapshot");
  harness.adapter.dispose();
});

test("a cached snapshot is re-normalized to the saved target before a late subscriber replays it", async () => {
  const harness = makeAdapter(`https://www.youtube.com/watch?v=${fixture.videoId}`);
  const captions = fixture.captionTracks.map((track) => ({ ...track, isTranslatable: true }));
  const languages = [
    { languageCode: "zh-Hans", languageName: "Chinese (Simplified)" },
    { languageCode: "ja", languageName: "Japanese" }
  ];
  const installing = harness.adapter.injectBridge();
  await harness.flush();
  const requestId = harness.posted.at(-1).message.requestId;
  harness.deliver(requestId, fixture.videoId, captions, languages);
  assert.equal(await installing, true);

  assert.equal(harness.adapter.setTranslationLanguage("ja"), true);
  const reports = [];
  harness.adapter.observePageData((report) => reports.push(report));
  assert.equal(reports.length, 1);
  assert.equal(reports[0].tracks.some((track) => track.key === "youtube:.a.en:asr:tlang:ja"), true);
  assert.equal(reports[0].tracks.some((track) => track.key.endsWith("tlang:zh-Hans")), false);
  harness.adapter.dispose();
});

test("one offered YouTube target creates one virtual track per translatable base and can be changed", async () => {
  const harness = makeAdapter(`https://www.youtube.com/watch?v=${fixture.videoId}`);
  const reports = [];
  harness.adapter.observePageData((report) => reports.push(report));
  const installing = harness.adapter.injectBridge();
  await harness.flush();
  const query = harness.posted.at(-1).message;
  const tracks = fixture.captionTracks.map((track) => ({ ...track, isTranslatable: true }));
  harness.deliver(query.requestId, fixture.videoId, tracks, [
    { languageCode: "zh-Hans", languageName: "Chinese (Simplified)" },
    { languageCode: "fr", languageName: "French" },
    { languageCode: "xx-invalid", languageName: "Untrusted" }
  ]);
  assert.equal(await installing, true);
  assert.deepEqual(JSON.parse(JSON.stringify(harness.adapter.getTranslationLanguages())), [
    { languageCode: "zh-Hans", languageName: "Chinese (Simplified)" },
    { languageCode: "fr", languageName: "French" }
  ]);
  assert.equal(reports.at(-1).tracks.filter((track) => track.origin === "site-translation").length, 2);
  assert.equal(harness.adapter.setTranslationLanguage("fr"), true);
  assert.equal(reports.at(-1).tracks.filter((track) => track.origin === "site-translation").every((track) =>
    track.key.endsWith("tlang:fr")), true);
  assert.equal(reports.at(-1).tracks.length, 4, "the adapter does not expand every base by every offered target");
  harness.adapter.dispose();
});

test("an aborted cue read rejects promptly but keeps the next read behind the native restore acknowledgement", async () => {
  const harness = makeAdapter(`https://www.youtube.com/watch?v=${fixture.videoId}`, { autoRespond: true });
  const reports = [];
  harness.adapter.observePageData((report) => reports.push(report));
  await harness.adapter.injectBridge();
  const track = reports.at(-1).tracks.find((entry) => entry.origin === "human");

  const controller = new AbortController();
  const firstRead = harness.adapter.loadTrack(track, { signal: controller.signal });
  await harness.flush();
  const firstRequest = harness.posted.at(-1).message;
  assert.equal(firstRequest.type, "read-youtube-caption-body");

  controller.abort();
  await assert.rejects(firstRead, { name: "AbortError" });
  const firstCancel = harness.posted.at(-1).message;
  assert.equal(firstCancel.type, "cancel-youtube-caption-body");
  assert.equal(firstCancel.requestId, firstRequest.requestId);

  const nextController = new AbortController();
  const nextRead = harness.adapter.loadTrack(track, { signal: nextController.signal });
  await harness.flush();
  assert.equal(harness.posted.filter((item) => item.message.type === "read-youtube-caption-body").length, 1,
    "a caller abort does not release the serialized native selection transaction");
  await new Promise((resolve) => setTimeout(resolve, 75));
  assert.equal(harness.posted.filter((item) => item.message.type === "read-youtube-caption-body").length, 1,
    "the queue remains fenced while MAIN may still be restoring the user's prior native selection");

  harness.deliverCue({ requestId: firstRequest.requestId, videoId: fixture.videoId, status: "cancelled",
    identity: MANUAL_IDENTITY });
  await harness.flush();
  const reads = harness.posted.filter((item) => item.message.type === "read-youtube-caption-body");
  assert.equal(reads.length, 2, "the next read starts only after the bridge confirms its restore path finished");
  assert.notEqual(reads[1].message.requestId, firstRequest.requestId);

  const rejected = assert.rejects(nextRead, { name: "AbortError" });
  nextController.abort();
  harness.adapter.dispose();
  await rejected;
});

test("missing player handshake times out, retries installation, and fences SPA route changes", async () => {
  const harness = makeAdapter(`https://www.youtube.com/watch?v=${fixture.videoId}`);
  const firstInstall = harness.adapter.injectBridge();
  await harness.flush();
  const staleRequestId = harness.posted.at(-1).message.requestId;
  harness.fireTimers();
  assert.equal(await firstInstall, false, "executeScript acknowledgement alone is not a player response");

  const retry = harness.adapter.injectBridge();
  await harness.flush();
  const currentRequestId = harness.posted.at(-1).message.requestId;
  assert.notEqual(currentRequestId, staleRequestId);
  assert.equal(harness.installCalls.length, 2, "bounded handshake failure leaves installation retryable");

  harness.pageWindow.location = new URL("https://www.youtube.com/watch?v=ijklmnop");
  harness.adapter.clearPlayerContext({ routeTransition: true });
  harness.deliver(currentRequestId, fixture.videoId);
  assert.equal(await retry, false, "a late response from the previous route cannot complete the new context");
  assert.equal(harness.adapter.requestTracks(), true);
  await harness.flush();
  assert.match(harness.posted.at(-1).message.requestId, /^youtube:ijklmnop:\d+$/,
    "the retried installation queries the new route's player");
  harness.adapter.dispose();
});

for (const [label, response] of [
  ["missing response", null],
  ["installation refused", { ok: false, errorCode: "unavailable" }],
  ["wrong media acknowledgement", { ok: true, videoId: "ijklmnop" }],
  ["synchronous runtime failure", () => { throw new Error("runtime unavailable"); }],
  ["rejected runtime request", () => Promise.reject(new Error("runtime unavailable"))]
]) {
  test(`background ${label} prevents handshake and leaves installation retryable`, async () => {
    let attempts = 0;
    const harness = makeAdapter(`https://www.youtube.com/watch?v=${fixture.videoId}`, {
      autoRespond: true,
      install(message) {
        if (++attempts === 1) return typeof response === "function" ? response() : Promise.resolve(response);
        return Promise.resolve({ ok: true, videoId: message.videoId });
      }
    });
    assert.equal(await harness.adapter.injectBridge(), false);
    assert.deepEqual(harness.posted.filter((item) => item.message.type === "query-youtube-caption-tracks"), [],
      "no page query before a matching background acknowledgement");
    assert.equal(await harness.adapter.injectBridge(), true);
    assert.equal(harness.installCalls.length, 2);
    harness.adapter.dispose();
  });
}

test("YouTube adapter ignores home routes and normalizes cue formats from the native body", async () => {
  const harness = makeAdapter("https://www.youtube.com/");
  assert.equal(await harness.adapter.injectBridge(), false);
  assert.equal(harness.adapter.requestTracks(), false, "home pages do not issue player queries");
  harness.adapter.dispose();

  const watch = makeAdapter(`https://www.youtube.com/watch?v=${fixture.videoId}`, { autoRespond: true });
  const reports = [];
  watch.adapter.observePageData((report) => reports.push(report));
  await watch.adapter.injectBridge();
  const manual = reports.at(-1).tracks.find((track) => track.origin === "human");
  const json3 = watch.adapter.normalizeSubtitleResponse({ text: fixture.subtitleBodies.json3, contentType: "application/json" }, manual);
  assert.deepEqual(JSON.parse(JSON.stringify(json3)), [{ startMs: 1250, endMs: 3650, text: "Synthetic JSON3 cue." }]);
  const vtt = watch.adapter.normalizeSubtitleResponse({ text: fixture.subtitleBodies.vtt, contentType: "text/vtt" }, manual);
  assert.deepEqual(JSON.parse(JSON.stringify(vtt)), [{ startMs: 2500, endMs: 4000, text: "Synthetic VTT cue." }]);
  const xml = watch.adapter.normalizeSubtitleResponse({ text: fixture.subtitleBodies.xml, contentType: "text/xml" }, manual);
  assert.deepEqual(JSON.parse(JSON.stringify(xml)), [{ startMs: 1500, endMs: 2800, text: "Synthetic XML cue & safe text." }]);
  assert.equal(JSON.stringify(watch.adapter.normalizeSubtitleResponse({ text: "", contentType: "text/html" }, manual)), "[]");
  assert.equal(JSON.stringify(watch.adapter.normalizeSubtitleResponse(
    { text: "{not json", contentType: "application/json" }, manual)), "[]");

  const scrolling = watch.adapter.normalizeSubtitleResponse({ contentType: "application/json", text: JSON.stringify({ events: [
    { tStartMs: 0, dDurationMs: 2000, wWinId: 1, segs: [{ utf8: "Hello" }] },
    { tStartMs: 500, dDurationMs: 5000, wWinId: 2, segs: [{ utf8: "Independent window" }] },
    { tStartMs: 1000, dDurationMs: 1000, wWinId: 1, aAppend: 1, segs: [{ utf8: " world" }] },
    { tStartMs: 1500, dDurationMs: 1000, wWinId: 1, aAppend: 1, segs: [{ utf8: "Hello world!" }] }
  ] }) }, manual);
  assert.deepEqual(JSON.parse(JSON.stringify(scrolling)), [
    { startMs: 0, endMs: 1000, text: "Hello" },
    { startMs: 500, endMs: 5500, text: "Independent window" },
    { startMs: 1000, endMs: 1500, text: "Hello world" },
    { startMs: 1500, endMs: 2500, text: "Hello world!" }
  ], "append snapshots preserve spacing, remain in their own window, and do not leak future text backward");

  const conservative = watch.adapter.normalizeSubtitleResponse({ contentType: "application/json", text: JSON.stringify({ events: [
    { tStartMs: 0, wWinId: 1, segs: [{ utf8: "No invented end" }] },
    { tStartMs: 250, wWinId: 2, segs: [{ utf8: "No next cue in this window" }] },
    { tStartMs: 500, wWinId: 1, segs: [{ utf8: "Same-window end evidence" }] }
  ] }) }, manual);
  assert.deepEqual(JSON.parse(JSON.stringify(conservative)), [
    { startMs: 0, endMs: 500, text: "No invented end" }
  ], "a cue without an explicit or same-window end is omitted rather than assigned an invented duration");
  watch.adapter.dispose();
});

test("a forced reload upgrades an in-flight identical track query", async () => {
  const harness = makeAdapter(`https://www.youtube.com/watch?v=${fixture.videoId}`);
  const installing = harness.adapter.injectBridge();
  await harness.flush();
  const installQuery = harness.posted.at(-1).message;
  harness.deliver(installQuery.requestId, fixture.videoId);
  assert.equal(await installing, true);

  const reports = [];
  harness.adapter.observePageData((report) => reports.push(report));
  assert.equal(reports.length, 1);
  harness.adapter.requestTracks();
  await harness.flush();
  const inFlightQuery = harness.posted.at(-1).message;
  harness.adapter.requestTracks({ force: true });
  await harness.flush();
  assert.equal(harness.posted.at(-1).message.requestId, inFlightQuery.requestId,
    "force upgrades the existing query instead of issuing overlapping requests");

  harness.deliver(inFlightQuery.requestId, fixture.videoId);
  assert.equal(reports.length, 2, "the coalesced query must honor the force request and restore content state");
  harness.adapter.dispose();
});

test("a target set before the first snapshot creates the matching virtual track", async () => {
  const harness = makeAdapter(`https://www.youtube.com/watch?v=${fixture.videoId}`);
  assert.equal(harness.adapter.setTranslationLanguage("ja"), true);
  const reports = [];
  harness.adapter.observePageData((report) => reports.push(report));
  const installing = harness.adapter.injectBridge();
  await harness.flush();
  const requestId = harness.posted.at(-1).message.requestId;
  harness.deliver(requestId, fixture.videoId,
    fixture.captionTracks.map((track) => ({ ...track, isTranslatable: true })), [
      { languageCode: "zh-Hans", languageName: "Chinese (Simplified)" },
      { languageCode: "ja", languageName: "Japanese" }
    ]);
  assert.equal(await installing, true);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].tracks.some((track) => track.key === "youtube:.a.en:asr:tlang:ja"), true);
  assert.equal(reports[0].tracks.some((track) => track.key.endsWith("tlang:zh-Hans")), false);
  harness.adapter.dispose();
});

test("background installation coalesces callers, times out, and ignores a late acknowledgement", async () => {
  const pending = Promise.withResolvers();
  let attempts = 0;
  const harness = makeAdapter(`https://www.youtube.com/watch?v=${fixture.videoId}`, {
    autoRespond: true,
    install(message) {
      if (++attempts === 1) return pending.promise;
      return Promise.resolve({ ok: true, videoId: message.videoId });
    }
  });
  const first = harness.adapter.injectBridge();
  assert.equal(harness.adapter.injectBridge(), first, "same context callers share the install flight");
  await harness.flush();
  assert.equal(harness.installCalls.length, 1);
  harness.fireTimers();
  assert.equal(await first, false);
  pending.resolve({ ok: true, videoId: fixture.videoId });
  await harness.flush();
  assert.deepEqual(harness.posted, [], "late completion cannot trigger the expired handshake");
  assert.equal(await harness.adapter.injectBridge(), true);
  assert.equal(harness.installCalls.length, 2);
  harness.adapter.dispose();
});

test("navigation during background installation fences the old acknowledgement before handshake", async () => {
  const pending = Promise.withResolvers();
  const harness = makeAdapter(`https://www.youtube.com/watch?v=${fixture.videoId}`, {
    install: () => pending.promise
  });
  const installing = harness.adapter.injectBridge();
  await harness.flush();
  harness.pageWindow.location = new URL("https://www.youtube.com/watch?v=ijklmnop");
  harness.adapter.clearPlayerContext({ routeTransition: true });
  pending.resolve({ ok: true, videoId: fixture.videoId });
  assert.equal(await installing, false);
  assert.deepEqual(harness.posted, []);
  harness.adapter.dispose();
});

test("aborting a selection write tells the page bridge to drop the queued request", async () => {
  const harness = makeAdapter(`https://www.youtube.com/watch?v=${fixture.videoId}`, { autoRespond: true });
  const reports = [];
  harness.adapter.observePageData((report) => reports.push(report));
  await harness.adapter.injectBridge();
  const manual = reports.at(-1).tracks.find((track) => track.origin === "human");

  const controller = new AbortController();
  const pending = harness.adapter.nativeSelection.select(manual.key, { signal: controller.signal });
  await harness.flush();
  const request = harness.posted.at(-1).message;
  controller.abort();
  assert.deepEqual(JSON.parse(JSON.stringify(await pending)), { ok: false, reason: "aborted" });

  const cancel = harness.posted.at(-1).message;
  assert.equal(cancel.type, "cancel-youtube-caption-set");
  assert.equal(cancel.requestId, request.requestId,
    "the page-side write must be withdrawn, not merely ignored locally");
  harness.adapter.dispose();
});

test("a route change withdraws every queued selection write and stops listening for aborts", async () => {
  const harness = makeAdapter(`https://www.youtube.com/watch?v=${fixture.videoId}`, { autoRespond: true });
  const reports = [];
  harness.adapter.observePageData((report) => reports.push(report));
  await harness.adapter.injectBridge();
  const manual = reports.at(-1).tracks.find((track) => track.origin === "human");

  const controller = new AbortController();
  const pending = harness.adapter.nativeSelection.select(manual.key, { signal: controller.signal });
  await harness.flush();
  const request = harness.posted.at(-1).message;

  harness.adapter.clearPlayerContext({ routeTransition: true });
  assert.deepEqual(JSON.parse(JSON.stringify(await pending)), { ok: false, reason: "context_changed" });
  const cancel = harness.posted.filter((item) => item.message.type === "cancel-youtube-caption-set").at(-1);
  assert.equal(cancel?.message.requestId, request.requestId);

  // 清理路径复用 finishWrite：中止监听已移除，迟到的 abort 不会再发第二条撤单。
  const cancelsBefore = harness.posted.filter((item) => item.message.type === "cancel-youtube-caption-set").length;
  controller.abort();
  assert.equal(harness.posted.filter((item) => item.message.type === "cancel-youtube-caption-set").length,
    cancelsBefore, "the abort listener is removed during clear");
  harness.adapter.dispose();
});
