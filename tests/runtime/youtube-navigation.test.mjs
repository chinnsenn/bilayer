import { afterEach, test, vi } from "vitest";
import assert from "node:assert/strict";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";
import { waitForCondition } from "./helpers/test-wait.mjs";
const graph = await prepareModuleGraph({
  modules: { content: new URL("../../extension/src/content/content.ts", import.meta.url) },
  stubs: [
    { specifier: /^wxt\/utils\/inject-script$/, code: "export async function injectScript() {}" },
    { specifier: "../i18n", code: `export const t = (key) => key;
      export const isRegisteredLocale = (v) => v === "en" || v === "zh_CN";
      export const resolveNativeCopyLocale = (_host, ui) => ui === "zh_CN" ? "zh_CN" : "en";
      export const translator = { initialize: async () => {}, setFallback() {},
        ensureBundle: async () => true, setNativeCopyLocale() {}, nativeCopyT: () => t,
        instance: { on() {}, off() {}, t } };` },
    { specifier: "./playerSettingsButton", code: `export function createPlayerSettingsButton() {
      return { update() {}, refresh() {}, dispose() {}, openMenu() {}, enableGlyphFallback() {} };
    }` },
    { specifier: "./secondarySubtitleColumn", code: `export function createSecondarySubtitleColumn() {
      return { status: "unavailable", update() {}, dispose() {} };
    }` },
    { specifier: "./playerPrompts", code: `export function createPlayerPrompts() {
      return { update() {}, coach() {}, dispose() {} };
    }` },
    { specifier: "./subtitleContextMenu", code: `export function createSubtitleContextMenu() {
      return { opened: false, open() { return false; }, close() {}, dispose() {}, getHost() { return null; } };
    }` },
    { specifier: "./overlay", code: `export function createSubtitleOverlay() {
      return { applySettings() {}, mount() {}, refreshLayout() {}, getSubtitleRects: () => [],
        unmount() {}, render: (frame) => globalThis.frames.push(frame ?? {}),
        getContextTarget: () => null, getContextTexts: () => ({ primary: "", secondary: "" }),
        showEditAffordance: () => false, hideEditAffordance() {}, isEditAffordanceTarget: () => false,
        setEditMode() {}, setEditRole() {}, clearEditDraft() {}, setEditIntentHandler() {},
        setContextMenuHandler() {}, setLineLabels() {}, restoreContextFocus() {} };
    }` }
  ]
});
const VIDEO_ID = "abcdefgh";
const PLAYBACK_URL = `https://www.youtube.com/watch?v=${VIDEO_ID}`;
const TRACK_KEY = "youtube:.en:manual";
const controllers = [];
afterEach(() => {
  for (const controller of controllers.splice(0)) controller.dispose();
  vi.useRealTimers();
});

async function flush() {
  for (let round = 0; round < 6; round++) {
    for (let index = 0; index < 40; index++) await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
  }
}
async function waitFor(check, message) {
  await waitForCondition(check, `等待超时：${message}`, 5000);
}
function eventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) { listeners.get(type)?.delete(listener); },
    emit(type, event) { for (const listener of listeners.get(type) ?? []) listener(event); }
  };
}

async function createPage() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  const frames = [];
  const queries = [];
  const runtimeEvents = new Set();
  let holdReports = false;
  const window = {
    ...eventTarget(), location: new URL(PLAYBACK_URL), innerWidth: 1280, innerHeight: 720,
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    MutationObserver: class { observe() {} disconnect() {} },
    postMessage(message) {
      if (message.type === "query-youtube-caption-tracks") {
        queries.push(message);
        if (!holdReports) queueMicrotask(() => respond(message));
      } else if (message.type === "query-youtube-caption-selection") {
        queueMicrotask(() => deliver("youtube-caption-selection", {
          requestId: message.requestId, videoId: VIDEO_ID, state: "selected",
          identity: { languageCode: "en", vssId: ".en", kind: "", name: "English" }
        }));
      } else if (message.type === "read-youtube-caption-body") {
        queueMicrotask(() => deliver("youtube-caption-body", {
          requestId: message.requestId, videoId: VIDEO_ID, identity: message.identity,
          status: "ok", contentType: "application/json",
          text: JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 3000,
            segs: [{ utf8: "Source line." }] }] })
        }));
      }
    }
  };
  window.top = window;
  const video = {
    ...eventTarget(), currentTime: 1, playbackRate: 1, paused: true,
    parentElement: null, closest: () => null
  };
  const root = { append() {}, getAttribute: () => "en" };
  const document = {
    ...eventTarget(), documentElement: root, head: root, body: root, hidden: false,
    querySelector: (selector) => selector === "video" ? video : null,
    createElement: () => ({ remove() {} })
  };
  function deliver(type, payload) {
    window.emit("message", { source: window, origin: window.location.origin,
      data: { source: "bilayer-bridge", type, payload } });
  }
  function respond(query, language = "en") {
    deliver("youtube-caption-tracks", {
      requestId: query.requestId, videoId: VIDEO_ID, reportedTrackCount: 1,
      captionTracks: [{ languageCode: language, vssId: `.${language}`, name: "English" }]
    });
  }
  const identity = { providerId: "p", model: "actual", modelParametersKey: '{"temperature":0.2}' };
  const settings = {
    myLanguage: "zh-CN", secondSubtitle: { kind: "ai" }, aiWaitForFirstSubtitle: false,
    guidance: { aiCostAcknowledged: true }
  };
  const runtime = {
    runtime: {
      id: "extension-id", lastError: null,
      getURL: (path) => `chrome-extension://extension-id/${path}`,
      onMessage: {
        addListener: (listener) => runtimeEvents.add(listener),
        removeListener: (listener) => runtimeEvents.delete(listener)
      },
      sendMessage(message, callback) {
        assert.equal(this, runtime.runtime);
        const respond = (response) => { callback?.(response); return Promise.resolve(response); };
        switch (message.type) {
          case "BILAYER_TRANSLATION_BLOCK": {
            const response = respond({ ok: true });
            const block = message.message;
            if (block.type !== "block.open") return response;
            const emit = (type, fields) => {
              for (const listener of [...runtimeEvents]) listener({ type: "BILAYER_TRANSLATION_BLOCK_EVENT",
                message: { contextKey: block.contextKey, generation: block.generation, planRevision: block.planRevision, blockId: block.blockId, type, ...fields } }, { id: "extension-id" }, () => {});
            };
            for (const { id } of block.items) emit("block.accepted", { id, text: "译文。", acceptedAt: Date.now() });
            emit("block.completed", { acceptedIds: block.expectedIds, missingIds: [], timing: {} });
            return response;
          }
          case "BILAYER_INSTALL_YOUTUBE_BRIDGE":
            return respond({ ok: true, videoId: VIDEO_ID });
          case "BILAYER_GET_CONTENT_SITE_ACCESS":
            return respond({ ok: true, granted: true });
          case "BILAYER_AI_READINESS":
            return respond({ ok: true, configured: true, cacheIdentity: identity });
          case "BILAYER_READ_TRANSLATION_CUES":
            return respond({ ok: true, rows: [] });
          case "BILAYER_READ_GUIDANCE":
            return respond({ ok: true, guidance: settings.guidance });
          default:
            return respond({ ok: true });
        }
      }
    },
    storage: {
      local: { get(_keys, callback) { callback(settings); } },
      onChanged: { addListener() {}, removeListener() {} }
    }
  };
  const result = graph.run({
    window, document, location: window.location, navigator: { language: "en" },
    browser: runtime, frames, setTimeout, clearTimeout, setInterval, clearInterval, Date,
    requestAnimationFrame: window.requestAnimationFrame, cancelAnimationFrame: window.cancelAnimationFrame
  });
  const controller = result.modules.content.startContent();
  controllers.push(controller);
  await flush();
  return {
    frames, queries, respond,
    holdReports() { holdReports = true; },
    go(url) { window.location.href = url; },
    reload() {
      for (const listener of runtimeEvents) {
        listener({ type: "BILAYER_RELOAD" }, { id: "extension-id" }, () => {});
      }
    },
    state() {
      let state;
      for (const listener of runtimeEvents) {
        listener({ type: "BILAYER_GET_STATE" }, { id: "extension-id" }, (value) => { state = value; });
      }
      return state;
    },
    async advance(ms) { await vi.advanceTimersByTimeAsync(ms); await flush(); }
  };
}

async function assertRestored(page) {
  await waitFor(
    () => page.frames.at(-1)?.secondaryCues?.some((cue) => cue.text === "译文。"),
    "同片双字幕未恢复",
  );
  const state = page.state();
  assert.equal(state.mediaId, `youtube:${VIDEO_ID}`);
  assert.equal(state.subtitleAvailability, "available");
  assert.equal(state.nativeSelection.state, "selected");
  assert.equal(state.selectedTrackKeys.primary, TRACK_KEY);
  assert.ok(page.frames.at(-1).primaryCues?.some((cue) => cue.text === "Source line."));
  assert.ok(page.frames.at(-1).secondaryCues?.some((cue) => cue.text === "译文。"));
}

test.each(["https://www.youtube.com/", "https://www.youtube.com/results?search_query=synthetic"])(
  "YouTube restores both subtitles after leaving for %s and returning to the same video",
  async (nonPlaybackUrl) => {
    const page = await createPage();
    await assertRestored(page);
    page.go(nonPlaybackUrl);
    await page.advance(500);
    assert.equal(page.state().mediaId, "");
    assert.equal(page.state().tracks.length, 0);
    page.go(PLAYBACK_URL);
    await page.advance(500);
    assert.equal(page.state().subtitleAvailability, "available", "同指纹轨道必须重新发布");
    await assertRestored(page);
  }
);

test("YouTube rejects an old pending track report after leaving and returning to the same video", async () => {
  const page = await createPage();
  await assertRestored(page);
  page.holdReports();
  page.reload();
  await flush();
  const oldQuery = page.queries.at(-1);
  page.go("https://www.youtube.com/");
  await page.advance(500);
  page.go(PLAYBACK_URL);
  await page.advance(500);
  const freshQuery = page.queries.at(-1);

  page.respond(oldQuery, "ja");
  await flush();
  assert.equal(page.state().tracks.length, 0, "同视频旧世代回包不能填充新会话");
  assert.equal(page.state().subtitleAvailability, "unknown");
  assert.notEqual(freshQuery.requestId, oldQuery.requestId);
  page.respond(freshQuery);
  await flush();
  await assertRestored(page);
  page.respond(oldQuery, "ja");
  await flush();
  assert.equal(page.state().tracks.some((track) => track.language === "ja"), false);
  await assertRestored(page);
});
