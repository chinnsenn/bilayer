// [INPUT]: 依赖 TED 适配器、合成 HLS 数据与运行时模块加载器。
// [OUTPUT]: 覆盖多栏 CC 交接、广告隔离、原生选轨与显隐、双语清单、片头校时、跨片去重与来源隔离。
// [POS]: TED 公开演讲的离线回归用例。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test } from "vitest";
import assert from "node:assert/strict";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";

const graph = await prepareModuleGraph({
  modules: { ted: new URL("../../extension/src/content/tedAdapter.ts", import.meta.url) },
});

const base = "https://hls.ted.com/project_masters/1253/";
const master = base + "manifest.m3u8?intro_master_id=9294";
const languages = ["en", "zh-cn"];
const manifest = ["#EXTM3U", ...languages.map(lang =>
  '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",LANGUAGE="' + lang + '",NAME="' + lang +
  '",URI="subtitles/' + lang + '.m3u8?intro_master_id=9294"')].join("\n");

function media(lang) {
  return [
    "#EXTM3U", "#EXTINF:3.5040,", lang + ".vtt?segment=-2&duration=30", "#EXT-X-DISCONTINUITY",
    "#EXTINF:30,", lang + ".vtt?segment=0&duration=30",
    "#EXTINF:30,", lang + ".vtt?segment=1&duration=30", "#EXT-X-ENDLIST",
  ].join("\n");
}

function fixture() {
  const { modules } = graph.run({});
  const reports = [];
  const requests = [];
  const attrs = new Set();
  const video = { parentElement: null, setAttribute: key => attrs.add(key), removeAttribute: key => attrs.delete(key) };
  const source = { slug: "example", hlsUrl: master, language: "en" };
  const pageWindow = { location: { href: "https://www.ted.com/talks/example" } };
  const pageDocument = {
    documentElement: { lang: "en" }, head: { append() {} },
    getElementById: () => ({ textContent: JSON.stringify({ props: { pageProps: { videoData: source } } }) }),
    querySelector: () => video, createElement: () => ({ remove() {} }),
  };
  const registry = {
    siteForUrl(url) {
      const mediaId = "ted:" + url.split("/").pop();
      return { siteId: "ted", mediaId, contextKey: mediaId, active: true, isPlaybackPage: true };
    },
  };
  const data = new Map([[master, manifest]]);
  for (const lang of languages) {
    const path = base + "subtitles/" + lang;
    data.set(path + ".m3u8?intro_master_id=9294", media(lang));
    const crossing = "00:00:28.491 --> 00:00:31.200\n" + lang + " crossing\n\n";
    data.set(path + ".vtt?segment=-2&duration=30", "WEBVTT\n\n00:00:00.000 --> 00:00:00.001\n\u00a0\n");
    data.set(path + ".vtt?segment=0&duration=30",
      "WEBVTT\n\n00:00:02.103 --> 00:00:04.678\n" + lang + " first\n\n" + crossing);
    data.set(path + ".vtt?segment=1&duration=30", "WEBVTT\n\n" + crossing + "00:00:32.000 --> 00:00:33.900\nend");
  }
  async function fetcher(url, options) {
    requests.push({ url, options });
    if (!data.has(url)) return new Response(null, { status: 404 });
    return new Response(await data.get(url));
  }
  const adapter = modules.ted.createTedAdapter({ registry, pageWindow, pageDocument, fetcher });
  adapter.observePageData(report => reports.push(report));
  return { adapter, reports, requests, source, pageWindow, pageDocument, data, attrs, video };
}

test("TED binds to the talk before preload videos and falls back on older players", () => {
  const { adapter, pageDocument } = fixture();
  const talk = { id: "video" };
  const legacy = { id: "legacy" };
  const preload = { id: "" };
  const matches = new Map([
    ["main video#video", talk],
    ["#talk-player video, [data-testid='video-player'] video", legacy],
    ["main video", preload],
  ]);
  pageDocument.querySelector = selector => matches.get(selector) ?? null;
  assert.equal(adapter.findVideo(), talk);
  matches.delete("main video#video");
  assert.equal(adapter.findVideo(), legacy);
  adapter.dispose();
});

test("TED preserves both renditions, offsets only at intro discontinuity and deduplicates crossing cues", async () => {
  const { adapter, reports, requests } = fixture();
  await adapter.requestTracks();
  const [report] = reports;
  assert.equal(report.contextKey, "ted:example");
  assert.equal(JSON.stringify(report).includes("https:"), false);
  assert.deepEqual(Array.from(report.tracks, track => track.language), languages);
  for (const track of report.tracks) {
    const cues = await adapter.getSubtitleCues(track);
    assert.deepEqual(Array.from(cues, cue => cue.startMs), [5607, 31995, 35504]);
    assert.equal(cues[1].text, track.language + " crossing");
    assert.equal((await adapter.nativeSelection.select(track.key, { signal: new AbortController().signal })).ok, true);
    assert.equal((await adapter.nativeSelection.read()).trackKey, track.key);
  }
  assert.ok(requests.every(({ options }) => options.credentials === "omit" && options.redirect === "error" &&
    options.referrerPolicy === "no-referrer" && options.mode === "cors"));
  adapter.dispose();
});

test("TED rejects cross-origin, wrong-project and stale talk inputs before requesting them", async () => {
  const { adapter, data, requests, source } = fixture();
  source.hlsUrl = master.replace("hls.ted.com", "hls.ted.com.example.org");
  await adapter.requestTracks();
  source.hlsUrl = master;
  source.slug = "previous";
  await adapter.requestTracks();
  assert.equal(requests.length, 0);
  source.slug = "example";
  data.set(master, manifest.replaceAll("subtitles/", "/project_masters/999/subtitles/"));
  assert.equal(await adapter.requestTracks(), false);
  data.set(master, manifest);
  await adapter.requestTracks();
  data.set(base + "subtitles/en.m3u8?intro_master_id=9294", media("en").replace("en.vtt", "https://example.org/en.vtt"));
  await assert.rejects(adapter.getSubtitleCues({ key: "ted:example:en" }));
  assert.ok(requests.every(({ url }) => url.startsWith(base) && !url.includes(".vtt")));
  adapter.dispose();
});

test("TED ignores late manifest after navigation, restores native captions on failed read and dispose", async () => {
  const { adapter, data, reports, pageWindow, source, attrs } = fixture();
  let release;
  data.set(master, new Promise(resolve => { release = resolve; }));
  const pending = adapter.requestTracks();
  pageWindow.location.href = "https://www.ted.com/talks/second";
  source.slug = "second";
  adapter.clearPlayerContext();
  release(manifest);
  await pending;
  assert.equal(reports.length, 0);
  await adapter.requestTracks();
  const track = reports[0].tracks[0];
  adapter.setNativeSubtitlesHidden(true);
  assert.equal(attrs.size, 0);
  await adapter.getSubtitleCues(track);
  assert.equal(attrs.size, 1);
  const key = base + "subtitles/en.vtt?segment=1&duration=30";
  const saved = data.get(key);
  data.delete(key);
  await assert.rejects(adapter.getSubtitleCues(track));
  assert.equal(attrs.size, 0);
  data.set(key, saved);
  await adapter.getSubtitleCues(track);
  assert.equal(attrs.size, 1);
  adapter.dispose();
  assert.equal(attrs.size, 0);
});

function playerFixture() {
  const setup = fixture();
  const { pageDocument, pageWindow, video } = setup;
  const events = new Map();
  pageDocument.addEventListener = (name, fn) => events.set(name, fn);
  pageDocument.removeEventListener = (name, fn) => {
    if (events.get(name) === fn) events.delete(name);
  };
  const observers = new Set();
  const styleObservers = new Map();
  pageWindow.MutationObserver = class {
    constructor(fn) { this.callback = records => fn(records, this); }
    observe(target, options) {
      if (options.childList) observers.add(this.callback);
      if (options.attributeFilter?.includes("style")) styleObservers.set(this.callback, target);
    }
    disconnect() { observers.delete(this.callback); styleObservers.delete(this.callback); }
  };
  const anchor = { querySelector: () => ({ getAttribute: () => "Subtitles" }) };
  const root = {
    parentElement: null,
    querySelectorAll: selector => selector === "#controls-container #media-control-bar" ? bars : [],
    querySelector: selector => root.querySelectorAll(selector)[0] ?? null,
  };
  const newBar = () => ({ parentElement: root, querySelector: selector =>
    selector.includes("#settings-control") ? anchor : null });
  let bar = newBar();
  let bars = [bar];
  video.style = { visibility: "visible" };
  video.parentElement = root;
  video.closest = selector => selector.includes("media-controller") ? root : null;
  function choose(name, dialog = "Subtitles") {
    const radio = {
      closest: () => ({ getAttribute: () => dialog, querySelector: () => radio }),
      querySelectorAll: () => name ? [{ textContent: "本地名称" }, { textContent: name }] : [],
    };
    events.get("click")?.({ target: { closest: () => radio } });
  }
  return { ...setup, anchor, choose, events, observers, styleObservers, bar, remount(narrow = false) {
    bar = newBar();
    bars = narrow ? [{ querySelector: () => null }, { querySelector: () => null }, bar] : [bar];
    for (const sync of observers) sync();
    return bar;
  } };
}

test("TED follows the caption row when the narrow layout adds central and top controls", async () => {
  const { adapter, remount, anchor } = playerFixture();
  adapter.observeVideos(() => {});
  await adapter.requestTracks();
  for (const narrow of [true, false]) {
    const bar = remount(narrow);
    assert.equal(adapter.controls.getMount().host, bar);
    assert.equal(adapter.controls.getMount().before, anchor);
  }
  adapter.dispose();
});

test("TED detaches during a pre-roll and rebinds the same talk on visibility changes alone", async () => {
  const { adapter, video, styleObservers, attrs, reports, pageDocument } = playerFixture();
  const ad = {};
  pageDocument.querySelector = selector => selector === "main video#video" ? video : ad;
  const videos = [];
  adapter.observeVideos(current => videos.push(current));
  await adapter.requestTracks();
  await adapter.getSubtitleCues(reports[0].tracks[0]);
  adapter.setNativeSubtitlesHidden(true);
  for (const visibility of ["hidden", "visible"]) {
    video.style.visibility = visibility;
    for (const [sync, target] of styleObservers) if (target === video) sync([{ target }]);
    const visible = visibility === "visible";
    assert.equal(adapter.findVideo(), visible ? video : null);
    assert.equal(Boolean(adapter.controls.getMount()), visible);
    assert.equal(attrs.size, Number(visible));
  }
  assert.deepEqual(videos, [video, null, video]);
  adapter.dispose();
  assert.equal(styleObservers.size, 0);
});

test("TED replaces only the adjacent CC after discovery and rebinds only controls when the bar changes", async () => {
  const { adapter, bar, anchor, observers, remount } = playerFixture();
  let videos = 0;
  let controls = 0;
  adapter.observeVideos(() => videos++);
  adapter.controls.observe(() => controls++);
  assert.equal(adapter.controls.getMount(), null, "retain native controls until the track list arrives");
  await adapter.requestTracks();
  const behavior = adapter.controlsBehavior;
  assert.equal(behavior.keepButtonWithNativeMenu, true);
  assert.equal(behavior.pinBeforeAnchor, true);
  assert.equal(behavior.omitSlotMargin, true);
  assert.match(behavior.hideNativeStyle, /^\[data-bilayer-player-settings\] \+ :is\(/);
  assert.match(behavior.hideNativeStyle, /#settings-control:has\(~ #settings-control\)/);
  assert.doesNotMatch(behavior.hideNativeStyle, /fullscreen/);
  assert.equal(adapter.controls.getMount().host, bar);
  assert.equal(adapter.controls.getMount().before, anchor);
  const initial = controls;
  for (const sync of observers) sync([{ target: bar }]);
  assert.ok(controls > initial, "repair a removed slot even when the caption anchor is reused");
  const before = controls;
  const replacement = remount();
  assert.equal(adapter.controls.getMount().host, replacement);
  assert.ok(controls > before);
  assert.equal(videos, 1);
  adapter.clearPlayerContext();
  assert.equal(adapter.controls.getMount(), null);
  adapter.dispose();
  assert.equal(observers.size, 0);
});

test("TED retains CC for a failed primary but keeps the panel available across secondary errors and cue gaps", async () => {
  const { adapter, data, reports, anchor, pageWindow } = playerFixture();
  await adapter.requestTracks();
  const [primary, secondary] = reports[0].tracks;
  await adapter.getSubtitleCues(primary);
  for (const hidden of [true, false]) {
    adapter.setNativeSubtitlesHidden(hidden);
    assert.equal(adapter.controls.getMount().before, anchor);
  }
  const primaryUrl = base + "subtitles/en.m3u8?intro_master_id=9294";
  data.delete(base + "subtitles/zh-cn.m3u8?intro_master_id=9294");
  await assert.rejects(adapter.getSubtitleCues(secondary));
  assert.equal(adapter.controls.getMount().before, anchor);
  data.delete(primaryUrl);
  await assert.rejects(adapter.getSubtitleCues(primary));
  assert.equal(adapter.controls.getMount(), null);
  data.set(primaryUrl, media("en"));
  await adapter.getSubtitleCues(primary);
  assert.equal(adapter.controls.getMount().before, anchor);
  pageWindow.location.href = "https://www.ted.com/talks/next";
  assert.equal(adapter.controls.getMount(), null);
  adapter.dispose();
});

test("TED follows native preferences, language and disable even without HTML textTracks", async () => {
  const { adapter, choose, pageWindow, pageDocument, attrs, events } = playerFixture();
  pageWindow.localStorage = { getItem: () => JSON.stringify({ isEnabled: true, language: "zh-CN" }) };
  let css = "";
  pageDocument.head.append = style => { css = style.textContent; };
  await adapter.requestTracks();
  assert.equal((await adapter.nativeSelection.read()).trackKey, "ted:example:zh-cn");
  const changes = [];
  adapter.nativeSelection.observe(event => {
    if (event.cause === "external") changes.push(event.snapshot.trackKey);
  });
  let visible = true;
  let toggles = 0;
  const binding = adapter.subtitleToggle.bind({ onToggleVisibility() {
    toggles++;
    visible = !visible;
    binding.update({ active: true, visible });
  } });
  binding.update({ active: true, visible });
  adapter.setNativeSubtitlesHidden(true);
  await adapter.getSubtitleCues({ key: "ted:example:zh-cn" });
  assert.match(css, /video\[data-bilayer-ted-hidden\] ~ #subtitles-container \{visibility:hidden!important\}/);
  choose("en", "Settings");
  choose("unknown");
  assert.equal(attrs.size, 1);
  choose("en");
  choose("en");
  assert.deepEqual(changes, ["ted:example:en"]);
  assert.equal(attrs.size, 0, "keep the host visible until replacement cues are available");
  await adapter.getSubtitleCues({ key: "ted:example:en" });
  assert.equal(attrs.size, 1);
  choose(null);
  choose(null);
  assert.equal(visible, false);
  choose("en");
  assert.equal(visible, true);
  binding.update({ active: false, visible });
  choose(null);
  assert.equal(toggles, 2);
  adapter.setNativeSubtitlesHidden(false);
  assert.equal(attrs.size, 0);
  adapter.dispose();
  assert.equal(events.has("click"), false);
});
