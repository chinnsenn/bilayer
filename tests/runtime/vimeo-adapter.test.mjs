// [INPUT]: Vimeo 适配器与合成字幕元素。
// [OUTPUT]: 验证轨道身份、离屏解析、原生交接与播放受阻恢复。
// [POS]: runtime/ 的 Vimeo 播放器回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test } from "vitest";
import assert from "node:assert/strict";
import * as registry from "../../extension/src/siteRegistry.ts";
import { createVimeoAdapter } from "../../extension/src/content/vimeoAdapter.ts";
import { readVimeoTracks } from "../../extension/src/content/vimeoSubtitles.ts";

const row = (id, lang, mode = "disabled") => ({
  id: "telecine-track-" + id, kind: "subtitles", srclang: lang, label: lang,
  src: "https://captions.vimeo.com/captions/" + id + ".vtt?sig=private", track: { mode },
});

function fixture() {
  const rows = [row(11, "de"), row(22, "en"), row(33, "fr", "hidden")];
  const attrs = new Set();
  const video = {
    querySelectorAll: () => rows,
    setAttribute: key => attrs.add(key), removeAttribute: key => attrs.delete(key),
  };
  const button = { parentElement: {} };
  const bar = { querySelector: () => button };
  const root = {
    blocked: false,
    querySelector(selector) {
      if (selector === '[role="alert"][data-overlay="true"]') return this.blocked ? {} : null;
      return selector.includes("video") ? video : bar;
    },
  };
  const pageWindow = { location: { href: "https://player.vimeo.com/video/123?token=private" } };
  const copies = [];
  const pageDocument = {
    documentElement: { lang: "de" }, head: { append() {} },
    querySelector: () => root,
    createElement(name) {
      if (name === "video") return { append(track) { copies.push(track); } };
      return { track: {}, remove() { this.removed = true; }, removeAttribute(key) { delete this[key]; } };
    },
  };
  const adapter = createVimeoAdapter({ registry, pageWindow, pageDocument });
  const reports = [];
  adapter.observePageData(report => reports.push(report));
  adapter.requestTracks();
  return { adapter, pageWindow, root, rows, attrs, copies, reports, button, tracks: reports[0].tracks };
}

test("Vimeo accepts only matching IDs and HTTPS caption resources", () => {
  const valid = row(1, "en");
  for (const override of [
    { kind: "metadata" }, { id: "telecine-track-2" }, { srclang: "" },
    ...["http://captions.vimeo.com", "https://captions.vimeo.com.evil.example",
      "https://user@captions.vimeo.com", "https://captions.vimeo.com:123"].map(origin => ({
      src: origin + "/captions/1.vtt",
    })),
    { src: "https://captions.vimeo.com/captions/1.vtt/other" },
  ]) assert.equal(readVimeoTracks({ querySelectorAll: () => [{ ...valid, ...override }] }, "vimeo:123").size, 0);
});

test("Vimeo prefers active tracks, deduplicates, redacts URLs and keeps selection local", async () => {
  const { adapter, reports, rows, tracks, pageWindow } = fixture();
  assert.equal((await adapter.nativeSelection.read()).trackKey, "vimeo:123:33");
  assert.equal(JSON.stringify(reports).includes("private"), false);
  const options = { signal: new AbortController().signal };
  assert.deepEqual(await adapter.nativeSelection.select(tracks[0].key, options), { ok: true });
  rows.push(rows[0]);
  adapter.requestTracks({ force: true });
  assert.equal(reports.at(-1).tracks.length, 3);
  assert.equal((await adapter.nativeSelection.read()).trackKey, tracks[0].key);
  assert.equal(rows[0].track.mode, "disabled");
  pageWindow.location.href = "https://player.vimeo.com/video/124";
  assert.equal((await adapter.nativeSelection.select(tracks[1].key, options)).reason, "context_changed");
  assert.equal(adapter.controls.getMount(), null);
  adapter.dispose();
});

test("Vimeo hands over CC only with known tracks and hides native text after cues are ready", async () => {
  const { adapter, attrs, copies, tracks, button, rows } = fixture();
  assert.equal(adapter.controls.getMount().before, button);
  adapter.setNativeSubtitlesHidden(true);
  const reading = adapter.getSubtitleCues(tracks[2]);
  assert.equal(attrs.size, 0);
  const copy = copies[0];
  assert.equal(copy.track.mode, "hidden");
  copy.track.cues = [
    { startTime: -2, endTime: -1 },
    { startTime: 1.234, endTime: 2, getCueAsHTML: () => ({ textContent: " Hello " }) },
  ];
  copy.onload();
  assert.deepEqual(await reading, [{ startMs: 1234, endMs: 2000, text: "Hello" }]);
  assert.equal(copy.removed, true);
  assert.equal(copy.src, undefined);
  assert.equal(attrs.size, 1);
  const second = adapter.getSubtitleCues(tracks[1]);
  copies[1].onerror();
  await assert.rejects(second, /unavailable/);
  assert.equal(attrs.size, 1);
  assert.equal(rows[2].track.mode, "hidden");
  adapter.dispose();
  adapter.dispose();
  assert.equal(attrs.size, 0);
});

test("Vimeo returns the native button on empty primary cues, recovers and drops missing tracks", async () => {
  const { adapter, copies, tracks, rows } = fixture();
  const first = adapter.getSubtitleCues(tracks[2]);
  copies[0].onload();
  await assert.rejects(first, /unavailable/);
  assert.equal(adapter.controls.getMount(), null);
  rows.pop();
  adapter.requestTracks();
  assert.equal((await adapter.nativeSelection.read()).trackKey, tracks[1].key);
  assert.ok(adapter.controls.getMount());
  rows.length = 0;
  adapter.requestTracks();
  assert.equal(adapter.controls.getMount(), null);
  adapter.dispose();
});

test("Vimeo yields to playback errors and recovers with a fresh timeline", async () => {
  const { adapter, root, copies, tracks, attrs, reports } = fixture();
  const cue = { startTime: 1, endTime: 2, getCueAsHTML: () => ({ textContent: "Hello" }) };
  adapter.setNativeSubtitlesHidden(true);
  const first = adapter.getSubtitleCues(tracks[2]);
  copies[0].track.cues = [cue];
  copies[0].onload();
  await first;
  assert.equal(attrs.size, 1);
  const pending = adapter.getSubtitleCues(tracks[1]);
  root.blocked = true;
  assert.equal(adapter.findVideo(), null);
  assert.equal(adapter.controls.getMount(), null);
  assert.equal(adapter.requestTracks(), false);
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(attrs.size, 0);
  assert.equal(reports.at(-1).contextChanged, true);
  assert.deepEqual(reports.at(-1).tracks, []);
  root.blocked = false;
  assert.ok(adapter.requestTracks());
  assert.ok(adapter.controls.getMount());
  assert.equal(attrs.size, 0);
  const retry = adapter.getSubtitleCues(tracks[2]);
  copies[2].track.cues = [cue];
  copies[2].onload();
  await retry;
  assert.equal(attrs.size, 1);
  adapter.dispose();
});

for (const action of ["abort", "clearPlayerContext", "dispose"]) {
  test("Vimeo releases an in-flight track on " + action, async () => {
    const { adapter, copies, tracks } = fixture();
    const controller = new AbortController();
    const reading = adapter.getSubtitleCues(tracks[1], { signal: controller.signal });
    if (action === "abort") controller.abort();
    else adapter[action]();
    await assert.rejects(reading, { name: "AbortError" });
    assert.equal(copies[0].removed, true);
    assert.equal(copies[0].onload, null);
    adapter.dispose();
  });
}

test("Vimeo adapter attaches to vimeo.com watch page player container and hides captions via .player selector", async () => {
  const rows = [row(325571670, "en-x-autogen")];
  const attrs = new Set();
  const styles = [];
  const video = {
    querySelectorAll: () => rows,
    setAttribute: key => attrs.add(key), removeAttribute: key => attrs.delete(key),
  };
  const button = { parentElement: {} };
  const bar = { querySelector: () => button };
  const root = {
    querySelector(selector) {
      if (selector === '[role="alert"][data-overlay="true"]') return null;
      return selector.includes("video") ? video : bar;
    },
  };
  const pageWindow = { location: { href: "https://vimeo.com/146022717" } };
  const copies = [];
  const pageDocument = {
    documentElement: { lang: "en" },
    head: { append(node) { styles.push(node.textContent); } },
    querySelector(selector) {
      if (selector === "#player.player") return null;
      if (selector === '[data-testid="vh-player-container"] .player') return root;
      return null;
    },
    createElement(name) {
      if (name === "video") return { append(track) { copies.push(track); } };
      return { track: {}, textContent: "", remove() { this.removed = true; }, removeAttribute(key) { delete this[key]; } };
    },
  };
  const adapter = createVimeoAdapter({ registry, pageWindow, pageDocument });
  const reports = [];
  adapter.observePageData(report => reports.push(report));
  assert.equal(adapter.requestTracks(), true);
  assert.equal(reports[0].mediaId, "vimeo:146022717");
  assert.equal(reports[0].tracks[0].key, "vimeo:146022717:325571670");
  adapter.setNativeSubtitlesHidden(true);
  const reading = adapter.getSubtitleCues(reports[0].tracks[0]);
  copies[0].track.cues = [{ startTime: 1, endTime: 2, getCueAsHTML: () => ({ textContent: "Hi" }) }];
  copies[0].onload();
  await reading;
  assert.equal(attrs.size, 1);
  assert.match(styles.at(-1), /\.player:has\(video\[data-bilayer-vimeo-hidden\]\) \.vp-captions/);
  adapter.dispose();
});
