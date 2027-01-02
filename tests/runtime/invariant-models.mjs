// [INPUT]: 真实渲染、调度、解析导出与固定有限域。
// [OUTPUT]: 提供闭包、边界、快照与编码的独立判据。
// [POS]: invariant 模型测试与 CLI 共用的有限域证据。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { artifactName, formatBuildStamp, resolveBuildTime, toBuildNumber, versionName } from "../../scripts/build-metadata.mjs";
import { assertChangelogVersion } from "../../scripts/versioning.mjs";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const ext = (path) => new URL(`../../extension/src/${path}`, import.meta.url);
const { modules } = await loadModuleGraph({ modules: {
  rendering: ext("content/playbackRendering.ts"), block: ext("translationBlockContract.ts"),
  timeline: ext("content/subtitleTimelineIndex.ts"), store: ext("content/subtitleStore.ts"),
  capacity: ext("content/translation_dispatch_capacity.ts"), defaults: ext("settingsDefaults.ts"),
  transfer: ext("settingsTransfer.ts"), sse: ext("background/provider_sse.ts"), cacheKey: ext("translationCacheKey.ts"),
  registry: ext("siteRegistry.ts"), netflix: ext("content/netflixTracks.ts"), youtube: ext("content/youtubeTracks.ts"),
  bilibili: ext("content/bilibiliTracks.ts"),
} });

function report(id, count, detail = {}) {
  assert.ok(count);
  console.log(JSON.stringify({ id, count, ...detail }));
}

function* words(alphabet, length) {
  if (length === 0) { yield []; return; }
  for (const prefix of words(alphabet, length - 1)) for (const symbol of alphabet) yield [...prefix, symbol];
}

function renderedPrimaryCues(first, timeMs) {
  let observed;
  modules.rendering.renderPlayback({
    settings: { aiJapaneseRuby: false, aiContextCount: 0 },
    session: { mediaId: "video", contextKey: "context", subtitlesVisible: true, firstSubtitleOnTop: true },
    resolved: { second: { source: { kind: "none" } }, targetLanguage: "en" },
    timelines: { first, second: [], source: [], placeholder: [] },
    active: true, epoch: 1, timeMs,
    annotation: { update() {}, decorate: (rows) => rows },
    overlay: { render: (view) => { observed = Array.from(view.primaryCues); } },
  });
  return observed;
}

function assertActiveCues(first, timeMs) {
  assert.deepEqual(renderedPrimaryCues(first, timeMs), first.filter((cue) => cue.startMs <= timeMs && timeMs <= cue.endMs), `render at ${timeMs}`);
}

function exhaustTimelines() {
  const intervals = [];
  for (let startMs = 0; startMs <= 3; startMs++) {
    for (let endMs = startMs + 1; endMs <= 4; endMs++) intervals.push({ startMs, endMs });
  }
  let count = 0, timelines = 0;
  for (let length = 0; length <= 3; length++) {
    for (const intervalsInOrder of words(intervals, length)) {
      if (intervalsInOrder.some((cue, index) => index > 0 && cue.startMs < intervalsInOrder[index - 1].startMs)) continue;
      const first = intervalsInOrder.map((cue, index) => ({ ...cue, text: String(index) }));
      timelines++;
      for (let timeMs = -1; timeMs <= 5; timeMs++) {
        assertActiveCues(first, timeMs);
        count++;
      }
    }
  }
  report("E01", count, { timelines, timesPerTimeline: 7 });
}

function exhaustBlockStates() {
  const expected = ["a", "b"];
  const alphabet = [...expected, "x"];
  const fence = { contextKey: "current", generation: 1, planRevision: 1, blockId: "block" };
  const fences = [fence, ...Object.entries({ contextKey: "old", generation: 0, planRevision: 0, blockId: "other" })
    .map(([field, value]) => ({ ...fence, [field]: value }))];
  const payloads = alphabet.map((id) => ({ type: "block.accepted", id, text: "translated", acceptedAt: 0 }));
  payloads.push({ type: "block.failed", classification: "transient", reason: "test", missingIds: [] },
    { type: "block.activity", stage: "repair_dispatch" });
  for (let length = 0; length <= 2; length++) {
    for (const acceptedIds of words(alphabet, length)) {
      payloads.push({ type: "block.completed", acceptedIds, missingIds: ["x"], timing: {} },
        { type: "block.interrupted", acceptedIds, reason: "test", unacceptedIds: ["x"] });
    }
  }
  const initial = modules.block.createBlockState(fence, expected);
  const key = ({ status, acceptedIds }) => JSON.stringify([status, acceptedIds]);
  const visited = new Set([key(initial)]), queue = [initial];
  let count = 0;
  for (const state of queue) {
    // The production scheduler removes terminal owners, so successors of terminal states are unreachable there.
    if (state.status !== "in_flight") continue;
    for (const candidate of fences) for (const payload of payloads) {
      const result = modules.block.reduceBlockState(state, { ...candidate, ...payload });
      const eventIsCurrent = candidate === fence && payload.type !== "block.activity";
      const added = payload.type === "block.accepted" ? [payload.id] : payload.acceptedIds ?? [];
      const nextExpected = new Set([...state.acceptedIds, ...(eventIsCurrent ? added.filter((id) => expected.includes(id)) : [])]);
      assert.deepEqual(Array.from(result.state.acceptedIds), [...nextExpected]);
      assert.deepEqual(Array.from(result.state.missingIds), expected.filter((id) => !nextExpected.has(id)));
      if (!eventIsCurrent) assert.equal(result.state, state);
      if (candidate !== fence && payload.type !== "block.activity") assert.equal(result.effect, "stale_event");
      if (eventIsCurrent && payload.type === "block.completed") assert.equal(result.state.status, nextExpected.size === expected.length ? "complete" : "partial");
      const stateKey = key(result.state);
      if (!visited.has(stateKey)) { visited.add(stateKey); queue.push(result.state); }
      count++;
    }
  }
  report("E02", count, { reachableStates: visited.size, payloads: payloads.length, fences: fences.length });
}

async function exhaustCapacity() {
  let count = 0;
  const alphabet = ["T", "A", "R", "D", "F", "I", "X"];
  for (const slots of [1, 2]) for (const commands of words(alphabet, 4)) {
    const capacity = modules.capacity.createTranslationDispatchCapacity(slots);
    const requests = [];
    let demand = false, disposed = false;
    for (const command of commands) {
      if (command === "T" || command === "A") {
        const request = { kind: command, current: true, expected: disposed ? "cancelled" : "queued", actual: "queued" };
        requests.push(request);
        void capacity.acquire(command === "T" ? "translation" : "annotation", () => request.current).then((lease) => {
          request.lease = lease;
          request.actual = lease ? "active" : "cancelled";
        });
      } else if (command === "R") {
        const active = requests.find((request) => request.expected === "active");
        if (active) {
          active.expected = active.actual = "released";
          active.lease.release();
          active.lease.release();
        }
      } else if (command === "X") {
        disposed = true;
        capacity.dispose();
      } else {
        if (command === "I") for (const request of requests) request.current = false;
        else demand = command === "D";
        capacity.setTranslationDemand(demand);
      }
      for (const request of requests) if (request.expected === "queued" && (disposed || !request.current)) request.expected = "cancelled";
      const room = slots - requests.filter((request) => request.expected === "active").length;
      const pending = requests.filter((request) => request.expected === "queued");
      const permitted = [...pending.filter(({ kind }) => kind === "T"), ...pending.filter(({ kind }) => kind === "A" && !demand)];
      for (const request of permitted.slice(0, room)) request.expected = "active";
      await Promise.resolve();
      assert.deepEqual(requests.map(({ actual }) => actual), requests.map(({ expected }) => expected), `${slots}: ${commands.join("")}`);
    }
    capacity.dispose();
    count++;
  }
  report("E03", count, { steps: 4 * count, capacities: [1, 2], alphabet: alphabet.join("") });
}

function exhaustSettings() {
  let count = 0;
  const { createContentSettings, createDefaultSettings } = modules.defaults;
  const { exportNonSecretSettings, parseAndValidateSettingsImport, NON_SECRET_SETTING_KEYS } = modules.transfer;
  for (const language of ["en-US", "zh-CN", "zh-TW", "ja", "pt-BR", "xx"]) {
    const contentStored = createDefaultSettings(language);
    Object.defineProperty(contentStored, "providers", { get() { throw new Error("provider field read"); } });
    const content = createContentSettings(contentStored, language);
    assert.equal(Object.hasOwn(content, "providers"), false);

    const exportStored = createDefaultSettings(language);
    exportStored.providers = [{
      id: "svc-1", name: "Test", endpoint: "https://example.test/v1/chat/completions",
      apiKind: "chat_completions", streamMode: "auto", credential: "SECRET-VALUE-999",
      model: "m1", headers: [{ name: "x-secret", value: "HDR-VALUE-888" }],
      modelParameters: { temperature: 0.2, top_p: null, max_tokens: null },
    }];
    const payload = exportNonSecretSettings(exportStored, new Date(0));
    const serialized = JSON.stringify(payload);
    assert.equal(serialized.includes("SECRET-VALUE-999"), false);
    assert.equal(serialized.includes("HDR-VALUE-888"), false);
    assert.deepEqual(Object.keys(payload.settings).sort(), [...NON_SECRET_SETTING_KEYS, "providers"].sort());
    assert.equal(parseAndValidateSettingsImport(serialized).ok, true);
    count++;
  }
  for (const scope of ["root", "settings"]) for (const key of ["providers", "credential", "apiKey", "headers"]) {
    const payload = { format: "bilayer-settings", schemaVersion: 1, settings: { enabled: true } };
    (scope === "root" ? payload : payload.settings)[key] = "fixture";
    const result = parseAndValidateSettingsImport(JSON.stringify(payload));
    assert.equal(result.ok, false);
    assert.equal(Object.hasOwn(result, "settings"), false);
    count++;
  }
  report("E04", count, { defaults: 6, rejected: 8 });
}

function exhaustSsePartitions() {
  const bytes = new TextEncoder().encode("data:界\r\n\r\n");
  const cuts = bytes.length - 1;
  const partitions = 2 ** cuts;
  for (let mask = 0; mask < partitions; mask++) {
    const decoder = new modules.sse.SseDecoder();
    const frames = [];
    let start = 0;
    for (let offset = 1; offset < bytes.length; offset++) {
      if ((mask & (1 << (offset - 1))) === 0) continue;
      frames.push(...decoder.push(bytes.subarray(start, offset)));
      start = offset;
    }
    frames.push(...decoder.push(bytes.subarray(start)), ...decoder.finish());
    assert.equal(decoder.reason, null);
    assert.deepEqual(frames.map(({ event, data }) => [event, data]), [[undefined, "界"]]);
  }
  report("E05", partitions, { bytes: bytes.length, cuts });
}

function exhaustSiteProjection() {
  const { registry, netflix, youtube, bilibili } = modules;
  const expected = [
    { siteId: "netflix", watch: "/watch/42", watchId: "42", contextKey: "netflix:42", mediaId: "netflix:42",
      hosts: ["netflix.com", "www.netflix.com"] },
    { siteId: "youtube", watch: "/watch?v=abcdefghijk", watchId: "abcdefghijk", contextKey: "youtube:abcdefghijk", mediaId: "youtube:abcdefghijk",
      hosts: ["www.youtube.com"] },
    { siteId: "bilibili", watch: "/video/BV1xx411c7mD?p=2", watchId: "BV1xx411c7mD", contextKey: "bilibili:BV1xx411c7mD:p:2", mediaId: "",
      hosts: ["bilibili.com", "www.bilibili.com"] },
  ];
  let routes = 0, projections = 0;
  for (const site of expected) for (const host of site.hosts) for (const playing of [false, true]) {
    const actual = registry.siteForUrl(`https://${host}${playing ? site.watch : "/"}`);
    assert.equal(actual.siteId, site.siteId);
    assert.equal(actual.isPlaybackPage, playing);
    for (const key of ["watchId", "contextKey", "mediaId"]) assert.equal(actual[key], playing ? site[key] : "");
    if (actual.mediaId) assert.equal(registry.canonicalMediaId(actual.mediaId), actual.mediaId);
    routes++;
  }
  for (const field of ["isNoneTrack", "isForcedNarrative", "isForced", "isImageBased"]) for (const flag of [false, true]) {
    const rows = netflix.normalizeNetflixTracks({ tracks: [{ id: "1", language: "ja", url: "https://cdn.example/subtitle.vtt", [field]: flag }] });
    assert.equal(rows.length, flag ? 0 : 1);
    if (!flag) assert.equal(rows[0].metadata.format, "text");
    projections++;
  }
  for (const current of [false, true]) for (const eligible of [false, true]) for (const target of ["zh-Hans", "ru"]) {
    const videoId = "abcdefghijk";
    const list = youtube.normalizeYouTubeTrackList({ videoId, captionTracks: [{ languageCode: "ja", vssId: ".ja", isTranslatable: eligible }],
      translationLanguages: [{ languageCode: "zh-Hans", languageName: "中文" }] },
    { videoId: current ? videoId : "lmnopqrstuv", translationTarget: target });
    const derived = current && eligible && target === "zh-Hans";
    assert.equal(list.tracks.length, Number(current) + Number(derived));
    if (derived) {
      const translated = list.tracks.find((track) => track.origin === "site-translation");
      const identity = list.records.get(translated.key).identity;
      assert.equal(youtube.selectionTrackKeyFor(list, identity), translated.key);
      assert.equal(youtube.selectionTrackKeyFor(list, { ...identity, translationLanguageCode: "" }), list.indexKeys[0]);
    }
    projections++;
  }
  for (const lan of ["ja", "ai-ja", "ai_ja"]) {
    const track = bilibili.normalizePublicTrack({ key: `bilibili:11:${lan}:1`, label: "日本語", language: "ja", url: "ignored" });
    assert.equal(track.origin, lan === "ja" ? "human" : "asr");
    assert.equal(Object.hasOwn(track, "url"), false);
    projections++;
  }
  report("E06", routes + projections, { routes, projections });
}

function exhaustBuildMetadata() {
  const equalInstants = [
    ["1970-01-01T00:00Z", "1969-12-31T19:00-05:00", "0", "19700101.0000"],
    ["2000-02-29T23:55Z", "2000-03-01T08:55+09:00", "951868500", "20000229.2355"],
  ];
  let count = 0;
  for (const [utc, offset, epoch, stamp] of equalInstants) {
    for (const env of [{ BILAYER_BUILD_TIME: utc }, { BILAYER_BUILD_TIME: offset }, { SOURCE_DATE_EPOCH: epoch },
      { BILAYER_BUILD_TIME: offset, SOURCE_DATE_EPOCH: "1" }]) {
      assert.equal(formatBuildStamp(resolveBuildTime({ env })), stamp);
      assert.equal(toBuildNumber(stamp), stamp.replace(".", ""));
      assert.equal(versionName("1.2.3", stamp, "abcdef0"), `1.2.3+${stamp}.abcdef0`);
      for (const suffix of [".zip", ".xpi", ".dmg"]) assert.equal(artifactName("1.2.3", stamp, suffix), `Bilayer-1.2.3-build.${stamp}${suffix}`);
      count++;
    }
  }
  for (const heading of ["unreleased", "2000-02-29", "2001-02-29"]) {
    for (const version of ["1.2.3", "1.2.4"]) for (const requireReleaseDate of [false, true]) {
      const verify = () => assertChangelogVersion(`## 1.2.3 (${heading})`, version, { requireReleaseDate });
      const valid = version === "1.2.3" && (heading === "2000-02-29" || heading === "unreleased" && !requireReleaseDate);
      if (valid) verify();
      else assert.throws(verify);
      count++;
    }
  }
  report("E07", count, { buildTimeCases: 8, releaseHeadingCases: 12 });
}

function exhaustIndexBoundaries() {
  let count = 0;
  const lengths = [31, 32, 33, 63, 64, 65];
  const times = [-1, 0, 1, 30, 31, 32, 33, 63, 64, 65, 130];
  for (const length of lengths) for (const monotone of [false, true]) {
    const first = modules.timeline.snapshotTimeline(Array.from({ length }, (_, index) => ({ startMs: index,
      endMs: index + (monotone || index % 4 ? 1 : 65), text: String(index) })));
    for (const timeMs of times) {
      assertActiveCues(first, timeMs);
      count++;
    }
  }
  report("E08", count, { lengths, times, endPatterns: 2 });
}

function exhaustWindowHistories() {
  // Binary-exact and rounding-sensitive spans, with and without a longer duration to widen the old floor.
  const fixtures = [
    [[0.25, 1], [0.5, 1.25], [1.25, 1.5]],
    [[0.3, 1]],
    [[0.3, 1], [2, 4]],
    [[0, 1.25], [0.3, 1], [1, 1.25]],
    [[0.25, 0.25], [0.25, 1], [1, 1], [2, 4]],
  ];
  const clock = [-0.25, 0.25, 0.3, 0.75, 0.9999999999999999, 1, 1.25, 1.2500000000000002, 2];
  let count = 0;
  for (const fixture of fixtures) for (const history of words(clock, 3)) {
    const first = modules.timeline.snapshotTimeline(fixture.map(([startMs, endMs], index) => ({ startMs, endMs, text: String(index) })));
    assert.equal(modules.timeline.isStableTimeline(first), true);
    for (const timeMs of history) {
      const cold = renderedPrimaryCues(modules.timeline.snapshotTimeline(first), timeMs);
      assert.deepEqual(renderedPrimaryCues(first, timeMs), cold, `render history at ${timeMs}`);
      const linear = first.filter(({ startMs, endMs }) => startMs <= timeMs && endMs >= timeMs);
      assert.deepEqual(cold, linear, `inclusive fractional boundary at ${timeMs}`);
      count++;
    }
  }
  report("E36", count, { timelines: fixtures.length, times: clock.length, histories: fixtures.length * clock.length ** 3 });
}

function checkAcceptedProjection() {
  let count = 0;
  for (const sameSource of [false, true]) for (const contextCount of [0, 1, 2, 4]) {
    const source = modules.timeline.snapshotTimeline([[0, 90], [5, 10], [6, 9], [7, 12], [8, 15], [10, 17], [81, 95], [100, 110]]
      .map(([startMs, endMs], index) => ({ startMs, endMs, text: `src${index}` })));
    const first = sameSource ? source : [];
    const track = { key: "native", language: "en" };
    for (const [version, timeMs, translated] of [
      ["r1", 80, ["long", "one", "", "three", "four", "five", "six", ""]],
      ["r1", 81, ["long", "one", "", "three", "four", "five", "six", "new"]],
      ["r1", 81, ["long", "one", "", "three", "edited", "five", "六", ""]],
      ["r2", 90, ["", "one", "two", "", "four", "five", "六", ""]],
      ["r2", 9, ["", "one", "two", "", "four", "five", "六", ""]],
    ]) {
      let rows, drawn;
      const reads = new Set();
      modules.rendering.renderPlayback({
        settings: { aiJapaneseRuby: true, aiContextCount: contextCount },
        session: { mediaId: "video", contextKey: "context", subtitlesVisible: true, firstSubtitleOnTop: true },
        resolved: { firstTrack: track, aiSource: track, second: { source: { kind: "ai" } }, targetLanguage: "ja", aiTargetLanguage: "ja" },
        timelines: { first, second: [], source, placeholder: [] },
        active: true, epoch: 1, timeMs,
        translation: { secondLine: (id) => { reads.add(Number(id)); return translated[Number(id)]; }, sourceVersion: () => version,
          request: () => null, isFailed: () => false, isPending: () => false },
        annotation: { update: (input) => { rows = Array.from(input.rows, (row) => ({ ...row,
          contextBefore: Array.from(row.contextBefore), contextAfter: Array.from(row.contextAfter) })); }, decorate: (cues) => cues, requestFor: () => null },
        overlay: { render: (view) => { drawn = Array.from(view.secondaryCues, (cue) => [cue.sourceIndex, cue.text]); } },
      });
      // Uncompacted reference: retain all accepted rows in the source window and its outer index padding.
      const inWindow = source.map((cue, index) => ({ cue, index })).filter(({ cue }) => cue.endMs >= timeMs && cue.startMs <= timeMs + 60000);
      const lo = inWindow[0].index - contextCount;
      const hi = inWindow.at(-1).index + contextCount;
      const accepted = source.map((cue, index) => ({ cue, index, text: translated[index] }))
        .filter(({ index, text }) => text && index >= lo && index <= hi);
      const active = ({ cue }) => cue.startMs <= timeMs && cue.endMs >= timeMs;
      assert.deepEqual(drawn, accepted.filter(active).map(({ index, text }) => [index, text]));
      const expected = accepted.flatMap(({ cue, index, text }, i) => cue.endMs < timeMs ? [] : [{
        key: `second:native>ja:${index}`, body: text, active: cue.startMs <= timeMs,
        contextBefore: accepted.slice(Math.max(0, i - contextCount), i).map((row) => row.text),
        contextAfter: accepted.slice(i + 1, i + 1 + contextCount).map((row) => row.text),
      }]);
      assert.deepEqual(rows, expected);
      if (contextCount === 0 && timeMs === 80) {
        // These five expired cues lie between live window members. Annotation must avoid even querying them here.
        assert.deepEqual([...reads].sort((a, b) => a - b), [0, 6, 7]);
      }
      count++;
    }
  }
  report("E37", count, { sourceShapes: 2, contextCounts: 4, editsAndQueries: 5, compactionWitnesses: 2 });
}

async function checkFractionalAnnotation() {
  let count = 0;
  for (const startMs of [0.25, 0.3]) {
    const body = JSON.stringify([
      { startMs: 0, endMs: 2, text: "a" },
      { startMs: 0.01, endMs: 0.9, text: "b" },
      { startMs, endMs: 1, text: "c" },
    ]);
    const track = { key: "native", language: "en" };
    const { load } = modules.store.createSubtitleStore({ loadTrack: async () => ({ text: body, contentType: "application/json" }) });
    const source = await load(track);
    assert.equal(modules.timeline.isStableTimeline(source), true);
    assert.deepEqual(Array.from(source, ({ startMs, endMs }) => [startMs, endMs]), [[0, 2], [0.01, 0.9], [startMs, 1]]);
    const reads = new Set();
    let rubyRows, translations;
    modules.rendering.renderPlayback({
      settings: { aiJapaneseRuby: true, aiContextCount: 0 },
      session: { mediaId: "netflix:42", contextKey: "netflix:42", subtitlesVisible: true, firstSubtitleOnTop: true },
      resolved: { firstTrack: track, aiSource: track, second: { source: { kind: "ai" } }, targetLanguage: "ja", aiTargetLanguage: "ja" },
      timelines: { first: source, source, second: [], placeholder: [] },
      active: true, epoch: 1, timeMs: 1,
      translation: { secondLine: (id) => { reads.add(id); return ({ 1: "先", 2: "今" })[id]; }, sourceVersion: () => "v1",
        request: () => null, isFailed: () => false, isPending: () => false },
      annotation: { update: ({ rows }) => { rubyRows = Array.from(rows, ({ key, body, active }) => [key, body, active]); },
        decorate: (rows) => rows, requestFor: () => null },
      overlay: { render: (view) => { translations = Array.from(view.secondaryCues, ({ text }) => text); } },
    });
    assert.deepEqual(translations, ["今"]);
    assert.deepEqual(rubyRows, [["second:native>ja:2", "今", true]]);
    assert.ok(reads.has("1"), "the fractional fixture must retain its expired middle row until annotation selection");
    count++;
  }
  report("B06", count, { status: "fixed-regression" });
}

async function checkSnapshotOwnership() {
  const { isStableTimeline, cachedTimelineBounds, firstCueAt, timelineBounds } = modules.timeline;
  const adapterRows = Array.from({ length: 33 }, (_, index) => ({ startMs: index * 4, endMs: index * 4 + 2, text: String(index) }));
  adapterRows[1] = adapterRows[0];
  const track = { key: "owned" };
  const { load, clear } = modules.store.createSubtitleStore({ getSubtitleCues: async () => adapterRows });
  const snapshot = await load(track);
  assert.equal(isStableTimeline(snapshot), true);
  assert.equal(Object.isFrozen(snapshot), true);
  assert.ok(snapshot.every(Object.isFrozen));
  assert.equal(snapshot[0], snapshot[1]);
  assert.notEqual(snapshot[0], adapterRows[0]);
  assert.equal(await load(track), snapshot);
  assert.equal(firstCueAt(snapshot, 1, false), 0);
  assert.ok(cachedTimelineBounds(snapshot));
  assertActiveCues(snapshot, 1);
  assert.equal(firstCueAt(adapterRows, 1, false), 0);
  assert.deepEqual(renderedPrimaryCues(adapterRows, 1), [adapterRows[0], adapterRows[1]]);

  adapterRows[0].endMs = 0;
  assert.equal(firstCueAt(adapterRows, 1, false), -1);
  assert.deepEqual(renderedPrimaryCues(adapterRows, 1), []);
  assert.equal(cachedTimelineBounds(adapterRows), undefined);
  assert.deepEqual(renderedPrimaryCues(snapshot, 1), [snapshot[0], snapshot[1]]);
  const frozenCopy = Object.freeze(adapterRows.map((cue) => Object.freeze({ ...cue })));
  assert.equal(isStableTimeline(frozenCopy), false);
  assert.equal(firstCueAt(frozenCopy, 1, false), -1);
  assert.equal(cachedTimelineBounds(frozenCopy), undefined);
  clear();
  const reloaded = await load(track);
  assert.notEqual(reloaded, snapshot);
  assert.deepEqual(renderedPrimaryCues(reloaded, 1), []);
  const legacy = [{ startMs: 0, endMs: 10, text: "early" }, { startMs: 180, endMs: 190, text: "later" }];
  assert.deepEqual(renderedPrimaryCues(legacy, 5), [legacy[0]]);
  legacy[0].endMs = 140;
  assert.equal(firstCueAt(legacy, 99, false), 0);
  assert.deepEqual(renderedPrimaryCues(legacy, 99), [], "active selection still uses its first maximum duration");
  legacy[0].startMs = 90;
  const annotated = (first, timeMs) => {
    let displayed, prepared;
    modules.rendering.renderPlayback({
      settings: { aiJapaneseRuby: true, aiContextCount: 0 },
      session: { mediaId: "video", contextKey: "context", subtitlesVisible: true, firstSubtitleOnTop: true },
      resolved: { firstTrack: { key: "native", language: "ja" }, second: { source: { kind: "none" } }, targetLanguage: "en" },
      timelines: { first, second: [] }, active: true, epoch: 1, timeMs,
      annotation: { update: ({ rows }) => { prepared = Array.from(rows, ({ body }) => body); },
        decorate: (rows) => rows, requestFor: () => null },
      overlay: { render: ({ primaryCues }) => { displayed = Array.from(primaryCues, ({ text }) => text); } },
    });
    return { displayed, prepared };
  };
  assert.deepEqual(annotated(legacy, 99), { displayed: [], prepared: ["early", "later"] });
  const active = timelineBounds(legacy);
  const lookahead = timelineBounds(legacy, true);
  assert.deepEqual([Array.from(active.starts), active.maxDuration], [[0, 180], 10]);
  assert.deepEqual([Array.from(lookahead.starts), lookahead.maxDuration], [[90, 180], 50]);

  Object.assign(legacy[0], { startMs: 120, endMs: 170 });
  assert.equal(firstCueAt(legacy, 145, false), 0);
  assert.deepEqual(annotated(legacy, 145), { displayed: [], prepared: ["later"] });
  assert.deepEqual(annotated(legacy.slice(), 145), { displayed: ["early"], prepared: ["early", "later"] });
  assert.equal(cachedTimelineBounds(legacy), undefined);
  report("E38", 6, { paths: ["store snapshot", "mutable source", "unbranded frozen input", "reloaded snapshot",
    "legacy active bounds", "independent legacy lookahead bounds"] });
}

function sampleTimelineEncoding() {
  const seed = 0xc0ffee;
  let state = seed;
  function draw(max) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % max;
  }
  const symbols = ["界", "a", "\n", "\t", "🧪", '"', "\\", "\u0000", "\ud800", ":"];
  const count = 512;
  for (let sample = 0; sample < count; sample++) {
    const cues = Array.from({ length: 1 + draw(8) }, () => {
      const startMs = draw(10000);
      const text = Array.from({ length: draw(12) }, () => symbols[draw(symbols.length)]).join("");
      return { startMs, endMs: startMs + 1 + draw(1000), text };
    });
    const serialized = modules.cacheKey.translationSourceTimelineKey(cues);
    assert.deepEqual(JSON.parse(serialized), cues.map(({ startMs, endMs, text }) => [startMs, endMs, text]));
    const amended = structuredClone(cues);
    const cue = amended[draw(amended.length)];
    if (draw(2)) cue.text += symbols[draw(symbols.length)];
    else cue.endMs++;
    assert.notEqual(modules.cacheKey.translationSourceTimelineKey(amended), serialized);
  }
  report("S01", count, { seed: `0x${seed.toString(16)}` });
}

export const modelChecks = [
  ["E01", "ordered render windows match the linear oracle", exhaustTimelines],
  ["E02", "block reducer preserves the accepted partition", exhaustBlockStates],
  ["E03", "dispatch leases respect limits and demand", exhaustCapacity],
  ["E04", "transfer projection and validation preserve the credential boundary", exhaustSettings],
  ["E05", "valid SSE frames are independent of chunk partitions", exhaustSsePartitions],
  ["E06", "site route and track projections agree within the input domain", exhaustSiteProjection],
  ["E07", "release metadata is reproducible across supplied time encodings", exhaustBuildMetadata],
  ["E08", "rendering remains equivalent across index block boundaries", exhaustIndexBoundaries],
  ["E36", "reused render windows match cold queries across fractional playback histories", exhaustWindowHistories],
  ["E37", "accepted windows preserve integer-timed annotations under edits and seeks", checkAcceptedProjection],
  ["E38", "subtitle snapshots isolate adapter data and mutable queries retain their first bounds", checkSnapshotOwnership],
  ["B06", "fractional accepted translation at its inclusive end still reaches annotation", checkFractionalAnnotation],
  ["S01", "sampled source keys round trip and reflect field changes", sampleTimelineEncoding],
];

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const [, , check] of modelChecks) await check();
}
