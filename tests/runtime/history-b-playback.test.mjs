import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";
import { installYouTubeCaptionSelection } from "../../extension/src/page/youtube-selection-bridge";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";
import { defer, disposeAll, english, french, flush, page, waitFor } from "./helpers/contentHarness.mjs";
import { createDom } from "./helpers/domFixture.mjs";
import { openSurfaces } from "./helpers/contentSurfaces.mjs";
import { geometryEnvironment, geometryGraph } from "./helpers/playerGeometryHarness.mjs";
import { createWorker, sender } from "./helpers/translationWorkerHarness.mjs";

const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
const plain = (value) => JSON.parse(JSON.stringify(value));
afterEach(() => { disposeAll(); vi.useRealTimers(); });

test("D040 3137d7e0 ca0343f1 retries stop only at matching complete success, disposal, or the deadline", async () => {
  for (const [index, order] of orders.entries()) {
    const p = await page({ secondSubtitle: { kind: "off" } });
    const initial = p.trackRequests.length;
    const reports = [() => p.reportPartial([english]), () => p.report([], { contextKey: "netflix:old", mediaId: "netflix:old" }), () => p.report([])];
    const terminal = ["success", "dispose", "deadline"][index % 3];
    for (const [turn, kind] of order.entries()) {
      reports[kind]();
      await p.advance(2499);
      assert.equal(p.trackRequests.length, initial + turn);
      await p.advance(1);
      assert.equal(p.trackRequests.length, initial + turn + 1);
    }
    if (terminal === "success") p.report([english]);
    if (terminal === "dispose") p.dispose();
    await p.advance(12500);
    const total = terminal === "deadline" ? 8 : 3;
    assert.equal(p.trackRequests.length, initial + total);
    await p.advance(20001);
    assert.equal(p.trackRequests.length, initial + total);
    p.dispose();
  }
});

test("D040 3137d7e0 ca0343f1 cold YouTube caption selection needs a usable response and track evidence before Off", () => {
  const videoId = "historyID";
  const origin = "https://www.youtube.com";
  for (const usable of [false, true]) for (const rendererTrack of [false, true]) for (const nativeTrack of [false, true]) {
    const track = { languageCode: "en", vss_id: ".en" };
    const player = { getOption: () => ({}) };
    const bridge = installYouTubeCaptionSelection({ window: { location: { origin }, addEventListener() {} }, currentPlayer: () => player,
      currentPageVideoId: () => videoId, routeEpoch: () => 0, isUsableResponse: () => usable,
      currentPlayerResponse: () => ({ captions: { playerCaptionsTracklistRenderer: { captionTracks: rendererTrack ? [track] : [] } } }),
      getNativeTracklist: () => nativeTrack ? [track] : [],
    });
    assert.equal(bridge.snapshot(player).state, usable && (rendererTrack || nativeTrack) ? "off" : "unknown");
  }
});

function youtubeSelectionFixture() {
  const videoId = "historyID";
  const origin = "https://www.youtube.com";
  const messages = [], writes = [];
  const tracks = ["ja", "en", "fr"].map((languageCode) => ({ languageCode, vss_id: `.${languageCode}` }));
  const [initial, desired, third] = tracks;
  const identity = (track) => ({ languageCode: track.languageCode, vssId: track.vss_id, kind: "", translationLanguageCode: "", name: "" });
  let listener, captionsChanged, selection = initial, active = null;
  const window = { location: { origin }, addEventListener(_type, fn) { listener = fn; }, postMessage(message) { messages.push(message); } };
  const emit = (track) => { selection = track; captionsChanged(); };
  const player = {
    getOption() { return selection; },
    setOption(_group, _option, value) { writes.push(value.vss_id); emit({}); emit(value); },
    addEventListener(_type, fn) { captionsChanged = fn; },
  };
  const bridge = installYouTubeCaptionSelection({
    window, currentPageVideoId: () => videoId, currentPlayer: () => player,
    currentPlayerResponse: () => ({}), isUsableResponse: () => true,
    getNativeTracklist: () => tracks, routeEpoch: () => 1, getActiveCueTransaction: () => active,
    onExternalSelectionDuringTransaction() { active.userChanged = true; },
  });
  bridge.subscribe(player);
  return {
    emit, initial, third, writes, messages,
    begin() {
      active = { userChanged: false, target: identity(desired), restore: { off: false, entry: initial, expected: identity(initial) },
        intermediateOff: true, mutationAttempted: true, restoring: false };
    },
    settle() { const owner = active; owner.restoring = true; emit(initial); active = null; bridge.settleTransaction(owner); },
    command() {
      listener({ source: window, origin, data: { source: "bilayer-bridge", type: "set-youtube-caption-track",
        requestId: `youtube-sel:${videoId}:1`, videoId, identity: identity(desired) } });
    },
    releaseOwnOff() { active.intermediateOff = false; },
  };
}

test("D042 8d842709 ca0343f1 b9a007c3 queued native writes distinguish temporary Off, real choice, and deadline", async () => {
  vi.useFakeTimers({ now: 1000 });
  for (const delay of [1, 55, 250]) for (const intervening of ["restore", "off", "third", "deadline"]) {
    const h = youtubeSelectionFixture();
    h.begin();
    h.command();
    h.emit({});
    await vi.advanceTimersByTimeAsync(delay);
    assert.deepEqual(h.messages, [], `temporary Off at ${delay}`);
    assert.deepEqual(h.writes, []);
    if (intervening === "restore") h.settle();
    if (intervening === "third") h.emit(h.third);
    if (intervening === "off") { h.releaseOwnOff(); h.emit({}); }
    await vi.advanceTimersByTimeAsync(intervening === "deadline" ? 13850 : 150);
    const replies = h.messages.filter(({ type }) => type === "youtube-caption-set");
    const external = h.messages.filter(({ payload }) => payload.cause === "external");
    assert.deepEqual(replies.map(({ payload }) => payload.status), [{ restore: "ok", third: "user_changed", off: "user_changed", deadline: "selection_failed" }[intervening]]);
    assert.deepEqual(h.writes, intervening === "restore" ? [".en"] : []);
    assert.deepEqual(external.map(({ payload }) => payload.state), intervening === "off" ? ["off"] : intervening === "third" ? ["selected"] : []);
  }
});

test("D047 b3476432 4cf2d2f2 5a31a111 5f375a99 closing missing second-caption guidance leaves choice and takeover intact", async () => {
  for (const language of ["zh-Hans", "ja", "es"]) for (const timeline of ["immediate", "redraw", "pause-seek"]) {
    const p = await page({ myLanguage: language, secondSubtitle: { kind: "native" }, guidance: { entrySeen: true } }, { configured: false });
    p.report([english]);
    await p.advance(500);
    await flush();
    assert.match(p.prompt()?.title ?? "", /^playbackNativeMissingTitle/, language);
    if (timeline === "redraw") { p.fireGeometry(); p.report([english]); }
    if (timeline === "pause-seek") { p.video.pause(); p.video.emit("seeked"); }
    const before = plain(p.pageState().resolved);
    const writes = p.writes.length;
    p.prompt().close();
    await flush();
    assert.equal(p.prompt(), null);
    assert.deepEqual(plain(p.pageState().resolved), before);
    assert.equal(p.writes.length, writes);
    p.dispose();
  }
});

test("D047 b3476432 4cf2d2f2 5a31a111 5f375a99 native Off ownership separates temporary events from external restore", async () => {
  for (const track of [english, french]) for (const ownership of ["extension", "external", "external-then-user-select"]) {
    const p = await page({ secondSubtitle: { kind: "off" }, guidance: { entrySeen: true } });
    p.report([english, french]);
    p.emit(track.key);
    await flush();
    p.emit(null, ownership === "extension" ? "extension" : "external");
    await p.advance(299);
    assert.deepEqual(p.selects, []);
    if (ownership === "external-then-user-select") p.emit(track === english ? french.key : english.key);
    await p.advance(1);
    await p.advance(1300);
    const restored = ownership === "external";
    assert.deepEqual(p.selects, restored ? [track.key] : []);
    assert.equal(p.pageState().session.subtitlesVisible, !restored);
    assert.equal(p.prompt(), null);
    assert.equal(p.writes.length, 0);
    p.dispose();
  }
});

const promptGraph = await geometryGraph(new URL("../../extension/src/content/playerPrompts.ts", import.meta.url));

test("D049 59f5a21f 5099fcd8 bdb10f6c overlay projection is affine under root inset and scale", () => {
  for (const [scaleX, scaleY] of [[1, 1], [2, 1.5], [1.25, 2]]) for (const [insetX, insetY] of [[0, 0], [40, 60]]) {
    const player = { left: 46, top: 290, width: 880, height: 495 };
    const mountBounds = { left: player.left - insetX, top: player.top - insetY, width: 1000, height: 600 };
    const environment = geometryEnvironment({ playerBounds: player, mountBounds, scaleX, scaleY });
    const { consumer } = promptGraph.run(environment.globals).modules;
    const subtitle = { left: 450, right: 650, width: 200, top: 590, bottom: 630, height: 40 };
    const control = consumer.createPlayerPrompts({ adapter: environment.adapter, getSubtitleRects: () => [subtitle] });
    try {
      control.update({ key: "entry", title: "entry", message: "entry", close() {} });
      control.coach([{ message: "second", target: { x: 450, y: 430, width: 200, height: 60 }, tip: { x: 550, y: 420 } }]);
      const props = () => environment.apps[0].props();
      const host = environment.mount.children[0];
      const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.01, `${actual} vs ${expected}`);
      close(parseFloat(host.style.left) * scaleX, insetX);
      close(parseFloat(host.style.top) * scaleY, insetY);
      close(props().coach[0].target.x * scaleX + player.left, 450);
      close(props().coach[0].target.y * scaleY + player.top, 430);
      close(props().coach[0].target.height * scaleY, 60);
      close((props().anchor.top + 24) * scaleY + player.top, 590);
      const before = props().anchor.top;
      subtitle.top -= scaleY;
      control.refreshPosition();
      assert.equal(props().anchor.top, before);
      subtitle.top -= 10 * scaleY;
      control.refreshPosition();
      close(props().anchor.top, before - 11);
    } finally { control.dispose(); }
  }
});

test("D049 59f5a21f 5099fcd8 bdb10f6c prompt host follows adapter fullscreen roots and controls visibility", () => {
  for (const order of [["hide", "fullscreen", "show", "normal"], ["fullscreen", "hide", "normal", "show"]]) {
    const normal = geometryEnvironment();
    const full = geometryEnvironment({ playerBounds: { left: 0, top: 0, width: 1280, height: 720 }, scaleX: 2, scaleY: 2 });
    let target = normal, controlsVisible = true;
    const geometry = { ...normal.adapter.geometry, getMountTarget: () => target.mount, getFrame() {
      const snapshot = target.adapter.geometry.getFrame();
      const player = snapshot.playerBounds;
      return { ...snapshot, controlsVisible, controlsBounds: { left: player.left, top: player.top + player.height - 80, width: player.width, height: 80 } };
    } };
    const adapter = { ...normal.adapter, geometry, controls: { getAnchor: () => null } };
    const { consumer } = promptGraph.run(normal.globals).modules;
    const p = consumer.createPlayerPrompts({ adapter });
    try {
      p.update({ key: "entry", title: "entry", message: "entry", close() {} });
      const host = normal.mount.children[0];
      for (const event of order) {
        if (event === "hide" || event === "show") controlsVisible = event === "show";
        else target = event === "fullscreen" ? full : normal;
        p.refreshPosition();
        const props = normal.apps[0].props();
        const scale = target === full ? 2 : 1;
        const expectedHeight = target === full ? 720 : 495;
        assert.equal(host.parentElement, target.mount);
        assert.equal((target === full ? normal : full).mount.children.includes(host), false);
        assert.equal(Number.parseFloat(host.style.height) * scale, expectedHeight);
        assert.equal(props.controlsVisible, controlsVisible);
        assert.equal((props.anchor.top + 16) * scale, expectedHeight - 80);
      }
    } finally { p.dispose(); }
  }
});

const fetchGraph = await prepareModuleGraph({ modules: {
  provider: new URL("../../extension/src/background/provider_service.ts", import.meta.url),
  netflix: new URL("../../extension/src/content/netflixAdapter.ts", import.meta.url),
  netflixBridge: new URL("../../extension/src/page/netflix-page-bridge.ts", import.meta.url),
  bilibili: new URL("../../extension/src/content/bilibiliAdapter.ts", import.meta.url),
}, stubs: [{ specifier: "wxt/utils/inject-script", code: "export async function injectScript() {}" }] });

test("D047 b3476432 4cf2d2f2 5a31a111 5f375a99 Netflix track download hides temporary selection and respects real Off", async () => {
  for (const owner of ["ja", "off"]) for (const outcome of ["complete", "abort", "user-off"]) {
    if (owner === "off" && outcome === "user-off") continue;
    const href = "https://www.netflix.com/watch/42";
    const { document, window } = createDom({ href });
    window.location = new URL(href);
    window.document = document;
    const messages = [], nativeWrites = [], subscriptions = new Map();
    const tracks = { ja: { trackId: "ja", bcp47: "ja" }, en: { trackId: "en", bcp47: "en" }, off: { trackId: "off", isNoneTrack: true } };
    const repository = {};
    const hold = defer();
    let selected = tracks[owner];
    const emit = (track) => { selected = track; subscriptions.get("timedtexttrackchanged")?.(); };
    const player = {
      getTimedTextTrack: () => selected,
      getTimedTextTrackList: () => Object.values(tracks),
      getMovieId: () => 42,
      getAudioTrack: () => ({ bcp47: "ja" }),
      addEventListener(type, fn) { subscriptions.set(type, fn); },
      removeEventListener(type) { subscriptions.delete(type); },
      setTimedTextTrack(track) {
        nativeWrites.push(track.trackId);
        emit(track);
        if (track === tracks.en) {
          repository.en = { type: "timedtext", trackId: "en", urls: [{ url: "https://assets.nflxvideo.net/en.vtt" }] };
          return hold.promise;
        }
      },
    };
    window.netflix = { appContext: { state: { playerApp: {
      getAPI: () => ({ videoPlayer: { getAllPlayerSessionIds: () => ["player"], getVideoPlayerBySessionId: () => player } }),
      getState: () => ({ videoPlayer: { cadmiumPlayerRepository: { playersById: { player: repository } } } }),
    } } } };
    window.postMessage = (data) => {
      messages.push(data);
      for (const listener of window.listeners.get("message") ?? []) listener({ source: window, origin: window.location.origin, data });
    };
    const send = (type, fields = {}) => window.postMessage({ source: "bilayer-bridge", type, ...fields });
    const { netflixBridge } = fetchGraph.run({ window, document, JSON: { parse: JSON.parse, stringify: JSON.stringify } }).modules;
    netflixBridge.installNetflixPageBridge();
    try {
      send("resolve-track-url", { requestId: "history-resolve", movieId: "42", path: "/watch/42", trackId: "en" });
      await flush();
      assert.deepEqual(nativeWrites, ["en"]);
      send("query-player-tracks");
      const visibleTracks = () => messages.flatMap(({ payload }) => payload?.activeTrack?.trackId ?? []);
      assert.ok(visibleTracks().length > 0);
      assert.ok(visibleTracks().every((key) => key === owner), `exposed temporary track for ${owner}/${outcome}`);
      if (outcome === "abort") send("cancel-netflix-request", { requestId: "history-resolve" });
      if (outcome === "user-off") emit(tracks.off);
      hold.resolve();
      await flush();
      const reply = messages.find(({ type }) => type === "resolve-track-url-result");
      assert.equal(reply?.ok, outcome === "complete");
      if (outcome !== "complete") assert.equal(reply.reason, outcome === "abort" ? "aborted" : "superseded");
      assert.deepEqual(nativeWrites, outcome === "user-off" ? ["en"] : ["en", owner]);
      assert.equal(selected.trackId, outcome === "user-off" ? "off" : owner);
      assert.equal(visibleTracks().includes("en"), false);
    } finally { hold.resolve(); send("dispose-netflix-bridge"); }
  }
});

test("D039 6960beac ea8ad461 23bb8ffd d18e18ef c028191e Bilibili body reads preserve their native method receiver", async () => {
  for (const pageNumber of [1, 2]) for (const outcome of ["body", "lastError", "abort"]) {
    const url = `https://www.bilibili.com/video/BV1TEST00001?p=${pageNumber}`;
    const { document, window } = createDom({ href: url });
    window.postMessage = () => {};
    const { bilibili } = fetchGraph.run({ document, window }).modules;
    const mediaId = `bilibili:BV1TEST00001:${pageNumber + 100}`;
    const contextKey = `bilibili:BV1TEST00001:p:${pageNumber}`;
    const track = { key: "bilibili:101:zh-CN:0-0", label: "中文", language: "zh-CN", type: "native" };
    let reply;
    const host = { id: "hist", lastError: null, sendMessage(message, callback) {
      assert.equal(this, host);
      assert.equal(message.contextKey, contextKey);
      if (message.type === "BILAYER_GET_BILIBILI_CONTEXT") {
        callback({ ok: true, contextKey, mediaId, watchId: "BV1TEST00001", cid: pageNumber + 100, page: pageNumber, tracks: [track] });
      } else if (message.type === "BILAYER_FETCH_BILIBILI_SUBTITLE") {
        assert.equal(message.mediaId, mediaId);
        assert.equal(message.trackKey, track.key);
        reply = callback;
      }
    } };
    const adapter = bilibili.createBilibiliAdapter({ runtime: { runtime: host }, pageWindow: window, pageDocument: document });
    try {
      adapter.requestTracks();
      const abort = new AbortController();
      const result = adapter.loadTrack(track, { signal: abort.signal });
      if (outcome === "abort") abort.abort();
      if (outcome === "lastError") host.lastError = { message: "failed host request" };
      reply?.({ ok: true, text: "正文", contentType: "application/json", status: 200 });
      if (outcome === "abort") await assert.rejects(result, { name: "AbortError" });
      else if (outcome === "lastError") await assert.rejects(result, (error) => error.readDiagnostic?.reason === "request_failed");
      else assert.equal((await result).text, "正文");
    } finally { adapter.dispose(); }
  }
});

test("D052 ac33a706 2eb7b20c subtitle CDN requests omit credentials and fail closed on redirect or body error", async () => {
  for (const encoding of ["plain", "escaped"]) for (const outcome of ["body", "redirect", "body-error"]) {
    const calls = [];
    const normalized = "https://assets.nflxvideo.net/a.vtt?a=1&b=2";
    const raw = encoding === "plain" ? normalized : " https:\\/\\/assets.nflxvideo.net\\/a.vtt?a=1&amp;b=2 ";
    const { provider } = fetchGraph.run({ fetch: async (url, options) => {
      calls.push({ url, options });
      if (outcome === "redirect" && options.redirect === "error") throw Error("redirect blocked");
      return { url, ok: true, status: 200, headers: new Headers({ "content-type": "text/vtt" }), async text() {
        if (outcome === "body-error") throw Error("body failed");
        return "WEBVTT";
      } };
    } }).modules;
    const result = provider.fetchSubtitle(raw);
    if (outcome === "body") assert.equal((await result).text, "WEBVTT");
    else await assert.rejects(result, new RegExp(outcome === "redirect" ? "redirect blocked" : "body failed"));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, normalized);
    assert.equal(calls[0].options.credentials, "omit");
    assert.equal(calls[0].options.redirect, "error");
  }
});

test("D052 ac33a706 2eb7b20c Netflix fallback requires current non-aborted background failure", async () => {
  for (const mode of ["background", "fallback", "abort-before", "abort-late", "untrusted"]) {
    const { document, window } = createDom({ href: "https://www.netflix.com/watch/42" });
    const feed = (data) => {
      for (const listener of window.listeners.get("message") ?? []) listener({ source: window, origin: window.location.origin, data: { source: "bilayer-bridge", ...data } });
    };
    const events = [];
    window.postMessage = (message) => {
      if (message.type !== "load-subtitle") return;
      events.push("page");
      queueMicrotask(() => feed({ type: "load-subtitle-result", requestId: message.requestId, ok: true, status: 200, contentType: "text/vtt", text: "page body" }));
    };
    let reply;
    const runtime = { runtime: { sendMessage(message, callback) { assert.equal(message.type, "BILAYER_FETCH_SUBTITLE"); events.push("background"); reply = callback; } } };
    const { netflix } = fetchGraph.run({ document, window }).modules;
    const adapter = netflix.createNetflixAdapter({ runtime, pageWindow: window, pageDocument: document });
    try {
      const track = { trackId: "en", bcp47: "en", url: `https://${mode === "untrusted" ? "untrusted.invalid" : "assets.nflxvideo.net"}/captions.vtt` };
      const reports = [];
      adapter.observePageData((report) => reports.push(report));
      feed({ payload: { movieId: "42", playerApi: true, tracks: [track], activeTrack: track, selectionKnown: true } });
      const abort = new AbortController();
      if (mode === "abort-before") abort.abort();
      const result = adapter.loadTrack(reports[0].tracks[0], { signal: abort.signal });
      if (mode === "abort-late") abort.abort();
      reply?.(mode === "fallback" ? { ok: false, status: 503 } : { ok: true, status: 200, contentType: "text/vtt", text: "background body" });
      if (mode.startsWith("abort")) await assert.rejects(result, { name: "AbortError" });
      else if (mode === "untrusted") await assert.rejects(result, (error) => error.readDiagnostic.reason === "subtitle_url_untrusted");
      else assert.equal((await result).text, mode === "fallback" ? "page body" : "background body");
      assert.deepEqual(events, mode === "fallback" ? ["background", "page"] : ["background", "abort-late"].includes(mode) ? ["background"] : []);
    } finally { adapter.dispose(); }
  }
});

test("D052 ac33a706 2eb7b20c Netflix page bridge fetch fails closed and cannot publish late cancelled bodies", async () => {
  for (const url of ["https://assets.nflxvideo.net/captions.vtt", "/text.vtt", "https://unrelated.invalid/captions.vtt"]) {
    for (const event of ["complete", "redirect", "cancel"]) {
      const { document, window } = createDom({ href: "https://www.netflix.com/watch/42" });
      Object.assign(window.location, { pathname: "/watch/42" });
      window.document = document;
      const outputs = [], fetches = [];
      window.postMessage = (message) => outputs.push(message);
      const dispatch = (data) => {
        for (const fn of window.listeners.get("message") ?? []) fn({ source: window, origin: window.location.origin, data: { source: "bilayer-bridge", ...data } });
      };
      const body = defer();
      const { netflixBridge } = fetchGraph.run({ window, document, JSON: { parse: JSON.parse, stringify: JSON.stringify }, fetch: async (href, options) => {
        fetches.push({ href, options });
        if (event === "redirect" && options.redirect === "error") throw Error("redirect denied");
        return { ok: true, status: 200, headers: new Headers({ "content-type": "text/vtt" }), text: () => body.promise };
      } }).modules;
      netflixBridge.installNetflixPageBridge();
      try {
        dispatch({ type: "load-subtitle", requestId: "history-1", url });
        await Promise.resolve();
        if (event === "cancel") dispatch({ type: "cancel-netflix-request", requestId: "history-1" });
        body.resolve("caption body");
        await flush();
        const accepted = !url.includes("unrelated");
        const replies = outputs.filter(({ type }) => type === "load-subtitle-result");
        assert.equal(fetches.length, Number(accepted));
        if (accepted) {
          const [{ href, options }] = fetches;
          assert.equal(href, new URL(url, window.location.href).href);
          assert.equal(options.credentials, "omit");
          assert.equal(options.redirect, "error");
          assert.equal(options.signal.aborted, event === "cancel");
        }
        assert.deepEqual(replies.map(({ ok, text }) => [ok, text]), !accepted || event === "redirect" ? [[false, undefined]] : event === "cancel" ? [] : [[true, "caption body"]]);
      } finally { dispatch({ type: "dispose-netflix-bridge" }); }
    }
  }
});

test("D054 dfb61112 read failures reach a terminal unread state even before resolved media identity", async () => {
  for (const stage of ["player", "subtitle", "invented"]) for (const reason of ["request_failed", "http_error", "raw-provider-message"]) {
    const p = await page({}, { siteId: "bilibili", href: "https://www.bilibili.com/video/BV1TEST00001?p=1" });
    p.reportUnread([], { readDiagnostic: { stage, reason, url: "https://private.invalid/" } });
    await flush();
    assert.equal(p.state().subtitleAvailability, "unread", `${stage}/${reason}`);
    const diagnostic = p.state().subtitleReadDiagnostic;
    const allowed = stage !== "invented" && reason !== "raw-provider-message";
    assert.deepEqual(plain(diagnostic ?? null), allowed ? { stage, reason } : null);
    p.dispose();
  }
});

test("D054 dfb61112 Bilibili adapter converts failed context transport into unread before identity and clears it on retry", async () => {
  const href = "https://www.bilibili.com/video/BV1TEST00001?p=1";
  for (const failure of ["throw", "lastError", "HTTP", "malformed"]) {
    const p = await page({}, { siteId: "bilibili", href });
    const { document, window } = createDom({ href });
    window.postMessage = () => {};
    const { bilibili } = fetchGraph.run({ document, window }).modules;
    let next = failure;
    const transport = { id: "history", lastError: null, sendMessage(message, reply) {
      if (message.type !== "BILAYER_GET_BILIBILI_CONTEXT") return;
      if (next === "throw") throw Error("private transport detail");
      if (next === "HTTP") return reply({ ok: false, readDiagnostic: { stage: "player", reason: "http_error", httpStatus: 503, body: "private transport detail" } });
      if (next === "lastError") {
        transport.lastError = { message: "private transport detail" };
        try { return reply(); } finally { transport.lastError = null; }
      }
      if (next === "malformed") return reply("private transport detail");
      return reply({ ok: true, contextKey: message.contextKey, mediaId: "bilibili:BV1TEST00001:42", cid: 42, tracks: [] });
    } };
    const adapter = bilibili.createBilibiliAdapter({ runtime: { runtime: transport }, pageWindow: window, pageDocument: document });
    try {
      adapter.observePageData(({ tracks, ...facts }) => {
        if (facts.mediaId) {
          assert.equal(facts.mediaId, "bilibili:BV1TEST00001:42");
          p.announceBilibili(42, tracks, facts);
        } else p.report(tracks, facts);
      });
      adapter.requestTracks();
      await flush();
      assert.equal(p.state().subtitleAvailability, "unread", failure);
      const expected = failure === "HTTP" ? { stage: "player", reason: "http_error", httpStatus: 503 } : { stage: "background", reason: "request_failed" };
      assert.deepEqual(plain(p.state().subtitleReadDiagnostic), expected, failure);
      assert.ok(!JSON.stringify(p.state()).includes("private transport detail"));
      next = "success";
      adapter.requestTracks({ force: true });
      await flush();
      assert.equal(p.state().subtitleAvailability, "none", failure);
      assert.equal(p.state().subtitleReadDiagnostic ?? null, null, failure);
    } finally { adapter.dispose(); p.dispose(); }
  }
});

test("D054 dfb61112 a rejected cue body settles its own line without erasing the peer or leaking diagnostics", async () => {
  for (const track of [english, french]) for (const order of ["fail-first", "peer-first"]) {
    const p = await page({ myLanguage: "fr", secondSubtitle: { kind: "native" } });
    const failing = defer(), peer = defer();
    const role = track === english ? "first" : "second";
    const statusKey = role === "first" ? "primary" : "secondary";
    p.queueLoad(track.key, failing.promise);
    p.queueLoad(track === english ? french.key : english.key, peer.promise);
    p.report([english, french]);
    await flush();
    const reject = () => failing.reject(Object.assign(Error("private URL and body"), { readDiagnostic: {
      stage: "subtitle", reason: "http_error", httpStatus: 503, body: "private URL and body",
    } }));
    const accept = () => peer.resolve([{ startMs: 0, endMs: 3000, text: "Peer survives" }]);
    for (const event of order === "fail-first" ? [reject, accept] : [accept, reject]) { event(); await flush(); }
    assert.equal(p.pageState().readiness, "bodyFailed");
    assert.equal(p.state().subtitleAvailability, "available");
    assert.equal(p.state().resolved[role].status, "error");
    assert.deepEqual(plain(p.state().loadStatus[statusKey]), {
      cueCount: 0, error: "subtitle_unavailable", readDiagnostic: { stage: "subtitle", reason: "http_error", httpStatus: 503 },
    });
    const peerCues = role === "first" ? p.frame().secondaryCues : p.frame().primaryCues;
    assert.equal(peerCues[0]?.text, "Peer survives");
    assert.ok(!JSON.stringify(p.state()).includes("private URL and body"));
    p.dispose();
  }
});

test("D059 d00a2ec1 late content cache reads cannot project old source text or start stale translation", async () => {
  for (const late of ["old-first", "old-last", "old-failure"]) {
    const reads = [];
    const p = await page({ secondSubtitle: { kind: "ai" } }, { cueReader: (request, reply) => reads.push({ request, reply }) });
    p.hold();
    p.setCues(english.key, [{ startMs: 0, endMs: 3000, text: "Old source" }]);
    p.setCues(french.key, [{ startMs: 0, endMs: 3000, text: "New source" }]);
    p.report([english, french]);
    p.emit(english.key);
    await waitFor(() => reads.some(({ request }) => request.sourceTrackKey === english.key), "old source cache read");
    const old = reads.find(({ request }) => request.sourceTrackKey === english.key);
    p.emit(french.key);
    await waitFor(() => reads.some(({ request }) => request.sourceTrackKey === french.key), "replacement source cache read");
    const current = reads.find(({ request }) => request.sourceTrackKey === french.key);
    assert.notEqual(current.request.sourceVersion, old.request.sourceVersion);
    assert.equal(p.translations.length, 0);
    const releaseOld = () => old.reply(late === "old-failure" ? { ok: false, errorCode: "unavailable" } : { ok: true, rows: [{ id: "0", text: "旧译文" }] });
    if (late === "old-first") {
      releaseOld();
      await flush();
      assert.ok(!p.frame()?.secondaryCues?.length);
    }
    current.reply({ ok: true, rows: [{ id: "0", text: "新译文" }] });
    await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "新译文", "replacement cue projection");
    if (late !== "old-first") releaseOld();
    await flush();
    assert.equal(p.frame().secondaryCues[0].text, "新译文");
    assert.equal(p.translations.length, 0);
    p.dispose();
  }
});

test("D065 3d181e55 634f5263 094ca2a3 extension invalidation fences late bodies and later host events", async () => {
  for (const loss of ["missing-id", "sync-throw", "rejected-promise"]) for (const order of ["route-first", "body-first"]) {
    const p = await page({ secondSubtitle: { kind: "off" } });
    const body = defer();
    p.queueLoad(english.key, body.promise);
    p.report([english]);
    await flush();
    if (loss === "missing-id") delete p.runtime.runtime.id;
    if (loss === "sync-throw") p.runtime.runtime.sendMessage = () => { throw Error("Extension context invalidated."); };
    if (loss === "rejected-promise") p.runtime.runtime.sendMessage = () => Promise.reject(Error("Extension context invalidated."));
    p.parameters('{"temperature":0.7}');
    await flush();
    assert.deepEqual([p.stats.unmounts, p.stats.buttonDisposals, p.stats.promptDisposals, p.stats.columnDisposals], [1, 1, 1, 1], loss);
    assert.equal(p.video.__handlers, null);
    assert.equal(p.state(), undefined);
    const before = [p.frames.length, p.sends.length, p.stats.mounts];
    const late = () => body.resolve([{ startMs: 0, endMs: 1000, text: "late" }]);
    const route = () => { p.go("https://www.netflix.com/watch/99"); p.report([english]); };
    for (const event of order === "route-first" ? [route, late] : [late, route]) { event(); await flush(); }
    await p.advance(30000);
    assert.deepEqual([p.frames.length, p.sends.length, p.stats.mounts], before, `${loss}/${order}`);
  }
});

test("D065 3d181e55 634f5263 094ca2a3 invalid native replies remove mounted DOM and keep captured events inert", async () => {
  for (const nativeMenu of [false, true]) for (const loss of ["id", "callback", "promise"]) {
    const guidance = { entrySeen: false, settingsSeen: false, panelSeen: false, aiPromptCount: 0 };
    let armed = false;
    const p = await openSurfaces({ nativeMenu, guidance, sendMessage(message, reply, runtime) {
      if (armed && loss === "promise") return Promise.reject(Error("Extension context invalidated."));
      if (armed && loss === "callback") {
        runtime.lastError = { message: "Extension context invalidated." };
        try { return reply(undefined); } finally { runtime.lastError = null; }
      }
      if (message.type === "BILAYER_GET_CONTENT_SITE_ACCESS") return reply({ ok: true, granted: true });
      if (message.type === "BILAYER_READ_GUIDANCE" || message.type === "BILAYER_MARK_GUIDANCE") return reply({ ok: true, guidance });
      return reply({ ok: true });
    } });
    try {
      p.tick();
      await p.settle();
      if (!nativeMenu) p.openMenu();
      await p.settle();
      const host = nativeMenu ? "native-subtitle-column" : "bilayer-player-quick-menu-portal";
      const panel = p.byId(host);
      assert.ok(panel, host);
      if (!nativeMenu) assert.equal(panel.style.visibility, "visible");
      const ids = [host, "bilayer-player-settings-slot", "bilayer-player-settings-button", "bilayer-host", "bilayer-playback-prompt"];
      const captured = p.captureLate();
      assert.ok(captured.reports.length && captured.geometries.length);
      if (!nativeMenu) assert.ok(captured.settingsClicks.length, "a rendered settings action must be captured before invalidation");
      armed = true;
      if (loss === "id") delete p.runtime.id;
      p.storageChange({ providers: [] });
      await p.settle();
      for (const id of ids) assert.equal(p.byId(id), null, `${loss}/${id}`);
      assert.equal(panel.isConnected, false);
      assert.deepEqual(p.subscriptionCounts(), { reports: 0, geometries: 0 });
      const sends = p.sends.length;
      assert.ok(p.deliverLate() >= 2);
      p.openMenu();
      p.tick();
      await p.settle();
      for (const id of ids) assert.equal(p.byId(id), null, `${loss}/${id}`);
      assert.equal(p.sends.length, sends);
    } finally { p.dispose(); }
  }
});

test("D067 d9247cb3 b95bd092 794a7ac6 notice lifetime is measured from exposure under mixed host events", async () => {
  for (const kind of ["unread", "none"]) for (const order of orders) {
    const p = await page({ secondSubtitle: { kind: "off" }, guidance: { entrySeen: true } });
    p.answerReadiness({ unreadNotice: "[unread]", noSubtitlesNotice: "[none]" });
    await flush();
    const report = () => kind === "unread" ? p.reportUnread() : p.report([]);
    const expected = kind === "unread" ? "[unread]" : "playbackStatusNoneTitle";
    const events = [() => p.fireGeometry(), () => { p.video.pause(); p.video.emit("seeked"); }, report];
    report();
    for (const event of order) { await p.advance(1500); events[event](); assert.equal(p.notice()?.text, expected); }
    await p.advance(499);
    assert.equal(p.notice()?.text, expected);
    await p.advance(1);
    assert.equal(p.notice(), null);
    for (const event of [...order].reverse()) events[event]();
    assert.equal(p.notice(), null);
    p.next();
    await p.advance(500);
    p.answerReadiness({ unreadNotice: "[unread]", noSubtitlesNotice: "[none]" });
    await flush();
    report();
    assert.equal(p.notice()?.text, expected);
    p.dispose();
    const frames = p.frames.length;
    await p.advance(5001);
    assert.equal(p.frames.length, frames);
  }
});

test("D068 086fc8a3 ff7ca292 real demand grants obey the persisted cap and late replies cannot replace cost", async () => {
  for (const closeBeforeReply of [false, true]) for (const initial of [0, 2, 3]) {
    const stored = { guidance: { entrySeen: true, aiPromptCount: initial } };
    const makeWorker = () => createWorker(async () => assert.fail("guidance is local"), stored, true, stored);
    const worker = makeWorker();
    const pending = [];
    const read = async () => (await makeWorker()({ type: "BILAYER_READ_GUIDANCE" }, sender)).guidance;
    const p = await page({ secondSubtitle: { kind: "auto" }, configured: false }, {
      guidanceHandler(message, reply) {
        const result = worker(message, sender);
        if (message.type === "BILAYER_CLAIM_AI_PROMPT") pending.push({ result, reply });
        else void result.then(reply);
      },
    });
    p.report([english]);
    await p.advance(1000);
    await waitFor(() => pending.length === 1, "first demand claim");
    const [first] = pending;
    const grant = await first.result;
    assert.equal(grant.ok, true);
    assert.equal(grant.allowed, initial < 3);
    assert.equal((await read()).aiPromptCount, initial);
    p.answerReadiness({ configured: true });
    await waitFor(() => p.prompt()?.title === "playbackAiCostTitle", "cost prompt");
    const cost = p.prompt();
    if (closeBeforeReply) { cost.close(); await p.advance(500); await flush(); }
    const visibleBeforeReply = [...p.promptKeys()];
    first.reply(grant);
    await flush();
    assert.deepEqual([...p.promptKeys()], visibleBeforeReply, "a blocked or stale claim never flashes a demand card");
    if (closeBeforeReply) assert.notEqual(p.prompt()?.title, "promptAiDemand");
    else { assert.equal(p.prompt()?.key, cost.key); cost.close(); }
    assert.equal((await read()).aiPromptCount, initial, "cost and stale delivery never charge demand");
    const settles = () => p.guidance().filter(({ type }) => type === "BILAYER_RELEASE_AI_PROMPT" || type === "BILAYER_RECORD_AI_PROMPT_EXPOSURE");
    assert.deepEqual(settles().map(({ type }) => type), initial < 3 ? ["BILAYER_RELEASE_AI_PROMPT"] : []);
    p.answerReadiness({ configured: false, cacheIdentity: null });
    await p.advance(500);
    await waitFor(() => pending.length === 2, "fresh demand claim");
    const retry = pending[1];
    const decision = await retry.result;
    assert.equal(decision.ok, true);
    assert.equal(decision.allowed, initial < 3);
    p.result.context.holdPromptExposure = true;
    retry.reply(decision);
    await p.advance(500);
    await flush();
    assert.equal(p.prompt()?.title === "promptAiDemand", decision.allowed);
    assert.equal(p.promptKeys().filter((key) => key?.startsWith("aiDemand:")).length, Number(decision.allowed));
    assert.equal((await read()).aiPromptCount, initial, "preparing a prompt does not count as exposure");
    const observe = p.prompt()?.exposure?.observe;
    observe?.();
    observe?.();
    await flush();
    assert.equal(settles().filter(({ type }) => type === "BILAYER_RECORD_AI_PROMPT_EXPOSURE").length, Number(decision.allowed));
    assert.equal((await read()).aiPromptCount, Math.min(initial + 1, 3));
    p.dispose();
  }
});

test("D068 086fc8a3 ff7ca292 a silent claim times out and its eventual reply cannot display or count", async () => {
  const store = { guidance: { entrySeen: true, aiPromptCount: 2 } };
  const worker = createWorker(async () => assert.fail("guidance is local"), store, true, store);
  const held = [];
  const p = await page({ secondSubtitle: { kind: "auto" }, configured: false }, {
    guidanceHandler(message, reply) {
      const result = worker(message, sender);
      if (message.type === "BILAYER_CLAIM_AI_PROMPT") held.push({ result, reply });
      else void result.then(reply);
    },
  });
  p.report([english]);
  await p.advance(1000);
  await waitFor(() => held.length === 1, "initial claim");
  const grant = await held[0].result;
  assert.equal(grant.allowed, true);
  await p.advance(16_000);
  await waitFor(() => held.length === 2, "claim after the local reply deadline");
  held[0].reply(grant);
  await flush();
  assert.equal((await held[1].result).retryable, true, "the original reservation still holds the slot");
  assert.equal(store.guidance.aiPromptCount, 2);
  assert.equal(p.promptKeys().some((key) => key?.startsWith("aiDemand:")), false);
  assert.equal(p.guidance().some(({ type }) => type === "BILAYER_RECORD_AI_PROMPT_EXPOSURE"), false);
  p.dispose();
});
