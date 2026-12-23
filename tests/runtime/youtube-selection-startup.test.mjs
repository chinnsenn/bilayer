import { test, vi } from "vitest";
import assert from "node:assert/strict";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";

const graph = await prepareModuleGraph({ modules: {
  bridge: new URL("../../extension/src/page/youtube-page-bridge.ts", import.meta.url),
  adapter: new URL("../../extension/src/content/youtubeAdapter.ts", import.meta.url),
  coordinator: new URL("../../extension/src/content/playbackCoordinator.ts", import.meta.url),
  state: new URL("../../extension/src/content/playbackState.ts", import.meta.url),
  defaults: new URL("../../extension/src/settingsDefaults.ts", import.meta.url)
} });
const VIDEO_ID = "abcdefgh";
const ENGLISH = { languageCode: "en", vss_id: ".en", kind: "", name: "", displayName: "English" };
const JAPANESE = { languageCode: "ja", vss_id: ".ja", kind: "", name: "", displayName: "Japanese" };

function startup({ readyAfterMs = 0, initialTrack = {} } = {}) {
  const readyAt = Date.now() + readyAfterMs;
  const events = new Map();
  const playerEvents = new Set();
  const posted = [];
  let selected = initialTrack;
  const video = { closest: () => player };
  const player = {
    nodeType: 1, tagName: "DIV",
    contains: (node) => node === player || node === video,
    querySelector: (selector) => selector === "video" ? video : null,
    getAttribute: () => null,
    hasAttribute: () => false,
    addEventListener(type, handler) {
      if (type === "captionschanged") playerEvents.add(handler);
    },
    getPlayerResponse() {
      return {
        playabilityStatus: { status: "OK" }, videoDetails: { videoId: VIDEO_ID },
        captions: { playerCaptionsTracklistRenderer: {
          captionTracks: [ENGLISH, JAPANESE].map((track) => ({
            languageCode: track.languageCode, vssId: track.vss_id, name: { simpleText: track.displayName },
            baseUrl: `https://www.youtube.com/api/timedtext?v=${VIDEO_ID}&lang=${track.languageCode}`
          })), defaultCaptionTrackIndex: 1
        } }
      };
    },
    getOption(category, option) {
      if (Date.now() < readyAt) return undefined;
      if (option === "track") return selected;
      if (option === "tracklist") return [ENGLISH, JAPANESE];
      return undefined;
    },
    setOption(category, option, value) {
      selected = {};
      for (const handler of playerEvents) handler();
      selected = value;
      for (const handler of playerEvents) handler(value);
    }
  };
  const pageDocument = {
    documentElement: { lang: "en" },
    getElementById: () => player,
    querySelector: (selector) => selector === "#movie_player" ? player : null
  };
  const pageWindow = {
    getComputedStyle: () => ({ position: "relative" }),
    location: new URL(`https://www.youtube.com/watch?v=${VIDEO_ID}`), document: pageDocument,
    addEventListener(type, handler) {
      const handlers = events.get(type) ?? new Set();
      handlers.add(handler);
      events.set(type, handlers);
    },
    removeEventListener(type, handler) { events.get(type)?.delete(handler); },
    postMessage(data) {
      posted.push(data);
      queueMicrotask(() => {
        for (const handler of events.get("message") ?? []) {
          handler({ source: pageWindow, origin: pageWindow.location.origin, data });
        }
      });
    }
  };
  const { modules } = graph.run({
    window: pageWindow, document: pageDocument, location: pageWindow.location,
    setTimeout, clearTimeout, Date
  });
  modules.bridge.installYouTubePageBridge();
  const adapter = modules.adapter.createYouTubeAdapter({
    pageWindow, pageDocument,
    runtime: { runtime: { sendMessage: async () => ({ ok: true, videoId: VIDEO_ID }) } }
  });
  const state = modules.state.createPlaybackState(modules.defaults.createDefaultSettings("en"));
  state.disposal.initialized = true;
  const noop = () => {};
  const coordinator = modules.coordinator.createPlaybackCoordinator({
    state, adapter,
    view: {
      active: () => true, mountOverlay: noop, controls: noop, render: noop, dismissPrompt: noop, text: (key) => key
    },
    loading: {
      clearReportTimer: noop, clearTrackQueries: noop, resetState: noop, clearCache: noop,
      armReportTimer: noop, startTrackQueries: noop, refresh: async () => {}
    },
    translation: { cancelWait: noop, clearSchedulers: noop, refreshReadiness: async () => {} }
  });
  adapter.nativeSelection.observe(coordinator.onSelection);
  adapter.observePageData((report) => {
    state.tracks = report.tracks;
    state.availability = report.tracks.length ? "available" : "none";
    coordinator.evaluateMissing();
  });
  coordinator.syncContext();
  const toggle = adapter.subtitleToggle.bind({
    onToggleVisibility: () => coordinator.dispatch({ type: "toggleVisibility" }),
  });
  toggle.update({ active: true, visible: true, siteLanguage: "en" });
  return {
    adapter, state, posted, coordinator,
    setTrack(track) { player.setOption("captions", "track", track); },
    key(type, properties = {}) {
      const event = {
        key: "C", shiftKey: true, ctrlKey: false, altKey: false, metaKey: false,
        isComposing: false, keyCode: 0, target: player, defaultPrevented: false,
        composedPath: () => [player],
        preventDefault() { this.defaultPrevented = true; },
        stopImmediatePropagation() {}, ...properties,
      };
      for (const handler of events.get(type) ?? []) handler(event);
      return event;
    },
    dispose() {
      coordinator.clearMissingTimer();
      adapter.dispose();
    }
  };
}

test("late selection API delivers Off and coordinator selects the platform defaultCaptionTrackIndex recommendation", async () => {
  vi.useFakeTimers();
  const harness = startup({ readyAfterMs: 100 });
  try {
    await vi.advanceTimersByTimeAsync(1);
    assert.equal(harness.state.session.nativeSelection.state, "unknown");
    await vi.advanceTimersByTimeAsync(2499);
    await vi.advanceTimersByTimeAsync(1);
    assert.equal(harness.state.session.nativeSelection.state, "off");
    assert.equal(harness.state.session.nativeSelection.audioLanguage, null);
    assert.equal(harness.state.session.nativeSelection.recommendedTrackKey, "youtube:.ja:manual");
    await vi.advanceTimersByTimeAsync(1000);
    const writes = harness.posted.filter((message) => message.type === "set-youtube-caption-track");
    assert.equal(writes.length, 1);
    assert.equal(writes[0].identity.vssId, ".ja");
    assert.equal(harness.state.session.nativeSelection.trackKey, "youtube:.ja:manual");
    assert.equal(harness.state.prompt, null);
  } finally {
    harness.dispose();
  }
});

test("the observed English identity with an empty name maps to youtube:.en:manual", async () => {
  vi.useFakeTimers();
  const harness = startup({ initialTrack: ENGLISH });
  try {
    await vi.advanceTimersByTimeAsync(1);
    const snapshot = await harness.adapter.nativeSelection.read();
    assert.equal(snapshot.state, "selected");
    assert.equal(snapshot.trackKey, "youtube:.en:manual");
  } finally {
    harness.dispose();
  }
});

test("a stable external YouTube Off restores the previous track and hides without a card or loop", async () => {
  vi.useFakeTimers();
  const harness = startup({ initialTrack: ENGLISH });
  try {
    await vi.advanceTimersByTimeAsync(1);
    harness.setTrack({});
    await vi.advanceTimersByTimeAsync(299);
    assert.equal(harness.state.session.nativeSelection.state, "off");
    assert.equal(harness.state.prompt, null);
    await vi.advanceTimersByTimeAsync(2);
    assert.equal(harness.state.prompt, null);
    assert.equal(harness.state.session.nativeSelection.trackKey, "youtube:.en:manual");
    assert.equal(harness.state.session.subtitlesVisible, false);
    const writes = () => harness.posted.filter((message) => message.type === "set-youtube-caption-track");
    assert.equal(writes().length, 1);
    harness.coordinator.dispatch({ type: "toggleVisibility" });
    assert.equal(harness.state.session.subtitlesVisible, true);
    await vi.advanceTimersByTimeAsync(2000);
    assert.equal(writes().length, 1);
  } finally {
    harness.dispose();
  }
});

test("unknown baseline retries are bounded and disposal cancels a pending readiness retry", async () => {
  vi.useFakeTimers();
  const harness = startup({ readyAfterMs: 100000 });
  await vi.advanceTimersByTimeAsync(25000);
  const reads = harness.posted.filter((message) => message.type === "query-youtube-caption-selection").length;
  await vi.advanceTimersByTimeAsync(25000);
  assert.equal(harness.posted.filter((message) => message.type === "query-youtube-caption-selection").length, reads);
  assert.equal(harness.state.session.nativeSelection.state, "unknown");
  assert.equal(harness.posted.some((message) => message.type === "set-youtube-caption-track"), false);
  harness.dispose();

  const disposed = startup({ readyAfterMs: 100 });
  await vi.advanceTimersByTimeAsync(1);
  disposed.dispose();
  const before = disposed.posted.length;
  await vi.advanceTimersByTimeAsync(10000);
  assert.equal(disposed.posted.length, before);
});

test("YouTube Shift+C toggles session visibility while the selected native track and write count stay unchanged", async () => {
  vi.useFakeTimers();
  const h = startup({ initialTrack: JAPANESE });
  try {
    await vi.advanceTimersByTimeAsync(1);
    const key = h.state.session.nativeSelection.trackKey;
    assert.equal(key, "youtube:.ja:manual");
    assert.equal(h.key("keydown").defaultPrevented, true);
    h.key("keyup");
    assert.equal(h.state.session.subtitlesVisible, false);
    assert.equal(h.state.session.nativeSelection.trackKey, key);
    for (const modifier of ["ctrlKey", "metaKey"]) {
      assert.equal(h.key("keydown", { [modifier]: true, key: "c", shiftKey: false }).defaultPrevented, false);
      assert.equal(h.state.session.subtitlesVisible, false);
    }
    assert.equal(h.key("keydown").defaultPrevented, true);
    h.key("keyup");
    assert.equal(h.state.session.subtitlesVisible, true);
    assert.equal(h.state.session.nativeSelection.trackKey, key);
    assert.equal(h.posted.filter((message) => message.type === "set-youtube-caption-track").length, 0);
  } finally {
    h.dispose();
  }
});
