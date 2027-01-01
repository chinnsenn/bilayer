// [INPUT]: 嵌入帧入口、播放会话、字幕缓存与浏览器事件替身。
// [OUTPUT]: 验证授权边界、帧内选轨、字幕交接、迟到响应与清理。
// [POS]: runtime/ 的 Vimeo 嵌入帧集成回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { afterEach, expect, test, vi } from "vitest";
import { startVimeoEmbed } from "../../extension/src/content/vimeoEmbed.ts";

const mock = vi.hoisted(() => ({ adapter: vi.fn(), overlay: vi.fn(), button: vi.fn() }));
vi.mock("../../extension/src/content/vimeoAdapter.ts", () => ({ createVimeoAdapter: mock.adapter }));
vi.mock("../../extension/src/content/overlay.ts", () => ({ createSubtitleOverlay: mock.overlay }));
vi.mock("../../extension/src/content/playerSettingsButton.ts", () => ({ createPlayerSettingsButton: mock.button }));
vi.mock("../../extension/src/i18n.ts", () => ({
  translator: { setFallback() {}, initialize() {}, instance: { on() {}, off() {} } },
}));

const tick = () => new Promise(resolve => setImmediate(resolve));
const identity = { mediaId: "vimeo:123", contextKey: "vimeo:123" };
const tracks = ["en", "fr", "de"].map(language => ({
  key: language, label: language, language, format: "text", origin: "human", type: "manual",
}));
const cues = text => [{ text, startMs: 1000, endMs: 2000 }];
function listeners() {
  const events = new Set();
  return {
    addListener(fn) { events.add(fn); },
    removeListener(fn) { events.delete(fn); },
    emit(...args) { for (const fn of events) fn(...args); },
    get size() { return events.size; },
  };
}

function fixture() {
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("navigator", { language: "en" });
  const onMessage = listeners();
  const onChanged = listeners();
  const sendMessage = vi.fn(async () => ({ ok: true, granted: true }));
  const settings = { enabled: true, sites: { vimeo: true }, myLanguage: "fr", secondSubtitle: { kind: "ai" } };
  const get = vi.fn(async () => structuredClone(settings));
  const api = {
    runtime: { id: "bilayer", onMessage, sendMessage, getURL: path => path },
    storage: { local: { get }, onChanged },
  };
  const announce = (sender = { id: "bilayer" }) =>
    onMessage.emit({ type: "BILAYER_CONTENT_SITE_ACCESS_CHANGED" }, sender);
  const change = patch => {
    Object.assign(settings, patch);
    onChanged.emit(Object.fromEntries(Object.entries(patch).map(([key, newValue]) => [key, { newValue }])), "local");
  };
  const getSubtitleCues = vi.fn(async track => cues(track.language));
  const dispose = vi.fn();
  const hidden = vi.fn();
  const unmount = vi.fn();
  const video = { currentTime: 1.3 };
  let playback, menu, current, singleLine, replaceTracks;
  mock.adapter.mockImplementation(() => {
    let report, selected, revision = 0;
    function select(trackKey) {
      selected({ snapshot: { contextKey: identity.contextKey, revision: ++revision, state: "selected",
        trackKey, audioLanguage: null, recommendedTrackKey: "en", siteLanguage: "en" }, cause: "extension" });
      return { ok: true };
    }
    replaceTracks = list => {
      report({ ...identity, tracks: list, contextChanged: !list.length });
      select(list[0]?.key ?? null);
    };
    const requestTracks = () => replaceTracks(tracks);
    return {
      mediaContext: () => identity, dispose, getSubtitleCues, setNativeSubtitlesHidden: hidden,
      geometry: { observe: () => () => {} },
      requestTracks,
      observePageData(fn) { report = fn; return () => {}; },
      nativeSelection: { select, observe(fn) { selected = fn; return () => {}; } },
      observeVideos(fn) { fn(video); requestTracks(); return () => {}; },
      bindPlayback(_, handlers) { playback = handlers; return () => {}; },
    };
  });
  mock.button.mockImplementation(options => {
    menu = options;
    return { update() {}, dispose() {} };
  });
  mock.overlay.mockImplementation(options => ({
    applySettings() {}, mount() {}, unmount,
    render(rows) {
      current = [rows?.primaryCues[0]?.text, rows?.secondaryCues[0]?.text];
      singleLine = rows?.singleLine;
      options.onCueVisibilityChange(current.some(Boolean));
    },
  }));
  return {
    api, change, announce, sendMessage, get, getSubtitleCues, dispose, unmount,
    start: () => startVimeoEmbed(api), state: () => menu.getState(),
    act: action => menu.onAction(action), rows: () => current, singleLine: () => singleLine, hidden: () => hidden.mock.lastCall[0],
    replaceTracks(list) { replaceTracks(list); },
    seek(time) { video.currentTime = time; playback.seeked(); },
  };
}
afterEach(() => {
  globalThis.bilayerOptionalDispose?.();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test("embedded Vimeo defers preferences and ignores stale grants and untrusted notifications", async () => {
  const f = fixture();
  let grant;
  f.sendMessage.mockImplementationOnce(() => new Promise(resolve => { grant = resolve; }))
    .mockResolvedValueOnce({ ok: true, granted: false });
  const first = f.start();
  expect(f.start().dispose).toBe(first.dispose);
  f.announce({ id: "other" });
  f.announce({ id: "bilayer", tab: {} });
  expect(f.sendMessage).toHaveBeenCalledTimes(1);
  f.announce();
  await tick();
  grant({ ok: true, granted: true });
  await tick();
  expect(f.get).not.toHaveBeenCalled();
  expect(mock.adapter).not.toHaveBeenCalled();
  f.announce();
  await tick();
  expect(mock.adapter).toHaveBeenCalledTimes(1);
  expect(f.get.mock.lastCall[0]).not.toContain("providers");
  expect(f.state().nativeOnly).toBe(true);
  expect(f.state().settings.secondSubtitle).toEqual({ kind: "native" });
  for (const kind of ["ai", "auto"]) expect(await f.act({ type: "secondSubtitle", value: { kind } })).toBe(false);
  expect(await f.act({ type: "targetLanguage", value: "de" })).toBe(false);
  expect(f.sendMessage.mock.calls.every(([msg]) => msg.type === "BILAYER_GET_CONTENT_SITE_ACCESS")).toBe(true);
});

test("embedded Vimeo renders native pairs, swaps, seeks, retimes and toggles both layers", async () => {
  const f = fixture();
  f.start();
  await tick();
  expect(f.rows()).toEqual(["en", "fr"]);
  expect(f.singleLine()).toBe(false);
  expect(f.hidden()).toBe(true);
  await f.act({ type: "swap" });
  expect(f.rows()).toEqual(["fr", "en"]);
  await f.act({ type: "translationOnly", value: true });
  expect(f.rows()).toEqual(["fr", undefined]);
  expect(f.singleLine()).toBe(true);
  f.seek(2.1);
  expect(f.hidden()).toBe(false);
  await f.act({ type: "timingOffset", value: -200 });
  expect(f.rows()).toEqual(["fr", undefined]);
  await f.act({ type: "visibility", value: false });
  expect(f.rows()).toEqual([undefined, undefined]);
  expect(f.hidden()).toBe(true);
  await f.act({ type: "visibility", value: true });
  await f.act({ type: "translationOnly", value: false });
  await f.act({ type: "firstSubtitle", trackKey: "de" });
  await tick();
  expect(f.rows()).toEqual(["fr", "de"]);
  const pick = trackKey => f.act({ type: "secondSubtitle", value: { kind: "track", trackKey } });
  expect(await pick("de")).toBe(false);
  expect(await pick("missing")).toBe(false);
  expect(await pick("en")).toBe(true);
  await tick();
  expect(f.rows()).toEqual(["en", "de"]);
  await f.act({ type: "secondSubtitle", value: { kind: "off" } });
  await tick();
  expect(f.rows()).toEqual([undefined, "de"]);
  expect(f.singleLine()).toBe(true);
});

test("embedded Vimeo discards late cues, yields to native on failure and retries on reload", async () => {
  const f = fixture();
  let release;
  f.getSubtitleCues.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  f.start();
  await tick();
  expect(f.hidden()).toBe(false);
  await f.act({ type: "firstSubtitle", trackKey: "de" });
  await tick();
  release(cues("late"));
  await tick();
  expect(f.rows()).toEqual(["de", "fr"]);
  f.getSubtitleCues.mockRejectedValueOnce(new Error("missing"));
  await f.act({ type: "reload" });
  await tick();
  expect(f.hidden()).toBe(false);
  expect(f.rows()).toEqual([undefined, undefined]);
  await f.act({ type: "reload" });
  await tick();
  expect(f.rows()).toEqual(["en", "fr"]);
});

test("embedded Vimeo reloads both tracks after the host clears a playback error", async () => {
  const f = fixture();
  f.start();
  await tick();
  expect(f.rows()).toEqual(["en", "fr"]);
  f.replaceTracks([]);
  await tick();
  expect(f.rows()).toEqual([undefined, undefined]);
  expect(f.hidden()).toBe(false);
  f.getSubtitleCues.mockImplementation(async track => cues("new-" + track.language));
  f.replaceTracks(tracks);
  await tick();
  expect(f.rows()).toEqual(["new-en", "new-fr"]);
  expect(f.hidden()).toBe(true);
});

test("embedded Vimeo tears down on revoke, site disable, pagehide and final disposal", async () => {
  const f = fixture();
  const handle = f.start();
  await tick();
  f.change({ myLanguage: "de" });
  await tick();
  expect(f.rows()).toEqual(["en", "de"]);
  f.change({ sites: { vimeo: false } });
  expect(f.dispose).toHaveBeenCalledTimes(1);
  await tick();
  f.change({ sites: { vimeo: true } });
  await tick();
  window.dispatchEvent(new Event("pagehide"));
  f.announce();
  await tick();
  expect(mock.adapter).toHaveBeenCalledTimes(2);
  window.dispatchEvent(new Event("pageshow"));
  await tick();
  expect(mock.adapter).toHaveBeenCalledTimes(3);
  f.sendMessage.mockResolvedValueOnce({ ok: true, granted: false });
  f.announce();
  await tick();
  expect(f.unmount).toHaveBeenCalledTimes(3);
  handle.dispose();
  handle.dispose();
  expect(f.api.runtime.onMessage.size).toBe(0);
  expect(f.api.storage.onChanged.size).toBe(0);
  expect(globalThis.bilayerOptionalDispose).toBeUndefined();
});
