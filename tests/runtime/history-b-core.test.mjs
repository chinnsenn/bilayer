import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, vi } from "vitest";
import { parsePlaybackUrl } from "../../extension/src/background/bilibili_context";
import { installBilibiliPageBridge } from "../../extension/src/page/bilibili-page-bridge";
import { normalizeYouTubeCueResponse } from "../../extension/src/content/youtubeTracks";
import { createDom } from "./helpers/domFixture.mjs";
import { createSenderContext } from "../../extension/src/background/sender_context";
import { normalizeAsrCues, parseSubtitle, stripSrtMetadata } from "../../extension/src/content/subtitleParser";
import { applyCenterPositions } from "../../extension/src/content/overlayLayout";
import { createFirstCueWait } from "../../extension/src/content/first_cue_wait";
import { layoutSubtitleBoxes, playerAppearance } from "../../extension/src/subtitleGeometry";
import { translationCacheSourceId, translationSourceVersion } from "../../extension/src/translationCacheKey";
import { createDefaultSettings } from "../../extension/src/settingsDefaults";
import { siteForUrl } from "../../extension/src/siteRegistry";
import { layoutStage } from "../../ui/src/settings/appearance/stageLayout";
import { buildPopupModel } from "../../ui/src/popup/model";
import { availableHeights, bottomLineOf, pickDensity, placePanel } from "../../ui/src/player-menu/fit";
import { completeWelcome } from "../../ui/src/onboarding/completion";

const bilibili = "https://www.bilibili.com";
const ids = ["BV1TEST00001", "BV1234567890", "av1", "av9999999999999999"];

test("D038 cca362b9 locale prefixes preserve canonical playback identity at both route boundaries", () => {
  for (const id of ids) for (const query of ["", "&p=1", "&p=2", "&p=999999"]) {
    const page = Number(query.split("=")[1] ?? 1);
    const contextKey = `bilibili:${id}:p:${page}`;
    for (const prefix of ["", "en/", "jpn/", "zh-Hans/", "pt-BR/"]) {
      for (const tail of ["", "/", "/index_7.html"]) {
        const url = `${bilibili}/${prefix}video/${id}${tail}?ref=hist${query}#ignored`;
        const route = parsePlaybackUrl(url);
        assert.equal(route?.contextKey, contextKey, url);
        assert.equal(route?.page, page, url);
        assert.equal(siteForUrl(url)?.contextKey, contextKey, url);
      }
    }
  }
  for (const path of ["en/ja/video/av1", "en/browse/video/av1", "en-Latn-US/video/av1", "video/av01", "video/av0",
    "video/av99999999999999999", "video/BV1TEST00001x", "video/av1.extra", "video/av1%2Fextra", "video/av1?p=1&p=2", "video/av1?p=1000000"]) {
    const url = `${bilibili}/${path}`;
    assert.equal(parsePlaybackUrl(url), null, path);
    assert.equal(siteForUrl(url)?.isPlaybackPage, false, path);
  }
});

test("D038 cca362b9 passive page bridge agrees on route identity before any player data", () => {
  vi.useFakeTimers();
  try {
    for (const [path, expectedKey] of [
      ["video/BV1TEST00001?p=7", "bilibili:BV1TEST00001:p:7"],
      ["ja/video/BV1TEST00001?p=7", "bilibili:BV1TEST00001:p:7"],
      ["zh-Hans/video/av42/index_7.html?p=7", "bilibili:av42:p:7"],
      ["zh-Hans/ja/video/av42?p=7", ""],
      ["zh-Hans/extra/video/av42?p=7", ""],
      ["zh-Hans/video/av42%2Fextra?p=7", ""],
      ["zh-Hans/video/av42junk?p=7", ""],
    ]) {
      const { window } = createDom({ href: `${bilibili}/${path}` });
      window.top = window;
      const replies = [];
      window.postMessage = (reply) => { if (reply.type === "bilibili-player-v2-result") replies.push(reply); };
      vi.stubGlobal("window", window);
      installBilibiliPageBridge();
      const requestId = "history-route";
      for (const handler of window.listeners.get("message")) handler({ source: window, origin: window.location.origin, data: {
        source: "bilayer-bridge", type: "read-bilibili-player-v2", requestId,
        contextKey: expectedKey || "bilibili:av42:p:7", cid: 42,
      } });
      assert.equal(replies.length, expectedKey ? 0 : 1, path);
      vi.advanceTimersByTime(7500);
      assert.deepEqual(replies.map(({ requestId, contextKey, ok, reason }) => ({ requestId, contextKey, ok, reason })), [
        { requestId, contextKey: expectedKey, ok: false, reason: expectedKey ? "native_unobserved" : "page_changed" },
      ], path);
    }
  } finally { vi.unstubAllGlobals(); vi.useRealTimers(); }
});

test("D041 3b16f10c in-flight playback fence follows video and part through tracking rewrites", async () => {
  const worlds = [
    { initial: "https://www.youtube.com/watch?v=abcdefghijk", key: "youtube:abcdefghijk", rewrites: ["&t=10", "&si=history#x"], changed: "https://www.youtube.com/watch?v=bcdefghijkl" },
    { initial: `${bilibili}/video/BV1TEST00001?p=2`, key: "bilibili:BV1TEST00001:p:2", rewrites: ["&spm_id_from=1", "&share_source=copy#x"], changed: `${bilibili}/video/BV1TEST00001?p=3` },
  ];
  for (const { initial, key, rewrites, changed } of worlds) {
    for (const [url, expected] of [...rewrites.map((suffix) => [initial + suffix, true]), [changed, false]]) {
      const runtime = { runtime: { id: "hist" }, tabs: { async get() { return { url }; } } };
      const context = createSenderContext({ runtime, bilibiliService: {} });
      const sender = { id: "hist", url: initial, frameId: 0, tab: { id: 7, url: initial } };
      assert.equal(await context.stillOnPlaybackContext(sender, key, key), expected, url);
    }
  }
});

test("D043 0fb34afc fe05adf7 adade451 2b503933 07f56752 59d5bd05 d344bedd 296f11b0 bdb10f6c measures only the prefix through the first fitting panel density", async () => {
  const heights = { std: 170, compact: 105, min: 72, bar: 24 };
  for (const playerHeight of [0, 59, 60, 359, 360, 720]) for (const clear of [0, 23, 24, 71, 72, 105, 170]) {
    const bounds = { left: 30, right: 670, top: 40, bottom: 40 + playerHeight };
    const anchor = { left: 500, right: 540, top: 64 + clear, bottom: 92 + clear };
    const usable = Math.min(clear, playerHeight - 32);
    const candidates = ["std", "compact", "min", "bar"].filter((density, index) => playerHeight >= 60 && (index >= 2 || playerHeight >= 360));
    const firstFit = candidates.findIndex((density) => heights[density] <= usable);
    const expected = candidates[firstFit] ?? "tiny";
    const measured = [];
    const limits = { ...availableHeights(bounds, bottomLineOf(anchor)), playerHeight };
    const actual = await pickDensity(async (density) => { measured.push(density); return heights[density]; }, limits);
    assert.equal(actual, expected, `${playerHeight} × ${clear}`);
    assert.deepEqual(measured, firstFit < 0 ? candidates : candidates.slice(0, firstFit + 1));
    if (actual !== "tiny") {
      const position = placePanel(anchor, bounds, { width: 218, height: heights[actual] });
      assert.equal(position.top + heights[actual], anchor.top - 8);
      assert.ok(position.top >= bounds.top + 16);
    }
  }
});

test("D045 2799e122 sentence boundaries clip ASR alone, preserving text and real gaps", () => {
  for (const offset of [0, 17, 3600000]) for (const distance of [1, 34, 400]) for (const tail of [-1, 0, 1, 400]) {
    const first = { startMs: offset, endMs: offset + distance + tail, text: "First sentence." };
    if (first.endMs <= first.startMs) continue;
    const next = { startMs: offset + distance, endMs: offset + distance + 500, text: "次の文。" };
    const cues = [first, next];
    const original = structuredClone(cues);
    const actual = normalizeAsrCues(cues);
    assert.deepEqual(actual, [{ ...first, endMs: Math.min(first.endMs, next.startMs) }, next]);
    assert.deepEqual(cues, original);
    assert.deepEqual(parseSubtitle(JSON.stringify(cues), "application/json"), original);
  }
  for (const starts of [[9, 9, 9], [10, 9, 8], [10, 12, 8]]) {
    const cues = starts.map((startMs, index) => ({ startMs, endMs: 80 + index, text: `Sentence ${index}.` }));
    assert.deepEqual(normalizeAsrCues(cues), cues.slice(-1));
  }
});

test("D046 7a6e0580 7b5fd43d e63d220c 6e2f549d 7b0ebb1d measured boxes fit and temporary displacement clears on hide and resize", () => {
  for (const areaHeight of [40, 120, 360]) for (const reversed of [false, true]) for (const tallest of [12, 51, 420]) for (const gap of [0, 1.25, 4, 9.5]) {
    const centers = reversed ? { primary: 55, secondary: 48 } : { primary: 48, secondary: 55 };
    const original = { ...centers };
    const css = new Map();
    const host = { clientHeight: areaHeight, style: { setProperty: (key, value) => css.set(key, value), getPropertyValue: (key) => css.get(key) } };
    const roles = { primary: { offsetHeight: tallest }, secondary: { offsetHeight: 27 } };
    const naturalTop = (role) => Math.max(0, Math.min(areaHeight - roles[role].offsetHeight, areaHeight * centers[role] / 100 - roles[role].offsetHeight / 2));
    const naturalUpper = naturalTop("primary") <= naturalTop("secondary") ? "primary" : "secondary";
    const naturalLower = naturalUpper === "primary" ? "secondary" : "primary";
    const overlaps = naturalTop(naturalUpper) + roles[naturalUpper].offsetHeight > naturalTop(naturalLower);
    const heights = (role) => parseFloat(css.get(`--${role}-subtitle-max-height`)) || roles[role].offsetHeight;
    const top = (role) => parseFloat(css.get(`--${role}-subtitle-top`));
    applyCenterPositions(host, centers, roles, gap);
    const ordered = Object.keys(roles).sort((a, b) => top(a) - top(b));
    const [upper, lower] = ordered;
    for (const role of ordered) {
      assert.ok(top(role) >= 0);
      assert.ok(top(role) + heights(role) <= areaHeight + 0.01);
    }
    const separation = top(lower) - top(upper) - heights(upper);
    assert.ok(separation + 0.01 >= (overlaps ? gap : 0), JSON.stringify({ areaHeight, reversed, tallest, gap, separation }));
    if (overlaps) {
      assert.ok(Math.abs(separation - gap) <= 0.01);
      const total = tallest + roles.secondary.offsetHeight;
      assert.ok(Math.abs(heights(upper) + heights(lower) - Math.min(total, areaHeight - gap)) <= 0.01);
    }
    roles.secondary.hidden = true;
    host.clientHeight = 800;
    applyCenterPositions(host, centers, roles, gap);
    assert.equal(css.get("--secondary-subtitle-top"), "");
    assert.equal(css.get("--primary-subtitle-max-height"), "");
    assert.equal(top("primary"), centers.primary * 8 - tallest / 2);
    assert.deepEqual(centers, original);
  }
  for (const [primary, secondary] of [[40, 61], [61, 40]]) {
    const centers = { primary, secondary };
    const boxes = layoutSubtitleBoxes(centers, { primary: 20, secondary: 20 }, 100, 4);
    assert.deepEqual(Object.fromEntries(boxes.map(({ role, top }) => [role, top])), {
      primary: primary - 10, secondary: secondary - 10,
    }, "a one-pixel gap without overlap keeps both stored centers");
  }
});

test("D058 febb489d bounded source ID is canonical across Unicode, identity axes and timeline changes", async () => {
  const hash = (input) => createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const base = { mediaId: "netflix:1", sourceTrackKey: "ja:1", sourceLanguage: "ja", trackKind: "human" };
  for (const texts of [[], [""], ["漢字🎬", "line\r\n2"], ["x".repeat(4096)]]) {
    const source = { ...base, texts };
    const id = await translationCacheSourceId(source);
    assert.equal(id, hash(["netflix:1", "ja:1", "ja", "human", texts]));
    for (const [field, value] of Object.entries({ mediaId: "netflix:2", sourceTrackKey: "ja:2", sourceLanguage: "en", trackKind: "asr" })) {
      assert.notEqual(await translationCacheSourceId({ ...source, [field]: value }), id, field);
    }
    const timeline = texts.map((text, index) => ({ startMs: index * 1000, endMs: index * 1000 + 500, text }));
    assert.equal(await translationSourceVersion(timeline), hash(timeline.map(({ startMs, endMs, text }) => [startMs, endMs, text])));
  }
});

test("D060 22325877 23b8a7db 61c7a987 48db22e6 82246e22 reference frame scales and position swaps retain role-specific box sizes", () => {
  for (const scale of [0.25, 0.5, 1, 2]) for (const flipped of [false, true]) {
    const frame = { width: 1280 * scale, height: 720 * scale };
    const settings = { ...createDefaultSettings("en"), primaryCenterY: flipped ? 67 : 25, secondaryCenterY: flipped ? 25 : 67, firstSubtitleOnTop: !flipped };
    const heights = { primary: 27 * scale, secondary: 49 * scale };
    const layout = layoutStage({ settings, heights, frame });
    assert.equal(layout.width * 9, layout.height * 16);
    assert.equal(layout.aspectRatio, "16 / 9");
    for (const role of ["primary", "secondary"]) {
      assert.equal(layout.rects[role].height, heights[role]);
      assert.ok(Math.abs((layout.rects[role].top + heights[role] / 2) / frame.height * 100 - settings[`${role}CenterY`]) < 0.01);
    }
    const live = layoutSubtitleBoxes({ primary: settings.primaryCenterY, secondary: settings.secondaryCenterY }, heights, frame.height, playerAppearance(frame, settings).lineGap);
    for (const box of live) assert.deepEqual(layout.rects[box.role], box);
  }
});

test("D061 88dd5b0d 1f298f04 0a95d6fd 165e5841 popup only marks current-media AI waiting as pending-ready", () => {
  const tabUrl = "https://www.netflix.com/watch/91";
  const current = { url: `${tabUrl}?trackId=42`, siteId: "netflix", mediaId: "netflix:91", contextKey: "netflix:91" };
  const identities = [
    [current, true],
    [{ ...current, url: "https://www.netflix.com/watch/92", mediaId: "netflix:92", contextKey: "netflix:92" }, false],
    [{ ...current, mediaId: "netflix:92" }, false],
    [{ ...current, contextKey: "netflix:92" }, false],
    [{ ...current, mediaId: "" }, false],
    [{ ...current, siteId: "youtube" }, false],
    [{ ...current, url: undefined }, false],
  ];
  const secondStatuses = { waiting: "ready", ready: "ready", off: "firstOnly", error: "secondUnavailable", "unknown-state": "secondUnavailable" };
  for (const enabled of [false, true]) for (const site of [false, true]) for (const authorized of [false, true]) {
    for (const [identity, matches] of identities) for (const availability of ["unknown", "unread", "none", "available"]) {
      for (const [second, healthyStatus] of Object.entries(secondStatuses)) {
        const payload = { ...identity, subtitleAvailability: availability, resolved: { first: { status: "ready" }, second: { status: second } } };
        const model = buildPopupModel(tabUrl, { enabled, sites: { netflix: site } }, authorized, payload);
        const expected = !enabled || (authorized && !site) ? "disabled" : !authorized ? "unauthorized"
          : !matches ? "disconnected" : availability === "unknown" ? "reading" : availability !== "available" ? "unavailable" : healthyStatus;
        assert.equal(model.status, expected, JSON.stringify([enabled, site, authorized, payload]));
        assert.equal(model.siteOff, enabled && authorized && !site);
        assert.equal(model.waitingForAi, expected === "ready" && second === "waiting");
      }
    }
  }
  for (const [siteId, url, mediaId, contextKey] of [
    ["youtube", "https://www.youtube.com/watch?v=abcdefghijk", "youtube:abcdefghijk", "youtube:abcdefghijk"],
    ["bilibili", "https://www.bilibili.com/video/BV1TEST00001?p=2", "bilibili:BV1TEST00001:99887767", "bilibili:BV1TEST00001:p:2"],
    ["bilibili", "https://www.bilibili.com/video/av987654321?p=2", "bilibili:BV1TEST00001:99887767", "bilibili:av987654321:p:2"],
  ]) {
    const settings = { enabled: true, sites: { [siteId]: true } };
    const resolved = { first: { status: "ready" }, second: { status: "waiting" } };
    const payload = { url: `${url}&from=history`, siteId, mediaId, contextKey, subtitleAvailability: "available", resolved };
    const model = buildPopupModel(url, settings, true, payload);
    assert.equal(model.status, "ready", url);
    assert.equal(model.waitingForAi, true, url);
    assert.deepEqual(model.style, { tone: "pending", symbol: "…" }, url);
    const noPrimary = buildPopupModel(url, settings, true, { ...payload, resolved: { ...resolved, first: { status: "error" } } });
    assert.equal(noPrimary.status, "unavailable", url);
    assert.equal(noPrimary.waitingForAi, false, url);
  }
});

test("D069 1bd07648 3c3d1e3b first cue pause ownership under ordered host events and stale deadlines", () => {
  for (const before of ["own-pause", "user-pause", "seek", "switch", "replace-video", "dispose", "unrelated"]) {
    for (const finish of ["accept", "deadline"]) for (const point of [20, 21.999, 22]) {
      const scheduled = new Map();
      const w = createFirstCueWait({ clock: { setTimeout(fn, delay) { scheduled.set(delay, fn); return delay; }, clearTimeout(id) { scheduled.delete(id); } } });
      const video = { paused: false, pause() { this.paused = true; }, play() { this.paused = false; plays++; return Promise.resolve(); } };
      let plays = 0;
      w.setContext("original", 1, true);
      const step = { video, playheadSeconds: point, firstCue: { id: "first", start: 20, end: 22 }, accepted: false };
      w.observe(step);
      const timer = scheduled.get(3000);
      assert.equal(typeof timer === "function", point < 22);
      if (before === "own-pause" || before === "user-pause") w.onVideoPause(video);
      if (before === "user-pause") w.onVideoPause(video);
      if (before === "seek") w.onSeek();
      if (before === "switch") w.setContext("replacement", 1, true);
      if (before === "replace-video") w.observe({ ...step, video: { paused: true } });
      if (before === "dispose") w.dispose();
      if (before === "unrelated") w.onAccepted("other");
      if (finish === "accept") w.onAccepted("first");
      else timer?.();
      timer?.();
      w.onAccepted("first");
      assert.equal(plays, point < 22 && ["own-pause", "unrelated"].includes(before) ? 1 : 0, `${before}/${finish}/${point}`);
      assert.equal(scheduled.size, 0);
    }
  }
});

test("D070 480f3d18 skipped service commits selected language atomically and remains retryable on write failure", async () => {
  for (const language of ["ja", "zh-Hant", "en", "pt-BR"]) for (const fail of [false, true]) {
    const original = { myLanguage: "es", onboardingCompleted: false, providers: [{ id: "keep-me" }] };
    const stored = structuredClone(original);
    const writes = [];
    const storage = { async write(update) { writes.push(update); if (fail && writes.length === 1) throw Error("storage unavailable"); Object.assign(stored, update); } };
    const expected = { myLanguage: language, onboardingCompleted: true };
    assert.equal(await completeWelcome(storage, { skipped: true, language }), !fail);
    assert.deepEqual(stored, fail ? original : { ...original, ...expected });
    if (fail) assert.equal(await completeWelcome(storage, { skipped: true, language }), true);
    assert.deepEqual(stored, { ...original, ...expected });
    assert.deepEqual(writes, fail ? [expected, expected] : [expected]);
  }
});

test("D072 ef1ddafc preserves numeric dialogue and removes recognizable SRT metadata without changing cue times", () => {
  const stamp = "00:00:01,002 --> 00:00:02,010";
  for (const newline of ["\n", "\r\n"]) {
    const numeric = ["0", "0007", "1984", "99999999999999999999", "１２３"];
    const invalidStamp = "12:60:00,000 --> 12:61:00,000";
    const rows = [...numeric.flatMap((word) => [
      [word, word],
      [`${word}${newline}${invalidStamp}`, `${word}${newline}${invalidStamp}`],
      [`${word}${newline}87${newline}${stamp}${newline}subtitle`, `${word}${newline}subtitle`],
      [`${word}${newline}${newline}${stamp}${newline}subtitle`, `${word}${newline}${newline}subtitle`],
      [`0 ${stamp}${newline}${word}`, word],
      [`87${newline}${stamp}${newline}${word}${newline}dialogue`, `${word}${newline}dialogue`],
    ]),
      [`今日は🎬${newline}${stamp}${newline}subtitle`, `今日は🎬${newline}subtitle`],
      [`正文内写着 ${stamp}`, `正文内写着 ${stamp}`],
      [`9${newline}00:00:01.002 --> 00:00:02.010${newline}dialogue`, `9${newline}00:00:01.002 --> 00:00:02.010${newline}dialogue`],
    ];
    for (const [body, clean] of rows) {
      const actual = stripSrtMetadata(body);
      assert.equal(actual, clean, JSON.stringify(body));
      assert.equal(stripSrtMetadata(actual), clean);
      const cue = { startMs: 5000, endMs: 9000, text: body };
      const text = clean.split(/\r?\n/).filter(Boolean).join(" ");
      assert.deepEqual(parseSubtitle(JSON.stringify([cue])), [{ ...cue, text }]);
      const track = { key: "manual", origin: "human", format: "text" };
      const json3 = { events: [{ tStartMs: cue.startMs, dDurationMs: cue.endMs - cue.startMs, segs: [{ utf8: body }] }] };
      assert.deepEqual(normalizeYouTubeCueResponse({ text: JSON.stringify(json3), contentType: "application/json" }, track, new Set()), [
        { ...cue, text: clean },
      ], JSON.stringify(body));
    }
  }
});
