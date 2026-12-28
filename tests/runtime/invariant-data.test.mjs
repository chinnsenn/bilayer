// [INPUT]: 依赖语言校验、Safari 注册与预览检查脚本。
// [OUTPUT]: 验证数据不变量与跨模块边界。
// [POS]: 运行时回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test, vi } from "vitest";
import { checkLocales, readLocales } from "../../scripts/check-locales.mjs";
import { assertInstalledPluginPaths, parsePluginPaths } from "../../scripts/safari-registration.mjs";
import { previewSourceGuard } from "../../scripts/check-preview.mjs";
import { activeMatchPatterns } from "../../extension/src/siteRegistry";
import { DiagnosticIndex } from "../../extension/src/background/diagnostics_query";
import { boundBlockRecord, MAX_BLOCK_RECORD_BYTES } from "../../extension/src/background/translation_block_record";
import { applyQueryOutcome, applySummaryOutcome, initialListState } from "../../ui/src/settings/usage/paging";
import { normalizeYouTubeCueResponse, normalizeYouTubeTrackList } from "../../extension/src/content/youtubeTracks";
import { parseBilibiliCues } from "../../extension/src/content/bilibiliTracks";
import { LineAccumulator } from "../../extension/src/background/translation_line_contract";
import { normalizeResponseText } from "../../extension/src/background/translation_response_normalizer";
import { extractCompletionText } from "../../extension/src/background/provider_protocol_adapter";
import { cachedTimelineBounds, firstCueAt, CueEndIndex, snapshotTimeline, startBound } from "../../extension/src/content/subtitleTimelineIndex";
import { translationSourceTimelineKey } from "../../extension/src/translationCacheKey";

const json = (url) => JSON.parse(readFileSync(url, "utf8"));
const fixture = (path) => json(new URL(`../../cases/${path}`, import.meta.url));
const record = (id, count, extra = {}) => console.log(JSON.stringify({ id, count, ...extra }));

test("E22 diagnostic indexed search, sorting and paging agree with a linear oracle", () => {
  const states = ["normal", "pending", "abnormal"];
  const seeds = [
    { id: 1, at: 5, providerName: "Alpha 甲乙", state: "normal" },
    { id: 2, at: 5, providerName: "Beta 甲", state: "pending" },
    { id: 3, at: 6, providerName: "Alpha ABC", state: "abnormal" },
    { id: 4, at: 4, providerName: "Delta", state: "normal" },
  ];
  let count = 0;
  for (let mask = 0; mask < 16; mask++) for (const filter of ["all", ...states]) for (const term of ["", " ALPHA ", "甲乙", "abc", "nothing"]) {
    const rows = seeds.filter((_, index) => mask & (1 << index));
    const expected = rows.filter(({ providerName }) => providerName.toLowerCase().includes(term.trim().toLowerCase()));
    const expectedIds = expected.filter(({ state }) => filter === "all" || state === filter).sort((a, b) => b.at - a.at || b.id - a.id).map(({ id }) => id);
    const index = new DiagnosticIndex(3, 4, rows);
    assert.equal(index.apply({ generation: 3, version: 6, clear: false, upserts: [seeds[0]], removed: [] }), false);
    const pages = [];
    let cursor = null;
    do {
      const result = index.query(filter, term, 1, cursor, 10);
      assert.equal(result.total, expectedIds.length);
      assert.equal(result.matchingCounts.all, expected.length);
      assert.ok(result.ids.length <= 1);
      for (const state of states) assert.equal(result.matchingCounts[state], expected.filter((row) => row.state === state).length);
      pages.push(...result.ids);
      assert.ok(pages.length <= rows.length);
      cursor = result.nextCursor;
    } while (cursor);
    assert.deepEqual(pages, expectedIds);
    count++;
  }
  record("E22", count);
});

test("E23 diagnostic UI does not append pages across generations or revisions", () => {
  let count = 0;
  const existing = { ...initialListState(), generation: 2, version: 4, summaries: [{ id: 1, text: "first" }] };
  for (const generation of [1, 2, 3]) for (const version of [3, 4, 5]) for (const ok of [false, true]) for (const staleCode of [false, true]) {
    const result = { ok, generation, version, ...(staleCode ? { errorCode: "stale_cursor" } : {}),
      records: [{ id: "1", text: "updated" }, { id: 2 }], matched: [{ id: 1, text: "updated" }] };
    const page = applyQueryOutcome(existing, result, true);
    if (staleCode || ok && (generation !== 2 || version !== 4)) {
      assert.equal(page.kind, "stale");
      assert.deepEqual(page.state.summaries, []);
    } else if (!ok) {
      assert.equal(page.kind, "error");
      assert.equal(page.state, existing);
    } else {
      assert.equal(page.kind, "ok");
      assert.deepEqual(page.state.summaries.map(({ id }) => String(id)), ["1", "2"]);
      assert.equal(page.state.summaries[0].text, "updated");
    }
    const summary = applySummaryOutcome(existing, result);
    if (!ok || generation < 2 || version < 4) assert.equal(summary, existing);
    else assert.deepEqual(summary.summaries, generation === 2 ? [{ id: 1, text: "updated" }] : []);
    count++;
  }
  record("E23", count);
});

test("E24 saved diagnostic provider text obeys the JSON byte budget", () => {
  const encoder = new TextEncoder();
  for (const glyph of ["界", "🧪", "\t", "a", "\ud800"]) {
    const itemBytes = encoder.encode(JSON.stringify(glyph)).length - 2;
    const text = glyph.repeat(Math.ceil(MAX_BLOCK_RECORD_BYTES / itemBytes) + 32);
    const bounded = boundBlockRecord({ at: 1, completedAt: 2, blockId: "block", outcome: "complete", accepted: [{ id: "0", text }] });
    assert.equal(bounded.truncated, true);
    assert.equal(bounded.accepted[0].id, "0");
    assert.ok(text.startsWith(bounded.accepted[0].text));
    assert.ok(encoder.encode(JSON.stringify(bounded)).length <= MAX_BLOCK_RECORD_BYTES);
  }
  record("E24", 5);
});

test("E25 published locale catalogs have the same keys and interpolation inputs", () => {
  const bundles = readLocales();
  // 非 strict 语言开发期间可以暂缺；完整性由 npm run check、打包脚本和发布流程严格拦截。
  const result = checkLocales(bundles, { allowNonStrictGaps: true });
  assert.ok(result.keys > 0 && result.parameterKeys > 0);
  // Replacing an interpolation slot with a syntactically valid but differently numbered one must also fail.
  const key = Object.keys(bundles.en).find((candidate) => /{{\s*p1\s*}}/.test(bundles.en[candidate]) && !/p3/.test(bundles.en[candidate]));
  assert.ok(key);
  assert.throws(() => checkLocales({ ...bundles, zh_CN: { ...bundles.zh_CN, [key]: bundles.zh_CN[key].replace(/{{\s*p1\s*}}/, "{{p3}}") } }));
  record("E25", result.keys * Object.keys(bundles).length, { languages: Object.keys(bundles).length, interpolationKeys: result.parameterKeys, negativeControls: 1 });
});

test("E26 registration accepts one distinct installed path for the exact Safari extension ID", () => {
  const id = "fixture.bilayer.extension";
  const expected = "/Applications/Bilayer Test.app/Contents/PlugIns/Bilayer.appex";
  const other = "/Applications/Other.app/Contents/PlugIns/Bilayer.appex";
  let count = 0;
  for (const style of ["inline", "indented"]) for (const rows of [[], [expected], [other], [expected, expected], [expected, other]]) {
    const encode = (pluginId, path) => `+ ${pluginId}(1.0)${style === "inline" ? " " : "\n    "}${path}`;
    const parsed = parsePluginPaths([encode(`${id}.other`, other), ...rows.map((path) => encode(id, path))].join("\n"), id);
    assert.deepEqual(parsed, [...new Set(rows)]);
    if (rows.length > 0 && rows.every((path) => path === expected)) assert.doesNotThrow(() => assertInstalledPluginPaths(parsed, expected));
    else assert.throws(() => assertInstalledPluginPaths(parsed, expected));
    count++;
  }
  record("E26", count);
});

test("E27 every distributed dictionary shard matches its manifest and row contract", () => {
  const directory = new URL("../../extension/src/background/japanese_lexicon/", import.meta.url);
  const manifest = json(new URL("index.json", directory));
  const pages = Object.entries(manifest.pages).sort(([a], [b]) => parseInt(a, 16) - parseInt(b, 16));
  const actualFiles = readdirSync(directory).filter((name) => name.endsWith(".json") && name !== "index.json").sort();
  assert.deepEqual(actualFiles, pages.map(([, page]) => page.file).sort());
  assert.ok(pages.length > 0);
  const dataset = createHash("sha256");
  let records = 0, rawBytes = 0;
  for (const [id, descriptor] of pages) {
    const bytes = readFileSync(new URL(descriptor.file, directory));
    const digest = createHash("sha256").update(bytes).digest();
    assert.equal(digest.toString("hex"), descriptor.sha256, id);
    assert.equal(bytes.length, descriptor.bytes, id);
    const page = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    assert.equal(page.id, id);
    assert.equal(page.schemaVersion, manifest.schemaVersion);
    let pageRecords = 0;
    for (const [initial, rows] of Object.entries(page.entries)) {
      const point = parseInt(initial, 16);
      assert.equal(point >> manifest.shardCodePointBits, parseInt(id, 16), initial);
      for (const [surface, reading, pos] of rows) {
        assert.ok(typeof surface === "string" && surface.codePointAt(0) === point && /\p{Script=Han}/u.test(surface), initial);
        assert.ok(typeof reading === "string" && reading.length > 0, initial);
        assert.ok(Number.isInteger(pos) && pos >= 0 && pos < manifest.posTable.length, initial);
      }
      pageRecords += rows.length;
    }
    assert.equal(pageRecords, descriptor.records, id);
    dataset.update(descriptor.file).update(Buffer.of(0)).update(digest);
    rawBytes += bytes.length;
    records += pageRecords;
  }
  assert.equal(dataset.digest("hex"), manifest.datasetSha256);
  assert.deepEqual([records, rawBytes], [manifest.records, manifest.rawBytes]);
  record("E27", pages.length, { records, rawBytes });
});

test("E28 tracked subtitle and invalid model fixtures exercise the production decoders", () => {
  const tube = fixture("youtube/captions.json");
  const tracks = normalizeYouTubeTrackList(tube, { videoId: tube.videoId, translationTarget: "en" });
  const manual = tracks.tracks.find(({ origin }) => origin === "human");
  assert.ok(manual);
  const bounds = [[1250, 3650], [2500, 4000], [1500, 2800]];
  let count = 0;
  for (const [format, text] of Object.entries(tube.subtitleBodies)) {
    const cues = normalizeYouTubeCueResponse({ text }, manual, tracks.asrKeys);
    assert.deepEqual(cues.map(({ startMs, endMs }) => [startMs, endMs]), [bounds[count]], format);
    count++;
  }
  for (const [file, expected] of [["subtitle-body.json", [[1250, 2500], [3000, 4125]]], ["subtitle-empty.json", []]]) {
    const cues = parseBilibiliCues(JSON.stringify(fixture(`bilibili/${file}`)));
    assert.deepEqual(cues.map(({ startMs, endMs }) => [startMs, endMs]), expected);
    count++;
  }
  for (const file of ["translation-corrupt-token.json", "translation-untranslated-japanese.json"]) {
    const sample = fixture(`invalid-output/${file}`);
    const expectedIds = sample.expectedIds ?? sample.items.map(({ id }) => id);
    const accumulator = new LineAccumulator({ ...sample, items: sample.items ?? [], expectedIds });
    const message = sample.response.choices[0].message;
    const original = extractCompletionText("chat_completions", JSON.stringify(sample.response));
    let wire = original;
    if (typeof message.content !== "string") {
      // The recorded object-valued envelope fails at the adapter. Re-encode just the inner body to exercise line classification separately.
      assert.deepEqual([original.ok, original.reason], [false, "missing_text"]);
      const envelope = { choices: [{ message: { content: JSON.stringify(message.content) } }] };
      wire = extractCompletionText("chat_completions", JSON.stringify(envelope));
      count++;
    }
    assert.equal(wire.ok, true);
    const normalized = normalizeResponseText(wire.text, new Set(expectedIds));
    const untranslated = [];
    for (const line of normalized.lines) {
      const result = accumulator.accept(line);
      if (result.kind === "untranslated") untranslated.push(result.id);
    }
    if (sample.expectedUntranslatedIds) {
      assert.deepEqual(untranslated, sample.expectedUntranslatedIds);
      assert.deepEqual(accumulator.getState().missingIds, sample.expectedUntranslatedIds);
    } else assert.deepEqual(accumulator.getState().missingIds, expectedIds);
    count++;
  }
  record("E28", count);
});

test("E29 final index implements lower bounds and first matches including unsorted and open endpoints", () => {
  let count = 0;
  for (const length of [0, 1, 31, 32, 33, 63, 64, 65]) for (const pattern of ["monotone", "overlap", "rotated"]) {
    const cues = Array.from({ length }, (_, index) => ({ startMs: index >> 1, endMs: (index >> 1) + (pattern === "monotone" || index % 5 ? 2 : 35), text: String(index) }));
    if (pattern === "rotated" && cues.length) cues.push(cues.shift());
    const stable = snapshotTimeline(cues);
    const ranges = [[0, length], [Math.min(2, length), length], [Math.min(31, length), Math.min(34, length)]];
    const index = new CueEndIndex(length, (position) => cues[position].endMs, (position) => cues[position].startMs);
    for (const at of [-Infinity, 0, 0.5, 2, 15, 16, 31, 34, Infinity, NaN]) for (const inclusive of [false, true]) {
      const matches = (cue) => cue.startMs <= at && (inclusive ? cue.endMs >= at : cue.endMs > at);
      const expected = cues.findIndex(matches);
      assert.equal(firstCueAt(cues, at, inclusive), expected);
      assert.equal(firstCueAt(stable, at, inclusive), expected);
      if (pattern !== "rotated" && !Number.isNaN(at)) {
        const lower = cues.findIndex((cue) => inclusive ? cue.startMs > at : cue.startMs >= at);
        assert.equal(startBound(cues, at, inclusive), lower < 0 ? length : lower);
      }
      for (const [from, to] of ranges) {
        const first = cues.findIndex((cue, position) => position >= from && position < to && matches(cue));
        assert.equal(index.first(from, to, at, inclusive), first);
      }
      count++;
    }
  }
  const overlapping = snapshotTimeline(Array.from({ length: 65 }, (_, i) => ({ startMs: i, endMs: i === 0 ? 64 : i + 1, text: String(i) })));
  for (let repeat = 0; repeat < 2; repeat++) assert.equal(firstCueAt(overlapping, 66, false), -1);
  assert.ok(cachedTimelineBounds(overlapping)?.ends, "a second long scan must use the lazy end tree");
  const rotated = snapshotTimeline([overlapping.at(-1), ...overlapping.slice(0, -1)]);
  assert.equal(firstCueAt(rotated, 0, true), 1);
  assert.ok(cachedTimelineBounds(rotated)?.intervals, "the stable unsorted timeline must use the interval tree");
  const ordered = snapshotTimeline(overlapping.map((cue) => ({ ...cue, endMs: cue.startMs + 3 })));
  assert.equal(firstCueAt(ordered, 10, false), 8);
  assert.equal(firstCueAt(ordered, 10.5, false), 8);
  assert.equal(cachedTimelineBounds(ordered)?.lastExclusive?.time, 10, "advancing within the same cue must reuse the prior match");
  record("E29", count, { snapshotAndMutable: true, indexedPathWitnesses: 3 });
});

test("E30 timeline serialization uses numeric equality with signed zero identified", () => {
  const instants = [Number.MIN_SAFE_INTEGER, -1, -0, 0, 1, Number.MAX_SAFE_INTEGER];
  let count = 0;
  for (const startA of instants) for (const endA of instants) for (const startB of instants) for (const endB of instants) {
    const encode = (startMs, endMs) => translationSourceTimelineKey([{ startMs, endMs, text: "字\n" }]);
    assert.equal(encode(startA, endA) === encode(startB, endB), startA === startB && endA === endB);
    count++;
  }
  assert.equal(Object.is(-0, 0), false);
  record("E30", count);
});

test("E34 real manifest platform branches and preview module graph guard agree", async () => {
  vi.stubEnv("BILAYER_GIT_SHA", "abcdef0");
  vi.stubEnv("BILAYER_BUILD_TIME", "2000-02-29T23:55Z");
  try {
    const { default: config } = await import("../../wxt.config.ts");
    const matches = [...activeMatchPatterns("static"), ...activeMatchPatterns("optional")].sort();
    for (const browser of ["chrome", "firefox", "safari"]) {
      const manifest = config.manifest({ browser });
      assert.equal(manifest.permissions.includes("nativeMessaging"), browser === "safari");
      assert.equal(manifest.permissions.includes("declarativeNetRequestWithHostAccess"), browser === "chrome");
      assert.equal(Boolean(manifest.browser_specific_settings?.gecko), browser === "firefox");
      assert.equal(Object.hasOwn(manifest, "version_name"), browser === "chrome");
      assert.deepEqual([...new Set(manifest.web_accessible_resources.flatMap((entry) => entry.matches))].sort(), matches);
      assert.ok(manifest.web_accessible_resources.every((entry) => !entry.resources.includes("youtube-page-bridge.js")));
    }
  } finally {
    vi.unstubAllEnvs();
  }
  const root = new URL("../..", import.meta.url);
  const guard = previewSourceGuard(fileURLToPath(root));
  const productId = fileURLToPath(new URL("extension/src/content/content.ts", root));
  const previewId = fileURLToPath(new URL("dev/ui-preview/drawerMotion.ts", root));
  for (const suffix of ["", "?fixture=true"]) {
    assert.doesNotThrow(() => guard.generateBundle.call({ getModuleIds: () => [productId + suffix] }));
    assert.throws(() => guard.generateBundle.call({ getModuleIds: () => [productId, previewId + suffix] }), /Preview source/);
  }
  record("E34", 7, { browsers: 3, graphCases: 4 });
});
