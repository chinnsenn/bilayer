import { test, vi } from "vitest";
import assert from "node:assert/strict";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";
const graph = await prepareModuleGraph({
  modules: {
    adapter: new URL("../../extension/src/content/netflixAdapter.ts", import.meta.url),
    bridge: new URL("../../extension/src/page/netflix-page-bridge.ts", import.meta.url),
    coordinator: new URL("../../extension/src/content/playbackCoordinator.ts", import.meta.url),
    loading: new URL("../../extension/src/content/subtitleLoading.ts", import.meta.url),
    arbiter: new URL("../../extension/src/content/promptArbiter.ts", import.meta.url),
    store: new URL("../../extension/src/content/subtitleStore.ts", import.meta.url),
    sourcePolicy: new URL("../../extension/src/subtitleSourcePolicy.ts", import.meta.url),
    state: new URL("../../extension/src/content/playbackState.ts", import.meta.url),
    defaults: new URL("../../extension/src/settingsDefaults.ts", import.meta.url)
  },
  stubs: [{ specifier: /^wxt\/utils\/inject-script$/, code: "export async function injectScript() {}" }]
});
const plain = (value) => JSON.parse(JSON.stringify(value));
const forcedOff = {
  trackId: "T:2:0;1;ko;1;1;0;0;", bcp47: "ko", displayName: "關閉",
  trackType: "PRIMARY", rawTrackType: "SUBTITLES", isNoneTrack: false,
  isForcedNarrative: true, isImageBased: false, source: "player-api"
};
const traditionalChinese = { trackId: "zh-Hant", bcp47: "zh-Hant", displayName: "繁體中文", source: "player-api" };
function publishForcedSelection(h, activeTrack = forcedOff, selectionKnown = true) {
  h.win.postMessage({ source: "bilayer-bridge", payload: {
    playerApi: true, movieId: "42", selectionKnown, activeTrack,
    audioLanguage: "ko", siteLanguage: "zh-Hant", tracks: [forcedOff, h.ja, traditionalChinese]
  } });
}
function harness({ initial = "ja", install = true, exposeUrl = true, runtime = undefined, movieMetadata, videoMetadata, appState } = {}) {
  const listeners = new Map();
  const native = new Map();
  const styles = [];
  const messages = [];
  const transitions = [];
  const repository = {};
  const ja = { trackId: "ja", bcp47: "ja", displayName: "日本語", source: "player-api" };
  const en = { trackId: "en", bcp47: "en", displayName: "English", source: "player-api" };
  const off = { trackId: "off", isNoneTrack: true, displayName: "Desactivado" };
  const initialTracks = { off, unknown: undefined, ja };
  let current = initialTracks[initial];
  let movie = "42";
  const player = {
    getTimedTextTrack: () => current,
    getTimedTextTrackList: () => [off, ja, en],
    getMovieId: () => movie,
    getMovieMetadata: () => typeof movieMetadata === "function" ? movieMetadata() : movieMetadata,
    getVideoMetadata: () => videoMetadata,
    getAudioTrack: () => ({ bcp47: "ja" }),
    addEventListener(type, callback) {
      (native.get(type) ?? native.set(type, new Set()).get(type)).add(callback);
    },
    removeEventListener(type, callback) {
      native.get(type)?.delete(callback);
    },
    setTimedTextTrack(track) {
      current = track;
      transitions.push(track.trackId);
      if (exposeUrl)
        repository[track.trackId] = {
          type: "timedtext",
          trackId: track.trackId,
          urls: [{ url: `https://assets.nflxvideo.net/${track.trackId}.vtt` }]
        };
      for (const callback of native.get("timedtexttrackchanged") ?? []) callback();
    }
  };
  const attrs = new Map();
  const doc = {
    documentElement: {
      lang: "es",
      setAttribute: (k, v) => attrs.set(k, v),
      removeAttribute: (k) => attrs.delete(k),
      append(node) {
        styles.push(node);
      }
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
    createElement: (tag) => ({
      tagName: tag,
      style: {},
      remove() {
        this.removed = true;
      }
    })
  };
  const fetches = [];
  const responses = [];
  const fetch = async (url, options) => {
    fetches.push({ url, options });
    const response = {
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "text/vtt" }),
      text: async () => "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nhello",
      clone() {
        return this;
      }
    };
    const next = responses.shift();
    return next ? await next(response) : response;
  };
  const win = {
    location: { href: "https://www.netflix.com/watch/42", origin: "https://www.netflix.com", pathname: "/watch/42" },
    document: doc,
    fetch,
    addEventListener(type, callback) {
      (listeners.get(type) ?? listeners.set(type, new Set()).get(type)).add(callback);
    },
    removeEventListener(type, callback) {
      listeners.get(type)?.delete(callback);
    },
    postMessage(message) {
      messages.push(message);
      for (const callback of [...(listeners.get("message") ?? [])]) callback({ source: win, origin: win.location.origin, data: message });
    },
    netflix: {
      appContext: {
        state: {
          playerApp: {
            getAPI: () => ({ videoPlayer: { getAllPlayerSessionIds: () => ["s"], getVideoPlayerBySessionId: () => player } }),
            getState: () => appState ?? ({ videoPlayer: { cadmiumPlayerRepository: { playersById: { s: repository } } } })
          }
        }
      }
    }
  };
  class XHR {
    open() {}
    send() {}
    addEventListener() {}
    removeEventListener() {}
  }
  const { modules } = graph.run({
    window: win,
    document: doc,
    setTimeout, clearTimeout, setInterval, clearInterval, Date,
    location: win.location,
    fetch,
    XMLHttpRequest: XHR,
    JSON: { parse: JSON.parse, stringify: JSON.stringify },
    performance: { getEntriesByType: () => [] },
    MutationObserver: undefined
  });
  const adapter = modules.adapter.createNetflixAdapter({ pageWindow: win, pageDocument: doc, runtime });
  if (install) modules.bridge.installNetflixPageBridge();
  return {
    adapter,
    modules,
    win,
    doc,
    native,
    messages,
    transitions,
    styles,
    fetches,
    responses,
    repository,
    ja,
    en,
    off,
    current: () => current,
    setCurrentSilently(track) {
      current = track;
    },
    external(track) {
      current = track;
      for (const callback of native.get("timedtexttrackchanged") ?? []) callback();
    },
    route(id) {
      movie = id;
      win.location.href = `https://www.netflix.com/watch/${id}`;
      win.location.pathname = `/watch/${id}`;
    }
  };
}
test("indexed Netflix parent metadata is published as a series and clears on a stale route switch", () => {
  const state = { videoPlayer: { videoMetadata: { 42: {
    getCurrentVideo() { return { _video: { id: 42, episodeId: 42, title: "Episode title" } }; },
    _metadataObject: { video: { id: 80192098, type: "show", title: "La casa de papel",
      synopsis: "SPOILER_DESCRIPTION", cast: ["PRIVATE_CAST"] } }
  } } } };
  const h = harness({ appState: state });
  try {
    h.adapter.observePageData(() => {});
    const published = h.messages.find(message => message.source === "bilayer-bridge" && message.payload?.work)?.payload;
    assert.deepEqual(plain(published.work), { netflixId: "80192098", netflixKind: "series",
      title: "La casa de papel", titles: ["La casa de papel"] });
    const context = h.adapter.mediaContext();
    assert.equal(context.mediaId, "netflix:42");
    assert.equal(context.netflixId, "80192098");
    assert.equal(context.netflixKind, "series");
    assert.equal(context.title, "La casa de papel");
    assert.equal(JSON.stringify(published).includes("Episode title"), false);
    assert.equal(JSON.stringify(published).includes("SPOILER_DESCRIPTION"), false);
    assert.equal(JSON.stringify(published).includes("PRIVATE_CAST"), false);
    state.videoPlayer.videoMetadata[43] = state.videoPlayer.videoMetadata[42];
    h.route("43");
    assert.equal(h.adapter.mediaContext().mediaId, "netflix:43");
    assert.equal(h.adapter.mediaContext().netflixId, undefined, "a prior episode's work must not leak across navigation");
  } finally { h.adapter.dispose(); }
});

test("the dedicated Netflix bridge reply carries safe plot only for the active watch", async () => {
  const h = harness({ movieMetadata: { videoId: "42", series: { id: "80192098", synopsis: "Work overview", seasons: [
    { seq: 1, episodes: [{ id: "41", seq: 1, synopsis: "Previous episode" }, { id: "42", seq: 2, synopsis: "Current spoiler" }] },
  ] } } });
  try {
    assert.deepEqual(plain(await h.adapter.readEpisodePlot()), {
      netflixId: "80192098", netflixKind: "series", overview: "Work overview", previous: "Previous episode",
      position: { season: 1, episode: 2 },
    });
    assert.equal(JSON.stringify(h.adapter.mediaContext()).includes("Work overview"), false);
    assert.equal(JSON.stringify(h.messages.find(message => message.payload?.work)).includes("Work overview"), false);
    assert.equal(JSON.stringify(h.messages).includes("Current spoiler"), false);
    h.route("43");
    assert.equal(await h.adapter.readEpisodePlot(), undefined);
  } finally { h.adapter.dispose(); }
});

for (const metadata of [{ videoId: "99", seriesId: "80192098", seriesTitle: "Other episode" },
  { videoId: "42", seriesId: "42", seriesTitle: "Episode disguised as series" }, { videoId: "42", title: "Episode only" }]) {
  test(`synthetic unmatched/episode-only metadata never projects a Netflix series: ${JSON.stringify(metadata)}`, () => {
    const h = harness({ movieMetadata: metadata });
    try {
      h.adapter.observePageData(() => {});
      assert.equal(h.adapter.mediaContext().netflixId, undefined);
      assert.equal(h.messages.some(message => message.source === "bilayer-bridge" && message.payload?.work), false);
    } finally { h.adapter.dispose(); }
  });
}

test("a throwing movie getter leaves the video getter available for parent series metadata", () => {
  const h = harness({ movieMetadata: () => { throw new Error("unavailable metadata getter"); },
    videoMetadata: { movieId: "42", show: { id: "80192098", type: "show", title: "La casa de papel" } } });
  try {
    h.adapter.observePageData(() => {});
    assert.equal(h.adapter.mediaContext().netflixId, "80192098");
    assert.equal(h.adapter.mediaContext().title, "La casa de papel");
  } finally { h.adapter.dispose(); }
});

for (const type of ["movie", "special"]) test(`verified ${type} metadata uses its own watch id and never shares another video's identity`, () => {
  const h = harness({ movieMetadata: { videoId: "42", type, title: "日本語の映画", originalTitle: "Movie",
    year: 2026, originalLanguage: "ja", episodeCount: 1, description: "SPOILER", account: "PRIVATE" } });
  try {
    h.adapter.observePageData(() => {});
    const published = h.messages.find(message => message.source === "bilayer-bridge" && message.payload?.work)?.payload;
    assert.deepEqual(plain(published.work), { netflixId: "42", netflixKind: "standalone", title: "日本語の映画",
      titles: ["日本語の映画", "Movie"], year: 2026, originalLanguage: "ja", episodeCount: 1 });
    assert.equal(h.adapter.mediaContext().netflixId, "42");
    assert.equal(h.adapter.mediaContext().netflixKind, "standalone");
    assert.equal(h.adapter.mediaContext().year, 2026);
    assert.equal(JSON.stringify(published).includes("SPOILER"), false);
    assert.equal(JSON.stringify(published).includes("PRIVATE"), false);
    h.route("43");
    assert.equal(h.adapter.mediaContext().netflixId, undefined);
    assert.equal(h.adapter.mediaContext().netflixKind, undefined);
  } finally { h.adapter.dispose(); }
});

test("parent series clues survive both bridge boundaries without episode titles or private metadata", () => {
  const h = harness({ movieMetadata: { videoId: "42", title: "Episode title", show: { id: "80192098", title: "政界怪盗",
    originalTitle: "ポリティカルパン", titles: ["PoliticaLupin"], year: { value: 2026 },
    originalLanguage: "ja", seasonCount: 1, episodeCount: 10, description: "SPOILER" } } });
  try {
    h.adapter.observePageData(() => {});
    const context = h.adapter.mediaContext();
    assert.equal(context.netflixKind, "series");
    assert.equal(context.title, "政界怪盗");
    assert.deepEqual(plain(context.titles), ["政界怪盗", "ポリティカルパン", "PoliticaLupin"]);
    assert.equal(context.year, 2026);
    assert.equal(context.originalLanguage, "ja");
    assert.equal(context.seasonCount, 1);
    assert.equal(context.episodeCount, 10);
    assert.equal(JSON.stringify(context).includes("Episode title"), false);
    assert.equal(JSON.stringify(context).includes("SPOILER"), false);
  } finally { h.adapter.dispose(); }
});

for (const metadata of [{ videoId: "99", type: "movie", title: "Other movie" },
  { videoId: "42", type: "movie", seriesId: "42" }, { videoId: "42", type: "episode", title: "Episode" }]) {
  test(`unverified or parent-conflicting standalone metadata stays unrecognized: ${JSON.stringify(metadata)}`, () => {
    const h = harness({ movieMetadata: metadata });
    try {
      h.adapter.observePageData(() => {});
      assert.equal(h.adapter.mediaContext().netflixId, undefined);
      assert.equal(h.messages.some(message => message.source === "bilayer-bridge" && message.payload?.work), false);
    } finally { h.adapter.dispose(); }
  });
}

test("invalid optional clues are omitted while the verified standalone identity remains usable", () => {
  const h = harness({ movieMetadata: { videoId: "42", type: "movie", title: "Film", year: 99999,
    seasonCount: -1, episodeCount: 1.5, originalLanguage: "private account", titles: ["Film", { account: "PRIVATE" }] } });
  try {
    h.adapter.observePageData(() => {});
    const published = h.messages.find(message => message.source === "bilayer-bridge" && message.payload?.work)?.payload;
    assert.deepEqual(plain(published.work), { netflixId: "42", netflixKind: "standalone", title: "Film", titles: ["Film"] });
    assert.equal(h.adapter.mediaContext().originalLanguage, "ja", "verified audio language is a fallback clue");
    assert.equal(JSON.stringify(published).includes("PRIVATE"), false);
  } finally { h.adapter.dispose(); }
});

for (const work of [{ netflixId: "42", netflixKind: "series" }, { netflixId: "43", netflixKind: "standalone" },
  { netflixId: "42" }, { netflixId: "80192098", netflixKind: "unknown" }]) {
  test(`adapter rejects work clues without valid binding granularity: ${JSON.stringify(work)}`, () => {
    const h = harness({ install: false });
    try {
      h.win.postMessage({ source: "bilayer-bridge", payload: { playerApi: true, movieId: "42", tracks: [h.ja], work } });
      assert.equal(h.adapter.mediaContext().netflixId, undefined);
    } finally { h.adapter.dispose(); }
  });
}

test("late subscribers receive canonical metadata without signed URLs or payloads", () => {
  const h = harness();
  const reports = [];
  h.adapter.observePageData((report) => reports.push(report));
  assert.equal(h.adapter.capabilities, "L2");
  assert.equal(h.adapter.mediaContext().mediaId, "netflix:42");
  assert.deepEqual(plain(reports[0].tracks.map(({ key, origin, format }) => ({ key, origin, format }))), [
    { key: "netflix:ja", origin: "human", format: "text" },
    { key: "netflix:en", origin: "human", format: "text" }
  ]);
  assert.equal(reports[0].payload, undefined);
  assert.equal(JSON.stringify(reports[0]).includes("nflxvideo"), false);
  h.adapter.dispose();
});
test("Netflix republishes the same tracks and restores the first subtitle after returning from browse", async () => {
  const h = harness();
  let currentTracks = [];
  h.adapter.observePageData((report) => { currentTracks = report.tracks; });
  try {
    assert.equal((await h.adapter.nativeSelection.read()).trackKey, "netflix:ja");
    h.win.location.href = "https://www.netflix.com/browse";
    h.win.location.pathname = "/browse";
    assert.equal(h.adapter.requestTracks(), false);
    currentTracks = [];
    h.route("42");
    assert.equal(h.adapter.requestTracks(), true);
    assert.deepEqual(plain(currentTracks.map((track) => track.key)), ["netflix:ja", "netflix:en"]);
    assert.equal((await h.adapter.nativeSelection.read()).trackKey, "netflix:ja");
    const response = await h.adapter.loadTrack(currentTracks[0]);
    assert.match(response.text, /hello/);
    assert.equal(h.current(), h.ja);
  } finally {
    h.adapter.dispose();
  }
});

test("Netflix prefers the background CDN fetch and falls back to the page bridge", async () => {
  const backgroundCalls = [];
  const h = harness({ runtime: { runtime: { sendMessage(message, callback) {
    backgroundCalls.push(message);
    // 真实 content runtime 是回调式；Promise 只是 facade 的附加通道。
    callback({ ok: true, status: 200, contentType: "text/vtt", text: "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nbackground" });
  } } } });
  h.adapter.observePageData(() => {});
  const response = await h.adapter.loadTrack({ key: "netflix:ja", language: "ja", label: "日本語", type: "human", origin: "human", format: "text" });
  assert.match(response.text, /background/);
  assert.equal(backgroundCalls.length, 1);
  assert.equal(backgroundCalls[0].type, "BILAYER_FETCH_SUBTITLE");
  assert.match(backgroundCalls[0].url, /^https:\/\/assets\.nflxvideo\.net\//);
  assert.equal(h.fetches.length, 0);
  h.adapter.dispose();
});

test("Netflix falls back to the page bridge after a background fetch failure", async () => {
  const backgroundCalls = [];
  const h = harness({ runtime: { runtime: { sendMessage(message, callback) {
    backgroundCalls.push(message);
    callback({ ok: false, status: 0, error: "configuration" });
  } } } });
  h.adapter.observePageData(() => {});
  const response = await h.adapter.loadTrack({ key: "netflix:ja", language: "ja", label: "日本語", type: "human", origin: "human", format: "text" });
  assert.match(response.text, /hello/);
  assert.equal(backgroundCalls.length, 1);
  assert.equal(h.fetches.length, 1);
  h.adapter.dispose();
});

test("a failing background channel keeps the page bridge HTTP diagnostic", async () => {
  const h = harness({ runtime: { runtime: { sendMessage(message, callback) {
    callback({ ok: false, status: 0, error: "configuration" });
  } } } });
  h.adapter.observePageData((report) => (h.report = report));
  h.adapter.observePageData(() => {});
  h.responses.push((response) => ({ ...response, ok: false, status: 403 }));
  await assert.rejects(h.adapter.loadTrack({ key: "netflix:en", language: "en", label: "English", type: "human", origin: "human", format: "text" }),
    (error) => {
      assert.deepEqual(plain(error.readDiagnostic), { stage: "subtitle", reason: "http_error", httpStatus: 403 });
      return true;
    });
  h.adapter.dispose();
});

test("aborting a Netflix download never lets a late background body win", async () => {
  let late;
  const h = harness({ runtime: { runtime: { sendMessage(message, callback) { late = callback; } } } });
  h.adapter.observePageData(() => {});
  const controller = new AbortController();
  const download = h.adapter.loadTrack({ key: "netflix:ja", language: "ja", label: "日本語", type: "human", origin: "human", format: "text" },
    { signal: controller.signal });
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  await assert.rejects(download, (error) => error.name === "AbortError");
  late({ ok: true, status: 200, contentType: "text/vtt", text: "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nlate" });
  assert.equal(h.fetches.length, 0);
  h.adapter.dispose();
});

test("Netflix never sends a subtitle URL outside the registry allowlist to the background", async () => {
  const backgroundCalls = [];
  const h = harness({ runtime: { runtime: { sendMessage(message, callback) {
    backgroundCalls.push(message);
    callback({ ok: true, status: 200, text: "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nleak" });
  } } } });
  h.win.location.href = "https://www.netflix.com/browse";
  h.win.location.pathname = "/browse";
  h.adapter.observePageData(() => {});
  await assert.rejects(h.adapter.loadTrack({ key: "netflix:ja", language: "ja", label: "日本語", type: "human", origin: "human", format: "text" }));
  assert.equal(backgroundCalls.length, 0);
  h.adapter.dispose();
});
test("unknown remains distinct from localized native Off; external Off is delivered", async () => {
  const h = harness({ initial: "unknown" });
  const events = [];
  h.adapter.nativeSelection.observe((event) => events.push(event));
  assert.equal((await h.adapter.nativeSelection.read()).state, "unknown");
  h.external(h.off);
  assert.equal(events.at(-1).snapshot.state, "off");
  assert.equal(events.at(-1).cause, "external");
  const revision = events.at(-1).snapshot.revision;
  h.external(h.en);
  assert.equal(events.at(-1).snapshot.trackKey, "netflix:en");
  assert.ok(events.at(-1).snapshot.revision > revision);
  h.adapter.dispose();
});

test("Netflix restored playback loads the first cue when native selection becomes known silently", async () => {
  vi.useFakeTimers();
  const h = harness({ initial: "unknown" });
  const { adapter, modules } = h;
  const state = modules.state.createPlaybackState(modules.defaults.createDefaultSettings("ja"));
  state.disposal.initialized = true;
  state.video = { paused: false, currentTime: 0.5 };
  h.repository.ja = {
    type: "timedtext",
    trackId: "ja",
    urls: [{ url: "https://assets.nflxvideo.net/ja.vtt" }],
  };
  const noop = () => {};
  let renderedFirst;
  const arbiter = modules.arbiter.createPromptArbiter({
    prompts: { update: noop }, isActive: () => true, isDisposed: () => state.disposal.disposed,
    hasSession: () => Boolean(state.session), text: (key) => key, onTracksNoticeExpired: noop,
  });
  const view = {
    active: () => true, mountOverlay: noop, controls: noop, dismissPrompt: () => arbiter.dismiss(),
    resetPromptMedia: () => arbiter.resetMedia(),
    resolution: () => modules.sourcePolicy.resolveSubtitles(state.settings, state.session, state.tracks, false),
    render() {
      const timeMs = state.video.currentTime * 1000;
      renderedFirst = state.timelines.first.find((cue) => cue.startMs <= timeMs && timeMs <= cue.endMs)?.text;
    },
  };
  const translation = { sync: noop, cancelWait: noop, clearSchedulers: noop, refreshReadiness: async () => {} };
  const loading = modules.loading.createSubtitleLoading({
    state, adapter, view, arbiter, translation,
    store: modules.store.createSubtitleStore(adapter),
    openSubtitlePicker() { throw new Error("unexpected subtitle picker during restored native playback"); },
    session: {
      syncContext: () => coordinator.syncContext(),
      readSelection: () => coordinator.readSelection(),
      evaluateMissing: () => coordinator.evaluateMissing(),
    },
  });
  const coordinator = modules.coordinator.createPlaybackCoordinator({ state, adapter, view, translation, loading });

  try {
    coordinator.syncContext();
    adapter.observePageData(loading.onReport);
    adapter.nativeSelection.observe(coordinator.onSelection);
    adapter.requestTracks();
    coordinator.readSelection();
    await vi.advanceTimersByTimeAsync(1800);

    assert.equal(state.availability, "available");
    assert.deepEqual(plain(state.tracks.map((track) => track.key)), ["netflix:ja", "netflix:en"]);
    assert.equal(state.session.nativeSelection.state, "unknown");
    assert.equal(renderedFirst, undefined);
    const restoredContext = state.session.contextKey;

    h.setCurrentSilently(h.ja);
    await vi.advanceTimersByTimeAsync(2500);

    assert.deepEqual(h.transitions, [], "补读不得写入原生选轨");
    assert.equal(renderedFirst, "hello", "原生选轨就绪后，同片第一字幕应恢复");
    assert.equal(state.session.contextKey, restoredContext);
    assert.equal(state.session.nativeSelection.trackKey, "netflix:ja");

    const messagesAfterRecovery = h.messages.length;
    await vi.advanceTimersByTimeAsync(2500);
    assert.equal(h.messages.slice(messagesAfterRecovery).some(({ type }) => type === "query-player-tracks"), false);
    assert.equal(renderedFirst, "hello");
  } finally {
    state.disposal.disposed = true;
    coordinator.clearMedia();
    adapter.dispose();
    vi.useRealTimers();
  }
});

test.each(["isForcedNarrative", "isForced"])("a known %s Off track stays outside the subtitle list and reports off", (flag) => {
  const h = harness({ install: false });
  const events = [];
  const reports = [];
  h.adapter.nativeSelection.observe((event) => events.push(event));
  h.adapter.observePageData((report) => reports.push(report));
  try {
    const active = { ...forcedOff, isForcedNarrative: false, [flag]: true };
    publishForcedSelection(h, active);
    assert.equal(events.at(-1).snapshot.state, "off");
    assert.equal(events.at(-1).snapshot.trackKey, null);
    assert.deepEqual(plain(reports.at(-1).tracks.map((track) => track.language)), ["ja", "zh-Hant"]);
    publishForcedSelection(h, active, false);
    assert.equal(events.at(-1).snapshot.state, "unknown", "unknown selection cannot establish Off");
    publishForcedSelection(h, { ...active, isForcedNarrative: false, isForced: false, isImageBased: true });
    assert.equal(events.at(-1).snapshot.state, "unknown", "an excluded image track is not Off");
  } finally {
    h.adapter.dispose();
  }
});
test("Netflix startup Off chooses audio-language text and external Off restores it without cards or loops", async () => {
  vi.useFakeTimers();
  const h = harness({ initial: "off" });
  const state = h.modules.state.createPlaybackState(h.modules.defaults.createDefaultSettings("en"));
  state.disposal.initialized = true;
  const noop = () => {};
  const prompts = [];
  const coordinator = h.modules.coordinator.createPlaybackCoordinator({
    state, adapter: h.adapter,
    view: {
      active: () => true, mountOverlay: noop, controls: noop, render: noop,
      dismissPrompt: noop, resetPromptMedia: noop, text: (key) => key
    },
    loading: {
      clearReportTimer: noop, clearTrackQueries: noop, resetState: noop, clearCache: noop,
      armReportTimer: noop, startTrackQueries: noop, refresh: async () => {}
    },
    translation: { cancelWait: noop, clearSchedulers: noop, refreshReadiness: async () => {} }
  });
  h.adapter.nativeSelection.observe(coordinator.onSelection);
  h.adapter.observePageData((report) => {
    state.tracks = [...report.tracks].reverse();
    state.availability = report.tracks.length ? "available" : "none";
    coordinator.evaluateMissing();
  });
  try {
    coordinator.syncContext();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(999);
    assert.deepEqual(h.transitions, []);
    await vi.advanceTimersByTimeAsync(1);
    assert.equal(state.session.nativeSelection.trackKey, "netflix:ja");
    assert.deepEqual(h.transitions, ["ja"], "音轨日语优先于列表首条英语");
    assert.equal(prompts.length, 0);
    await h.adapter.loadTrack(state.tracks.find((track) => track.key === "netflix:en"));
    await vi.advanceTimersByTimeAsync(1000);
    assert.equal(state.session.subtitlesVisible, true, "取轨临时切换不隐藏");
    assert.deepEqual(h.transitions, ["ja", "en", "ja"], "取轨恢复不触发选回循环");
    h.external(h.off);
    await vi.advanceTimersByTimeAsync(299);
    assert.equal(state.session.nativeSelection.state, "off");
    await vi.advanceTimersByTimeAsync(1);
    assert.equal(state.session.nativeSelection.trackKey, "netflix:ja");
    assert.equal(state.session.subtitlesVisible, false);
    assert.equal(prompts.length, 0);
    coordinator.dispatch({ type: "toggleVisibility" });
    assert.equal(state.session.subtitlesVisible, true);
    await vi.advanceTimersByTimeAsync(2000);
    assert.deepEqual(h.transitions, ["ja", "en", "ja", "ja"]);
  } finally {
    coordinator.clearMissingTimer();
    h.adapter.dispose();
    vi.useRealTimers();
  }
});
test("native selection writes and confirms with extension cause; hiding only changes CSS", async () => {
  const h = harness();
  const events = [];
  h.adapter.nativeSelection.observe((event) => events.push(event));
  h.adapter.setNativeSubtitlesHidden(true);
  assert.deepEqual(h.transitions, []);
  const result = await h.adapter.nativeSelection.select("netflix:en", { signal: new AbortController().signal });
  assert.deepEqual(plain(result), { ok: true });
  assert.equal(h.current(), h.en);
  assert.equal(events.at(-1).cause, "extension");
  assert.equal(events.at(-1).snapshot.audioLanguage, "ja");
  assert.equal(events.at(-1).snapshot.siteLanguage, "es");
  h.adapter.setNativeSubtitlesHidden(false);
  assert.equal(h.styles[0].removed, true);
  h.adapter.dispose();
});
test("loadTrack resolves privately, restores native selection and returns only subtitle body", async () => {
  const h = harness();
  const reports = [];
  const events = [];
  h.adapter.observePageData((report) => reports.push(report));
  h.adapter.nativeSelection.observe((event) => events.push(event));
  const track = reports[0].tracks.find((track) => track.key === "netflix:en");
  const response = await h.adapter.loadTrack(track);
  assert.match(response.text, /hello/);
  assert.equal(response.url, undefined);
  assert.equal(h.current(), h.ja);
  assert.deepEqual(h.transitions, ["en", "ja"]);
  assert.equal(
    events.some((event) => event.snapshot.trackKey === "netflix:en"),
    false
  );
  assert.equal(h.fetches[0].options.redirect, "error");
  h.adapter.dispose();
});
test("loadTrack exposes an allowlisted diagnostic when the page bridge fetch fails", async () => {
  const h = harness();
  h.responses.push(async () => { throw new Error("Load failed"); });
  const reports = [];
  h.adapter.observePageData((report) => reports.push(report));
  await assert.rejects(h.adapter.loadTrack(reports[0].tracks[1]), (error) => {
    assert.deepEqual(plain(error.readDiagnostic), { stage: "subtitle", reason: "request_failed" });
    return true;
  });
  h.adapter.dispose();
});

test("later user Off cancels a download without old restore overwriting it", async () => {
  const h = harness({ exposeUrl: false });
  const reports = [];
  h.adapter.observePageData((report) => reports.push(report));
  const download = h.adapter.loadTrack(reports[0].tracks[1]);
  await new Promise((resolve) => setImmediate(resolve));
  h.external(h.off);
  await assert.rejects(download, /superseded/);
  assert.equal(h.current(), h.off);
  assert.deepEqual(h.transitions, ["en"]);
  h.adapter.dispose();
});
test("aborted download restores original Off before the next selection is run", async () => {
  const h = harness({ initial: "off", exposeUrl: false });
  const reports = [];
  h.adapter.observePageData((report) => reports.push(report));
  const controller = new AbortController();
  const download = h.adapter.loadTrack(reports[0].tracks[1], { signal: controller.signal });
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  const selection = h.adapter.nativeSelection.select("netflix:ja", { signal: new AbortController().signal });
  await assert.rejects(download, { name: "AbortError" });
  assert.deepEqual(plain(await selection), { ok: true });
  assert.deepEqual(h.transitions, ["en", "off", "ja"]);
  assert.equal(h.current(), h.ja);
  h.adapter.dispose();
});
test("route changes fence old track selections and late old snapshots", async () => {
  const h = harness();
  const reports = [];
  h.adapter.observePageData((report) => reports.push(report));
  h.route("43");
  assert.equal((await h.adapter.nativeSelection.select("netflix:en", { signal: new AbortController().signal })).reason, "context_changed");
  h.adapter.requestTracks();
  assert.equal(reports.at(-1).mediaId, "netflix:43");
  h.win.postMessage({ source: "bilayer-bridge", payload: { playerApi: true, movieId: "42", tracks: [] } });
  assert.equal(reports.at(-1).mediaId, "netflix:43");
  h.adapter.dispose();
});
test("dispose aborts pending downloads, restores the owner and detaches native events", async () => {
  const h = harness({ exposeUrl: false });
  const reports = [];
  h.adapter.observePageData((report) => reports.push(report));
  const download = h.adapter.loadTrack(reports[0].tracks[1]);
  await new Promise((resolve) => setImmediate(resolve));
  h.adapter.dispose();
  h.adapter.dispose();
  await assert.rejects(download, { name: "AbortError" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.current(), h.ja);
  assert.ok([...h.native.values()].every((set) => set.size === 0));
  assert.equal(h.adapter.mediaContext(), null);
});
test("unknown native selection refuses a temporary switch that cannot be restored", async () => {
  const h = harness({ initial: "unknown" });
  const reports = [];
  h.adapter.observePageData((report) => reports.push(report));
  await assert.rejects(h.adapter.loadTrack(reports[0].tracks[1]), /unavailable/);
  assert.deepEqual(h.transitions, []);
  h.adapter.dispose();
});
test("audio changes read a fresh selection snapshot and pending reads settle on dispose", async () => {
  const h = harness();
  const events = [];
  h.adapter.nativeSelection.observe((event) => events.push(event));
  const before = events.at(-1).snapshot.revision;
  for (const callback of h.native.get("audiotrackchanged")) callback();
  assert.ok(events.at(-1).snapshot.revision > before);
  h.adapter.dispose();
  const absent = harness({ install: false });
  const read = absent.adapter.nativeSelection.read();
  absent.adapter.dispose();
  assert.equal((await read).state, "unknown");
});
test("external Off after a queued extension selection wins before the queue starts", async () => {
  const h = harness();
  const selecting = h.adapter.nativeSelection.select("netflix:en", { signal: new AbortController().signal });
  h.external(h.off);
  assert.deepEqual(plain(await selecting), { ok: false, reason: "superseded" });
  assert.equal(h.current(), h.off);
  assert.deepEqual(h.transitions, []);
  h.adapter.dispose();
});
test("current subtitles require an exact identity in the current player list", () => {
  const h = harness();
  const events = [];
  const reports = [];
  h.adapter.nativeSelection.observe((event) => events.push(event));
  h.adapter.observePageData((report) => reports.push(report));
  h.external({ ...h.ja, trackId: "not-in-list" });
  assert.equal(events.at(-1).snapshot.state, "unknown");
  assert.equal(reports.at(-1).playerTrackKey, "");
  assert.deepEqual(
    reports
      .at(-1)
      .tracks.map((track) => track.key)
      .join(","),
    "netflix:ja,netflix:en"
  );
  h.external({ ...h.ja, trackId: "" });
  assert.equal(events.at(-1).snapshot.trackKey, null, "matching language cannot invent a selected identity");
  h.adapter.dispose();
});
test("duplicate format variants select the preferred text download without changing native order", async () => {
  const h = harness();
  const reports = [];
  h.adapter.observePageData((report) => reports.push(report));
  const duplicate = {
    trackId: "ja",
    bcp47: "ja",
    displayName: "日本語",
    rawTrackType: "SUBTITLES",
    source: "player-api",
    downloadables: { webvtt: { downloadUrls: { primary: "https://assets.nflxvideo.net/ja.vtt" } } }
  };
  const dfxp = {
    ...duplicate,
    rawTrackType: "CLOSEDCAPTIONS",
    downloadables: { dfxp: { downloadUrls: { primary: "https://assets.nflxvideo.net/ja.xml" } } }
  };
  h.win.postMessage({
    source: "bilayer-bridge",
    payload: {
      playerApi: true,
      movieId: "42",
      activeTrack: duplicate,
      selectionKnown: true,
      tracks: [h.en, dfxp, duplicate]
    }
  });
  assert.deepEqual(plain(reports.at(-1).tracks.map((track) => track.key)), ["netflix:en", "netflix:ja"]);
  assert.equal(reports.at(-1).playerTrackKey, "netflix:ja");
  await h.adapter.loadTrack(reports.at(-1).tracks[1]);
  assert.equal(h.fetches.at(-1).url, "https://assets.nflxvideo.net/ja.vtt");
  assert.deepEqual(h.transitions, [], "already published subtitle URLs need no temporary selection");
  h.adapter.dispose();
});
test("a rejected bridge download and its duplicate result cannot corrupt the next download", async () => {
  const h = harness();
  const reports = [];
  h.adapter.observePageData((report) => reports.push(report));
  h.responses.push((response) => ({ ...response, ok: false, status: 403 }));
  await assert.rejects(h.adapter.loadTrack(reports[0].tracks[1]), /download failed/);
  const first = h.messages.findLast((message) => message.type === "load-subtitle");
  h.win.postMessage({ source: "bilayer-bridge", type: "load-subtitle-result", requestId: first.requestId, ok: true, text: "stale body" });
  const next = await h.adapter.loadTrack(reports.at(-1).tracks[0]);
  assert.match(next.text, /hello/);
  assert.equal(next.text.includes("stale body"), false);
  assert.equal(h.current(), h.ja);
  h.adapter.dispose();
});
test("cancellation fences a late subtitle body while a newer download completes", async () => {
  const h = harness();
  const reports = [];
  h.adapter.observePageData((report) => reports.push(report));
  const delayed = Promise.withResolvers();
  const started = Promise.withResolvers();
  h.responses.push(async (response) => {
    started.resolve();
    await delayed.promise;
    return { ...response, text: async () => "obsolete subtitle body" };
  });
  const controller = new AbortController();
  const old = h.adapter.loadTrack(reports[0].tracks[1], { signal: controller.signal });
  await started.promise;
  controller.abort();
  await assert.rejects(old, { name: "AbortError" });
  const next = await h.adapter.loadTrack(reports.at(-1).tracks[0]);
  delayed.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(next.text, /hello/);
  assert.equal(h.current(), h.ja);
  h.adapter.dispose();
});
