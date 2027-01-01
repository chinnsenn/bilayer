// [INPUT]: 依赖隔离模块加载器与原生字幕桥。
// [OUTPUT]: 验证字幕响应捕获与选轨。
// [POS]: 运行时回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test, vi } from "vitest";
import assert from "node:assert/strict";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";

const bridgeGraph = await prepareModuleGraph({
  modules: {
    bridge: new URL("../../extension/src/page/youtube-page-bridge.ts", import.meta.url),
    selection: new URL("../../extension/src/content/youtubeSelection.ts", import.meta.url)
  }
});
const VIDEO_ID = "abcdefgh";
const CURRENT_URL = `https://www.youtube.com/watch?v=${VIDEO_ID}`;
const MANUAL = {
  languageCode: "en", languageName: "English", vss_id: ".en", kind: "", name: "",
  displayName: "English", is_servable: true, is_translateable: true
};
const ASR = {
  languageCode: "en", languageName: "English (auto-generated)", vss_id: "a.en", kind: "asr", name: "",
  displayName: "English (auto-generated)", is_servable: false, is_translateable: true
};
const ZH_HANS = { languageCode: "zh-Hans", languageName: "Chinese (Simplified)" };
const BODY = JSON.stringify({ events: [
  { tStartMs: 1200, dDurationMs: 1400, wWinId: 3, segs: [{ utf8: "Synthetic native cue." }] }
], signedUrl: "must-not-cross" });

function makeMainBridge({
  initialSelection = "off", readyAfterMs = 0, responseDelayMs = 0, requestMutation = null,
  pairedEvents = false, selectionDelayMs = 0, frameUrl = CURRENT_URL
} = {}) {
  const handlers = new Map();
  const posted = [];
  const requestUrls = [];
  const readyAt = Date.now() + readyAfterMs;
  let videoId = VIDEO_ID;
  let nativeSelection;
  let onPosted = null;
  let selected = initialSelection === "off" ? {} : initialSelection === "asr" ? ASR : MANUAL;
  const originalOpen = function open(method, url) { this.method = method; this.url = url; };
  const originalSend = function send() {
    requestUrls.push(this.url);
    const finish = () => {
      this.status = 200;
      this.responseType = "";
      this.responseText = BODY;
      this.dispatch("loadend");
    };
    if (responseDelayMs) setTimeout(finish, responseDelayMs);
    else finish();
  };
  class FakeXMLHttpRequest {
    constructor() { this.listeners = new Map(); this.status = 0; this.responseType = ""; }
    addEventListener(type, handler) {
      const current = this.listeners.get(type) ?? new Set();
      current.add(handler);
      this.listeners.set(type, current);
    }
    removeEventListener(type, handler) { this.listeners.get(type)?.delete(handler); }
    dispatch(type) { for (const handler of this.listeners.get(type) ?? []) handler.call(this, { type, target: this }); }
  }
  FakeXMLHttpRequest.prototype.open = originalOpen;
  FakeXMLHttpRequest.prototype.send = originalSend;

  const translationLanguages = [ZH_HANS];
  const nativeTracks = [MANUAL, ASR];
  const playerHandlers = new Map();
  const player = {
    addEventListener(type, handler) {
      const current = playerHandlers.get(type) ?? new Set();
      current.add(handler);
      playerHandlers.set(type, current);
    },
    removeEventListener(type, handler) { playerHandlers.get(type)?.delete(handler); },
    getPlayerResponse() {
      return { playabilityStatus: { status: "OK" }, videoDetails: { videoId } };
    },
    getOption(category, option, flags) {
      if (category !== "captions") return undefined;
      if (option === "tracklist") return Date.now() < readyAt ? [] : flags?.includeAsr ? nativeTracks : [MANUAL];
      if (option === "translationLanguages") return Date.now() < readyAt ? [] : translationLanguages;
      if (option === "audioTrack") return currentAudioTrack();
      if (option === "track") return selected;
      return undefined;
    },
    setOption(category, option, value) {
      if (category !== "captions" || option !== "track") return;
      const target = value && typeof value === "object" ? value : {};
      if (!pairedEvents && !selectionDelayMs) {
        selected = target;
        if (Object.keys(selected).length) requestNativeBody(selected);
        return;
      }
      selected = {};
      emitCaptionsChanged();
      if (!Object.keys(target).length) return;
      const finish = () => {
        selected = target;
        emitCaptionsChanged(target);
        requestNativeBody(selected);
      };
      if (selectionDelayMs) setTimeout(finish, selectionDelayMs);
      else finish();
    }
  };
  let activePlayer = player;
  let currentAudioTrack = () => ({ audioTrackId: "en.1", languageCode: "en" });
  const ccButton = {
    getAttribute: () => Object.keys(selected).length ? "true" : "false",
    classList: { contains: () => Object.keys(selected).length > 0 }
  };
  const pageWindow = {
    location: new URL(frameUrl),
    document: {
      getElementById: (id) => id === "movie_player" ? activePlayer : null,
      querySelector: (selector) => selector === ".ytp-subtitles-button" ? ccButton : null
    },
    XMLHttpRequest: FakeXMLHttpRequest,
    addEventListener(type, handler) {
      const current = handlers.get(type) ?? new Set();
      current.add(handler);
      handlers.set(type, current);
    },
    removeEventListener(type, handler) { handlers.get(type)?.delete(handler); },
    postMessage(message, origin) {
      posted.push({ message, origin });
      nativeSelection?.handleMessage(message.type, message.payload ?? {});
      onPosted?.(message);
    }
  };

  function requestNativeBody(track) {
    const params = new URLSearchParams({ v: videoId, lang: track.languageCode, fmt: "json3" });
    if (track.kind) params.set("kind", track.kind);
    if (track.translationLanguage?.languageCode) params.set("tlang", track.translationLanguage.languageCode);
    params.set("signature", "private-synthetic-value");
    requestMutation?.(params);
    const xhr = new FakeXMLHttpRequest();
    xhr.open("GET", `https://www.youtube.com/api/timedtext?${params}`);
    xhr.send();
  }

  function emitCaptionsChanged(argument) {
    for (const handler of playerHandlers.get("captionschanged") ?? []) handler(argument);
  }
  const { modules } = bridgeGraph.run({ window: pageWindow, setTimeout, clearTimeout, Date });
  modules.bridge.installYouTubePageBridge();
  let selectionRequestId = 100;
  nativeSelection = modules.selection.createYouTubeNativeSelection({
    post: (data) => dispatchMessage(data),
    origin: () => pageWindow.location.origin,
    context: () => ({ contextKey: `youtube:${videoId}`, watchId: videoId }),
    recommendedKeyFor: () => null,
    trackKeyFor: (identity) => identity?.vssId ?? null,
    identityFor: (trackKey) => {
      const track = nativeTracks.find((entry) => entry.vss_id === trackKey);
      return track ? {
        languageCode: track.languageCode, vssId: track.vss_id, kind: track.kind,
        translationLanguageCode: "", name: track.displayName
      } : null;
    },
    nextRequestId: () => `youtube-sel:${VIDEO_ID}:${++selectionRequestId}`
  });
  function dispatchMessage(data, source = pageWindow) {
    for (const handler of handlers.get("message") ?? []) {
      handler({ source, origin: pageWindow.location.origin, data: { source: "bilayer-bridge", ...data } });
    }
  }
  return {
    pageWindow, player, posted, requestUrls, nativeTracks, originalOpen, originalSend,
    nativeSelection,
    onPosted(handler) { onPosted = handler; },
    selectedTrack: () => player.getOption("captions", "track"),
    setTrack(track) { player.setOption("captions", "track", track); },
    emitCaptionsChanged,
    dispatch: dispatchMessage,
    navigate(nextVideoId) {
      videoId = nextVideoId;
      pageWindow.location = new URL(`https://www.youtube.com/watch?v=${nextVideoId}`);
      for (const handler of handlers.get("yt-navigate-start") ?? []) handler();
    },
    replacePlayer() { activePlayer = { ...player }; },
    setAudioTrack(next) { currentAudioTrack = () => next; },
    cancelWrite(requestId) { dispatchMessage({ type: "cancel-youtube-caption-set", requestId }); }
  };
}

function cueRequest(identity, requestId = `youtube-cue:${VIDEO_ID}:1`) {
  return { type: "read-youtube-caption-body", requestId, videoId: VIDEO_ID, identity };
}

function manualIdentity() {
  return { languageCode: "en", vssId: ".en", kind: "", translationLanguageCode: "", name: "English" };
}

function translatedAsrIdentity() {
  return { languageCode: "en", vssId: "a.en", kind: "asr", translationLanguageCode: "zh-Hans", name: "English (auto-generated)" };
}

async function waitForResult(harness, requestId, timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = harness.posted.findLast((item) => item.message.type === "youtube-caption-body" &&
      item.message.payload.requestId === requestId);
    if (result) return result.message.payload;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${requestId}`);
}

test("synchronous manual JSON3 response is captured before loadend and restores native Off", async () => {
  const harness = makeMainBridge({ initialSelection: "off" });
  harness.dispatch(cueRequest(manualIdentity()));
  const result = await waitForResult(harness, "youtube-cue:abcdefgh:1");

  assert.equal(result.status, "ok");
  assert.equal(result.identity.vssId, ".en");
  assert.deepEqual(JSON.parse(result.text), { events: [{
    tStartMs: 1200, dDurationMs: 1400, wWinId: 3, segs: [{ utf8: "Synthetic native cue." }]
  }] });
  assert.equal(JSON.stringify(harness.player.getOption("captions", "track")), "{}");
  assert.equal(harness.pageWindow.XMLHttpRequest.prototype.open, harness.originalOpen);
  assert.equal(harness.pageWindow.XMLHttpRequest.prototype.send, harness.originalSend);
  assert.equal(JSON.stringify(result).includes("private-synthetic-value"), false);
  assert.equal(JSON.stringify(result).includes("signedUrl"), false);
});

test("YouTube CC short names and localized display names identify the same VSS track", async () => {
  const harness = makeMainBridge({ initialSelection: "off" });
  harness.nativeTracks[0] = { ...MANUAL, name: "CC", displayName: "英语 - CC" };
  harness.dispatch(cueRequest({ ...manualIdentity(), name: "英语 - CC" }));
  const result = await waitForResult(harness, "youtube-cue:abcdefgh:1");
  assert.equal(result.status, "ok");
  assert.equal(result.identity.vssId, ".en");
  assert.equal(JSON.stringify(harness.selectedTrack()), "{}");
});

test("auto-translate JSON3 uses exact ASR+tlang identity and restores the prior manual track", async () => {
  const harness = makeMainBridge({ initialSelection: "manual" });
  harness.dispatch(cueRequest(translatedAsrIdentity()));
  const result = await waitForResult(harness, "youtube-cue:abcdefgh:1");

  assert.equal(result.status, "ok");
  assert.equal(result.identity.kind, "asr");
  assert.equal(result.identity.translationLanguageCode, "zh-Hans");
  assert.equal(harness.requestUrls.some((value) => {
    const url = new URL(value);
    return url.searchParams.get("lang") === "en" && url.searchParams.get("kind") === "asr" &&
      url.searchParams.get("tlang") === "zh-Hans" && url.searchParams.get("fmt") === "json3";
  }), true);
  const selected = harness.player.getOption("captions", "track");
  assert.equal(selected.vss_id, ".en");
  assert.equal(selected.kind, "");
  assert.equal(selected.translationLanguage, undefined);
});

test("same-base auto-translate toggles off first and captures XHR sent before getOption updates", async () => {
  const harness = makeMainBridge({ initialSelection: "manual", responseDelayMs: 20 });
  const setCalls = [];
  const originalSetOption = harness.player.setOption.bind(harness.player);
  harness.player.setOption = (category, option, value) => {
    setCalls.push(value);
    if (category === "captions" && option === "track" && value?.translationLanguage?.languageCode === "zh-Hans") {
      // Simulate YouTube firing the timedtext XHR before getOption("captions", "track") reflects tlang.
      const xhr = new harness.pageWindow.XMLHttpRequest();
      xhr.open("GET", `https://www.youtube.com/api/timedtext?v=${VIDEO_ID}&lang=en&tlang=zh-Hans&fmt=json3`);
      xhr.send();
      originalSetOption(category, option, value);
      return;
    }
    originalSetOption(category, option, value);
  };
  harness.dispatch(cueRequest({
    ...manualIdentity(),
    translationLanguageCode: "zh-Hans",
  }));
  const result = await waitForResult(harness, "youtube-cue:abcdefgh:1");
  assert.equal(result.status, "ok");
  assert.equal(result.identity.vssId, ".en");
  assert.equal(result.identity.translationLanguageCode, "zh-Hans");
  assert.equal(Object.keys(setCalls[0]).length, 0, "must toggle native track Off before switching same base track to tlang");
  const restored = harness.player.getOption("captions", "track");
  assert.equal(restored.vss_id, ".en");
  assert.equal(restored.translationLanguage, undefined);
});

test("cold native track API is polled with a bound while the original native CC Off state is preserved", async () => {
  const harness = makeMainBridge({ initialSelection: "off", readyAfterMs: 90 });
  harness.dispatch(cueRequest(manualIdentity()));
  const result = await waitForResult(harness, "youtube-cue:abcdefgh:1");

  assert.equal(result.status, "ok");
  assert.equal(JSON.stringify(harness.player.getOption("captions", "track")), "{}");
});

test("route change cancels a slow response and cannot publish old-video cues", async () => {
  const harness = makeMainBridge({ initialSelection: "off", responseDelayMs: 300 });
  harness.dispatch(cueRequest(manualIdentity()));
  await new Promise((resolve) => setTimeout(resolve, 25));
  harness.navigate("ijklmnop");
  const result = await waitForResult(harness, "youtube-cue:abcdefgh:1");

  assert.equal(result.status, "cancelled");
  assert.equal(Object.hasOwn(result, "text"), false);
});

test("same-video leave and return still fences the original route epoch", async () => {
  const harness = makeMainBridge({ initialSelection: "off", responseDelayMs: 300 });
  harness.dispatch(cueRequest(manualIdentity()));
  await new Promise((resolve) => setTimeout(resolve, 25));
  harness.navigate("ijklmnop");
  harness.navigate(VIDEO_ID);
  const result = await waitForResult(harness, "youtube-cue:abcdefgh:1");
  assert.equal(result.status, "cancelled");
  assert.equal(Object.hasOwn(result, "text"), false);
});

test("replacing the player during a cue transaction prevents old-player results and restoration", async () => {
  const harness = makeMainBridge({ initialSelection: "off", responseDelayMs: 300 });
  harness.dispatch(cueRequest(manualIdentity()));
  await new Promise((resolve) => setTimeout(resolve, 25));
  harness.replacePlayer();
  harness.dispatch({ type: "cancel-youtube-caption-body", requestId: "youtube-cue:abcdefgh:1" });
  const result = await waitForResult(harness, "youtube-cue:abcdefgh:1");
  assert.equal(result.status, "cancelled");
  assert.equal(Object.hasOwn(result, "text"), false);
});

test("a same-video query with whitespace in lang cannot satisfy the exact track gate", async () => {
  const harness = makeMainBridge({ initialSelection: "off", requestMutation: (params) => params.set("lang", "en ") });
  harness.dispatch(cueRequest(manualIdentity()));
  await new Promise((resolve) => setTimeout(resolve, 25));
  harness.dispatch({ type: "cancel-youtube-caption-body", requestId: "youtube-cue:abcdefgh:1" });
  const result = await waitForResult(harness, "youtube-cue:abcdefgh:1");
  assert.equal(result.status, "cancelled");
  assert.equal(Object.hasOwn(result, "text"), false);
});

test("a user track change during a read is preserved instead of restoring over it", async () => {
  const harness = makeMainBridge({ initialSelection: "off", responseDelayMs: 300 });
  harness.dispatch(cueRequest(manualIdentity()));
  await new Promise((resolve) => setTimeout(resolve, 25));
  harness.player.setOption("captions", "track", ASR);
  harness.dispatch({ type: "cancel-youtube-caption-body", requestId: "youtube-cue:abcdefgh:1" });
  const result = await waitForResult(harness, "youtube-cue:abcdefgh:1");
  assert.equal(result.status, "user_changed");
  assert.equal(harness.player.getOption("captions", "track").vss_id, "a.en");
});

function selectionRequest(requestId = `youtube-sel:${VIDEO_ID}:1`) {
  return { type: "query-youtube-caption-selection", requestId };
}

function setTrackRequest(identity, requestId = `youtube-sel:${VIDEO_ID}:2`) {
  return { type: "set-youtube-caption-track", requestId, videoId: VIDEO_ID, identity };
}

async function waitForMessage(harness, type, timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = harness.posted.findLast((item) => item.message.type === type);
    if (found) return found.message.payload;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${type}`);
}

test("selection read reports Off without consulting the CC button", async () => {
  const harness = makeMainBridge({ initialSelection: "off" });
  harness.dispatch(selectionRequest());
  const payload = await waitForMessage(harness, "youtube-caption-selection");
  assert.equal(payload.state, "off");
  assert.equal(payload.videoId, VIDEO_ID);
  assert.equal(Object.hasOwn(payload, "url"), false, "selection snapshots carry no URLs");
  assert.equal(JSON.stringify(payload).includes("private-synthetic-value"), false);
});

test("a pressed-but-Off CC button cannot turn a real selected track into Off", async () => {
  const harness = makeMainBridge({ initialSelection: "manual" });
  // CC 视觉可与轨道真相相反：按钮按真实选择暴露 pressed，但轨道读取才是唯一证据。
  harness.pageWindow.document.querySelector = () => ({
    getAttribute: () => "false",
    classList: { contains: () => false }
  });
  harness.dispatch(selectionRequest());
  const payload = await waitForMessage(harness, "youtube-caption-selection");
  assert.equal(payload.state, "selected", "the native track option wins over the CC visual state");
  assert.equal(payload.identity.vssId, ".en");
});

test("an externally Off track stays Off even while the CC button looks active", async () => {
  const harness = makeMainBridge({ initialSelection: "off" });
  harness.pageWindow.document.querySelector = () => ({
    getAttribute: () => "true",
    classList: { contains: () => true }
  });
  harness.dispatch(selectionRequest());
  const payload = await waitForMessage(harness, "youtube-caption-selection");
  assert.equal(payload.state, "off", "a stale active CC button cannot hide a real external Off");
});

test("captionschanged publishes the real selection and its cause", async () => {
  vi.useFakeTimers();
  const harness = makeMainBridge({ initialSelection: "off" });
  harness.dispatch(selectionRequest());
  await waitForMessage(harness, "youtube-caption-selection");

  harness.setTrack(MANUAL);
  harness.emitCaptionsChanged();
  await vi.advanceTimersByTimeAsync(1);
  const external = await waitForMessage(harness, "youtube-caption-selection-changed");
  assert.equal(external.cause, "external");
  assert.equal(external.state, "selected");
  assert.equal(external.identity.vssId, ".en");

  harness.setTrack({});
  harness.emitCaptionsChanged();
  await vi.advanceTimersByTimeAsync(1);
  const recent = harness.posted.filter((item) => item.message.type === "youtube-caption-selection-changed").at(-1);
  assert.equal(recent.message.payload.state, "off");
});

test("selection writes only the requested native track and confirms the read-back", async () => {
  const harness = makeMainBridge({ initialSelection: "off" });
  harness.dispatch(setTrackRequest(manualIdentity()));
  const result = await waitForMessage(harness, "youtube-caption-set");
  assert.equal(result.status, "ok");
  assert.equal(harness.selectedTrack().vss_id, ".en");
  assert.equal(JSON.stringify(result).includes("private-synthetic-value"), false);
});

test("selection rejects a foreign video and an unknown track, but waits for a busy cue transaction", async () => {
  vi.useFakeTimers();
  const harness = makeMainBridge({ initialSelection: "off", responseDelayMs: 300 });
  harness.dispatch({ ...setTrackRequest(manualIdentity()), videoId: "ijklmnop" });
  assert.equal((await waitForMessage(harness, "youtube-caption-set")).status, "route_mismatch");

  harness.posted.length = 0;
  harness.dispatch(setTrackRequest({ ...manualIdentity(), vssId: ".missing" }));
  await vi.advanceTimersByTimeAsync(1);
  assert.equal((await waitForMessage(harness, "youtube-caption-set")).status, "track_unavailable");

  harness.posted.length = 0;
  harness.dispatch(cueRequest(manualIdentity()));
  await vi.advanceTimersByTimeAsync(20);
  harness.dispatch(setTrackRequest(manualIdentity(), `youtube-sel:${VIDEO_ID}:9`));
  await vi.advanceTimersByTimeAsync(350);
  const selection = await waitForMessage(harness, "youtube-caption-set");
  assert.equal(selection.status, "ok");
  assert.equal(selection.requestId, `youtube-sel:${VIDEO_ID}:9`);
  assert.equal(harness.selectedTrack().vss_id, MANUAL.vss_id);
});

test("a user change during a download publishes external and keeps the user's track", async () => {
  const harness = makeMainBridge({ initialSelection: "off", responseDelayMs: 300 });
  harness.dispatch(cueRequest(manualIdentity()));
  await new Promise((resolve) => setTimeout(resolve, 25));
  harness.setTrack(ASR);
  harness.emitCaptionsChanged();
  const result = await waitForResult(harness, "youtube-cue:abcdefgh:1");
  assert.equal(result.status, "user_changed");
  assert.equal(harness.selectedTrack().vss_id, "a.en", "the transaction never restores over the user's choice");
  const changed = harness.posted.filter((item) => item.message.type === "youtube-caption-selection-changed")
    .at(-1)?.message.payload;
  assert.equal(changed?.cause, "external");
});

test("a cancelled queued write never reaches the native track option", async () => {
  const harness = makeMainBridge({ initialSelection: "manual" });
  const requestId = `youtube-sel:${VIDEO_ID}:4`;
  // 同一事件循环内先排入写回再撤单：桥必须在 setOption 之前看到取消。
  harness.dispatch(setTrackRequest({
    languageCode: "en", vssId: "a.en", kind: "asr", translationLanguageCode: "",
    name: "English (auto-generated)"
  }, requestId));
  harness.cancelWrite(requestId);
  const result = await waitForMessage(harness, "youtube-caption-set");
  assert.equal(result.status, "cancelled");
  assert.equal(result.requestId, requestId);
  assert.equal(harness.selectedTrack().vss_id, ".en", "the native track keeps the user's selection");
});

test("a cancelled write stops confirming instead of reporting the takeover as success", async () => {
  const harness = makeMainBridge({ initialSelection: "off" });
  const requestId = `youtube-sel:${VIDEO_ID}:5`;
  harness.dispatch(setTrackRequest(manualIdentity(), requestId));
  harness.cancelWrite(requestId);
  const result = await waitForMessage(harness, "youtube-caption-set");
  assert.notEqual(result.status, "ok", "a cancelled write never reports success");
});

test("a real user change during a write confirmation is published as external, not extension", async () => {
  vi.useFakeTimers();
  const harness = makeMainBridge({ pairedEvents: true, selectionDelayMs: 20 });
  harness.dispatch(setTrackRequest(manualIdentity(), `youtube-sel:${VIDEO_ID}:6`));
  await vi.advanceTimersByTimeAsync(1);
  harness.setTrack(ASR);
  await vi.advanceTimersByTimeAsync(55);
  const changed = selectionChanges(harness).at(-1);
  assert.equal(changed?.cause, "external");
  assert.equal(changed?.identity.vssId, "a.en");
  const reply = harness.posted.find((item) => item.message.type === "youtube-caption-set");
  assert.equal(reply?.message.payload.status, "user_changed");
});

test("the write's own target selection is attributed to the extension", async () => {
  vi.useFakeTimers();
  const harness = makeMainBridge({ pairedEvents: true });
  harness.dispatch(setTrackRequest(manualIdentity(), `youtube-sel:${VIDEO_ID}:7`));
  await vi.advanceTimersByTimeAsync(1);
  assert.deepEqual(selectionChanges(harness).map((event) => [event.state, event.cause, event.identity?.vssId]), [
    ["selected", "extension", ".en"]
  ]);
});

test("audioLanguage projects only a real language code, never the audio track id", async () => {
  const harness = makeMainBridge({ initialSelection: "off" });
  harness.setAudioTrack({ audioTrackId: "en.1", languageCode: "en" });
  harness.dispatch(selectionRequest());
  const withLanguage = await waitForMessage(harness, "youtube-caption-selection");
  assert.equal(withLanguage.audioLanguage, "en");

  harness.setAudioTrack({ audioTrackId: "ja.2", languageCode: "ja.2" });
  harness.dispatch(selectionRequest(`youtube-sel:${VIDEO_ID}:8`));
  const idOnly = await waitForMessage(harness, "youtube-caption-selection");
  assert.equal(idOnly.audioLanguage, null, "an id-shaped value is not a language code");

  harness.setAudioTrack({ audioTrackId: "ja.2" });
  harness.dispatch(selectionRequest(`youtube-sel:${VIDEO_ID}:9`));
  const missing = await waitForMessage(harness, "youtube-caption-selection");
  assert.equal(missing.audioLanguage, null);
});

function selectionChanges(harness) {
  return harness.posted.filter((item) => item.message.type === "youtube-caption-selection-changed")
    .map((item) => item.message.payload);
}

test("paired captionschanged publishes only the final selected track and deduplicates it", async () => {
  vi.useFakeTimers();
  const harness = makeMainBridge({ pairedEvents: true });
  harness.setTrack(MANUAL);
  await vi.advanceTimersByTimeAsync(1);
  harness.emitCaptionsChanged(MANUAL);
  await vi.advanceTimersByTimeAsync(1);
  assert.deepEqual(selectionChanges(harness).map((event) => [event.state, event.identity?.vssId]), [
    ["selected", ".en"]
  ]);
});

test("paired cue transactions spanning 150ms publish only their final restored selection", async () => {
  vi.useFakeTimers();
  const harness = makeMainBridge({ initialSelection: "manual", pairedEvents: true, responseDelayMs: 75 });
  const japanese = { ...MANUAL, languageCode: "ja", vss_id: ".ja", displayName: "Japanese" };
  harness.nativeTracks.push(japanese);
  harness.dispatch(cueRequest(manualIdentity()));
  await vi.advanceTimersByTimeAsync(76);
  harness.dispatch(cueRequest({
    languageCode: "ja", vssId: ".ja", kind: "", translationLanguageCode: "", name: ""
  }, `youtube-cue:${VIDEO_ID}:2`));
  await vi.advanceTimersByTimeAsync(76);
  assert.deepEqual(harness.posted.filter((item) => item.message.type === "youtube-caption-body")
    .map((item) => item.message.payload.status), ["ok", "ok"]);
  assert.deepEqual(selectionChanges(harness).map((event) => [event.state, event.cause, event.identity?.vssId]), [
    ["selected", "extension", ".en"]
  ]);
});

test("a single external close publishes Off once even if the host repeats the event", async () => {
  vi.useFakeTimers();
  const harness = makeMainBridge({ initialSelection: "manual" });
  harness.setTrack({});
  harness.emitCaptionsChanged();
  await vi.advanceTimersByTimeAsync(1);
  harness.emitCaptionsChanged();
  await vi.advanceTimersByTimeAsync(1);
  assert.deepEqual(selectionChanges(harness).map((event) => [event.state, event.cause]), [["off", "external"]]);
});

test("a transient Off during a write waits for the target and preserves extension ownership", async () => {
  vi.useFakeTimers();
  const harness = makeMainBridge({ pairedEvents: true, selectionDelayMs: 20 });
  harness.dispatch(setTrackRequest(manualIdentity()));
  await vi.advanceTimersByTimeAsync(55);
  const reply = harness.posted.find((item) => item.message.type === "youtube-caption-set");
  assert.equal(reply?.message.payload.status, "ok");
  assert.equal(selectionChanges(harness).at(-1)?.cause, "extension");
});

test("cue selection and restoration tolerate transient Off until their target is confirmed", async () => {
  vi.useFakeTimers();
  const harness = makeMainBridge({ initialSelection: "manual", pairedEvents: true, selectionDelayMs: 20 });
  harness.dispatch(cueRequest(translatedAsrIdentity()));
  await vi.advanceTimersByTimeAsync(150);
  const reply = harness.posted.find((item) => item.message.type === "youtube-caption-body");
  assert.equal(reply?.message.payload.status, "ok");
  assert.equal(harness.selectedTrack().vss_id, ".en");
});

for (const [label, initialSelection, userTrack] of [
  ["Off", "off", {}],
  ["the original track", "manual", MANUAL]
]) {
  test(`a user choosing ${label} during cue loading is external and cancels restoration`, async () => {
    vi.useFakeTimers();
    const harness = makeMainBridge({ initialSelection, pairedEvents: true, responseDelayMs: 300 });
    harness.dispatch(cueRequest(translatedAsrIdentity()));
    await vi.advanceTimersByTimeAsync(25);
    harness.setTrack(userTrack);
    await vi.advanceTimersByTimeAsync(1);
    const reply = harness.posted.find((item) => item.message.type === "youtube-caption-body");
    assert.equal(reply?.message.payload.status, "user_changed");
    assert.equal(selectionChanges(harness).at(-1)?.cause, "external");
    assert.equal(harness.selectedTrack().vss_id, userTrack.vss_id);
  });
}

function loadSelectedAsrOnChange(harness) {
  let started = false;
  harness.onPosted((message) => {
    if (started || message.type !== "youtube-caption-selection-changed" ||
        message.payload.cause !== "extension" || message.payload.identity?.vssId !== ASR.vss_id) return;
    started = true;
    harness.dispatch(cueRequest({ ...translatedAsrIdentity(), translationLanguageCode: "" }));
  });
}

test("first subtitle selection succeeds after its own cue transaction outlasts the write confirmation", async () => {
  vi.useFakeTimers();
  const harness = makeMainBridge({
    initialSelection: "manual", pairedEvents: true, selectionDelayMs: 1020, responseDelayMs: 1200
  });
  loadSelectedAsrOnChange(harness);
  const result = harness.nativeSelection.select(ASR.vss_id, { signal: new AbortController().signal });
  await vi.advanceTimersByTimeAsync(3500);
  assert.equal(harness.posted.find((item) => item.message.type === "youtube-caption-body")?.message.payload.status, "ok");
  assert.equal((await result).ok, true);
  assert.equal(harness.selectedTrack().vss_id, ASR.vss_id);
});

test("first subtitle selection waits for an active cue transaction before writing its target", async () => {
  vi.useFakeTimers();
  const harness = makeMainBridge({
    initialSelection: "manual", pairedEvents: true, selectionDelayMs: 1020, responseDelayMs: 2200
  });
  harness.dispatch(cueRequest(translatedAsrIdentity()));
  await vi.advanceTimersByTimeAsync(100);
  const result = harness.nativeSelection.select(ASR.vss_id, { signal: new AbortController().signal });
  await vi.advanceTimersByTimeAsync(6000);
  assert.equal(harness.posted.find((item) => item.message.type === "youtube-caption-body")?.message.payload.status, "ok");
  assert.equal((await result).ok, true);
  assert.equal(harness.selectedTrack().vss_id, ASR.vss_id);
  assert.equal(harness.selectedTrack().translationLanguage, undefined);
});

test("an external third track during cue-aware confirmation supersedes the first subtitle selection", async () => {
  vi.useFakeTimers();
  const harness = makeMainBridge({
    initialSelection: "manual", pairedEvents: true, selectionDelayMs: 1020, responseDelayMs: 1200
  });
  const japanese = { ...MANUAL, languageCode: "ja", vss_id: ".ja", displayName: "Japanese" };
  harness.nativeTracks.push(japanese);
  loadSelectedAsrOnChange(harness);
  const result = harness.nativeSelection.select(ASR.vss_id, { signal: new AbortController().signal });
  await vi.advanceTimersByTimeAsync(1100);
  harness.setTrack(japanese);
  await vi.advanceTimersByTimeAsync(2300);
  const selection = await result;
  assert.equal(selection.ok, false);
  assert.equal(selection.reason, "superseded");
  assert.equal(harness.selectedTrack().vss_id, japanese.vss_id);
  assert.equal(selectionChanges(harness).at(-1)?.cause, "external");
});

test("a temporary different cue track does not supersede the requested first subtitle", async () => {
  vi.useFakeTimers();
  const harness = makeMainBridge({
    initialSelection: "manual", pairedEvents: true, selectionDelayMs: 1020, responseDelayMs: 1200
  });
  let started = false;
  harness.onPosted((message) => {
    if (started || message.type !== "youtube-caption-selection-changed" ||
        message.payload.cause !== "extension" || message.payload.identity?.vssId !== ASR.vss_id) return;
    started = true;
    harness.dispatch(cueRequest(manualIdentity()));
  });
  const result = harness.nativeSelection.select(ASR.vss_id, { signal: new AbortController().signal });
  await vi.advanceTimersByTimeAsync(5000);
  assert.equal((await result).ok, true);
  assert.equal(harness.selectedTrack().vss_id, ASR.vss_id);
});

for (const action of ["abort", "route round trip", "external choice"]) {
  test(`a queued first subtitle write is cancelled by ${action} without overwriting the native choice`, async () => {
    vi.useFakeTimers();
    const harness = makeMainBridge({
      initialSelection: "manual", pairedEvents: true, responseDelayMs: 2200
    });
    const japanese = { ...MANUAL, languageCode: "ja", vss_id: ".ja", displayName: "Japanese" };
    harness.nativeTracks.push(japanese);
    harness.dispatch(cueRequest(translatedAsrIdentity()));
    await vi.advanceTimersByTimeAsync(100);
    const controller = new AbortController();
    const result = harness.nativeSelection.select(ASR.vss_id, { signal: controller.signal });
    await vi.advanceTimersByTimeAsync(100);
    if (action === "abort") controller.abort();
    if (action === "route round trip") {
      harness.navigate("ijklmnop");
      harness.navigate(VIDEO_ID);
    }
    if (action === "external choice") harness.setTrack(japanese);
    await vi.advanceTimersByTimeAsync(2500);
    const selection = await result;
    assert.equal(selection.ok, false);
    const reasons = {
      abort: "aborted", "route round trip": "context_changed", "external choice": "superseded"
    };
    assert.equal(selection.reason, reasons[action]);
    const expected = { abort: MANUAL, "route round trip": ASR, "external choice": japanese };
    assert.equal(harness.selectedTrack().vss_id, expected[action].vss_id);
  });
}

test("a first subtitle write without a native acknowledgement still fails confirmation", async () => {
  vi.useFakeTimers();
  const harness = makeMainBridge({ initialSelection: "off" });
  // 宿主拒绝应用目标：与成功用例使用同一选择消息，只移除原生确认。
  harness.player.setOption = () => {};
  const result = harness.nativeSelection.select(ASR.vss_id, { signal: new AbortController().signal });
  await vi.advanceTimersByTimeAsync(2000);
  const selection = await result;
  assert.equal(selection.ok, false);
  assert.equal(selection.reason, "confirmation_failed");
  assert.equal(harness.selectedTrack().vss_id, undefined);
});

test("repeated cue transactions cannot extend a queued first subtitle write past its total deadline", async () => {
  vi.useFakeTimers();
  const harness = makeMainBridge({
    initialSelection: "manual", pairedEvents: true, responseDelayMs: 3500
  });
  let cueCount = 1;
  harness.onPosted((message) => {
    if (message.type === "youtube-caption-body" && cueCount < 4) {
      cueCount += 1;
      harness.dispatch(cueRequest(manualIdentity(), `youtube-cue:${VIDEO_ID}:${cueCount}`));
    }
  });
  harness.dispatch(cueRequest(manualIdentity()));
  await vi.advanceTimersByTimeAsync(100);
  const result = harness.nativeSelection.select(ASR.vss_id, { signal: new AbortController().signal });
  await vi.advanceTimersByTimeAsync(13850);
  const selection = await result;
  assert.equal(selection.ok, false);
  assert.equal(selection.reason, "confirmation_failed");
  await vi.advanceTimersByTimeAsync(2000);
  assert.equal(harness.selectedTrack().vss_id, MANUAL.vss_id);
});

for (const host of ["www.youtube.com", "www.youtube-nocookie.com"]) {
  test(`embedded ${host} accepts only requests from its own window, even at the same origin`, async () => {
    const harness = makeMainBridge({ frameUrl: `https://${host}/embed/${VIDEO_ID}` });
    const request = cueRequest(manualIdentity());
    harness.dispatch(request, { parentWindow: true });
    assert.equal(harness.requestUrls.length, 0);
    assert.equal(harness.posted.length, 0);
    harness.dispatch(request);
    const payload = await waitForResult(harness, request.requestId);
    assert.equal(payload.status, "ok");
    assert.ok(harness.posted.every(item => item.origin === `https://${host}`));
    assert.ok(!JSON.stringify(harness.posted).includes("private-synthetic-value"));
  });
}

test("YouTube /live/{id} watch page resolves current video id and returns captions", async () => {
  const harness = makeMainBridge({ frameUrl: `https://www.youtube.com/live/${VIDEO_ID}` });
  const request = cueRequest(manualIdentity());
  harness.dispatch(request);
  const payload = await waitForResult(harness, request.requestId);
  assert.equal(payload.status, "ok");
  assert.equal(harness.posted.length > 0, true);
});
