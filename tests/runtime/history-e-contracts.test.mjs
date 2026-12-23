import assert from "node:assert/strict";
import { test, afterEach } from "vitest";
import { resolveSubtitles } from "../../extension/src/subtitleSourcePolicy.ts";
import { createDefaultSettings } from "../../extension/src/settingsDefaults.ts";
import { createPlaybackSession } from "../../extension/src/content/playbackSession.ts";
import { createProviderHeadersTransport, providerSnapshot } from "../../extension/src/background/provider_headers_transport.ts";
import { normalizeProviderHeaders } from "../../extension/src/providerHeaders.ts";
import { isPlaybackDiagnosticsState } from "../../extension/src/diagnosticsTypes.ts";
import { page, flush, waitFor, disposeAll, english, chinese } from "./helpers/contentHarness.mjs";

afterEach(disposeAll);

function readState(p) {
  let state;
  p.events.message({ type: "BILAYER_GET_STATE" }, { id: "self", url: "chrome-extension://self/background.js" }, (value) => { state = value; });
  assert.ok(state);
  return state;
}

const track = (key, language, origin) => ({ key, label: key, language, type: origin, origin, format: "text" });
const first = track("first", "ja", "human");
const matching = [track("human", "fr", "human"), track("asr", "fr", "asr"),
  { ...track("site", "fr", "site-translation"), baseTrackKey: "first" }];
const media = (id) => ({ mediaId: `netflix:${id}`, contextKey: `netflix:${id}` });

function selectedSession(id, settings) {
  const state = createPlaybackSession(media(id), settings);
  state.nativeSelection = { ...state.nativeSelection, state: "selected", trackKey: "first" };
  return state;
}

test("D155 ff7ca292 ranks target tracks by origin regardless of report order and preserves only the exact session pin", () => {
  for (const kind of ["auto", "native"]) {
    const settings = { ...createDefaultSettings("fr"), myLanguage: "fr", secondSubtitle: { kind } };
    const session = selectedSession(42, settings);
    for (let mask = 0; mask < 8; mask++) for (const configured of [false, true]) {
      const present = matching.filter((_, index) => mask & (1 << index));
      const candidates = [first, track("other-language", "en", "human"), { ...matching[0], key: "graphic", format: "image" }, ...present];
      for (const tracks of [candidates, candidates.toReversed(), candidates.slice(2).concat(candidates.slice(0, 2))]) {
        const result = resolveSubtitles(settings, session, tracks, configured);
        assert.equal(result.secondTrack?.key ?? null, present[0]?.key ?? null);
        assert.equal(result.second.source.kind, present.length ? "track" : kind === "auto" ? "ai" : "none");
        if (!present.length) assert.equal(result.second.reason, kind === "native" ? "secondMissing" : configured ? null : "providerMissing");
      }
    }
    session.secondOverride = { kind: "track", trackKey: "pinned" };
    const pinned = { ...matching[2], key: "pinned" };
    for (const present of [true, false, true]) {
      const result = resolveSubtitles(settings, session, [first, ...matching, ...(present ? [pinned] : [])], true);
      assert.deepEqual(result.secondChoice, session.secondOverride);
      assert.equal(result.secondTrack?.key ?? null, present ? "pinned" : null);
      assert.equal(result.secondMissing, !present);
    }
    const next = resolveSubtitles(settings, selectedSession(43, settings), [first, pinned, matching[0]], true);
    assert.equal(next.secondTrack.key, "human");
    assert.deepEqual(next.secondChoice, { kind });
  }
});

test("D154 c477867e contract addition: effective AI target changes cache scope while first-off detaches provider work", async () => {
  const reads = [];
  const cached = new Map();
  const p = await page({ myLanguage: "zh-Hans", aiTargetLanguage: "inherit", secondSubtitle: { kind: "ai" },
    guidance: { entrySeen: true, aiCostAcknowledged: true } }, { cueReader(message, reply) {
    reads.push(message.targetLanguage);
    reply({ ok: true, rows: cached.get(message.targetLanguage) ?? [] });
  } });
  p.hold();
  p.report([english, chinese]);
  await waitFor(() => p.translations.length === 1, "first target");
  const loaded = p.loads.length;
  for (const [index, target] of ["zh-Hans", "ja", "fr"].entries()) {
    if (index) p.storageChange({ aiTargetLanguage: target });
    await waitFor(() => p.translations.length === index + 1, "target dispatch");
    const dispatch = p.translations[index];
    assert.equal(dispatch.message.targetLanguage, target);
    assert.equal(reads.at(-1), target);
    assert.equal(p.loads.length, loaded);
    assert.equal(p.pageState().settings.myLanguage, "zh-Hans");
    const text = `Verified ${target}`;
    dispatch.respond({ items: [{ id: "0", text }] });
    await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === text, "translated row");
    cached.set(target, [{ id: "0", text }]);
  }
  p.storageChange({ aiTargetLanguage: "inherit" });
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "Verified zh-Hans", "original cache hit");
  assert.equal(p.translations.length, 3);
  p.emit(null, { state: "off" });
  await flush();
  p.storageChange({ aiTargetLanguage: "de" });
  await flush();
  assert.equal(p.translations.length, 3);
  assert.equal(p.frame()?.secondaryCues?.length, 0);
  assert.equal(readState(p).selectedTrackKeys.aiSource, "");
});

test("D156 1913ded1 e58a2adf e7003705 contract addition: playback summary contains only verified provider and scorekeeping fields", async () => {
  const privateData = { source: "private source line", translated: "private output line", credential: "private credential", header: "private header" };
  const p = await page({ secondSubtitle: { kind: "ai" }, providers: [{ id: "fixture", name: "Visible service", model: "provider-model", credential: privateData.credential,
    headers: [{ name: "X-Private", value: privateData.header }] }] }, { deferReadiness: true });
  p.hold();
  p.setCues("en", [{ startMs: 0, endMs: 5000, text: privateData.source }]);
  p.report([english]);
  await flush();
  p.answerReadiness({ configured: true, providerName: "Visible service" });
  await waitFor(() => p.translations.length === 1, "one running block");
  const assertPublic = (summary) => {
    assert.equal(isPlaybackDiagnosticsState(summary), true, JSON.stringify(summary));
    assert.deepEqual(Object.keys(summary).sort(), ["source", "cue", "inFlight", "failure", "retryAt", "translatedAheadMs", "providerName",
      "newTranslatedCues", "cacheHits", "playbackHeadMs", "activeBlocks", "avgFirstLineMs"].sort());
    for (const value of Object.values(privateData)) assert.equal(JSON.stringify(summary).includes(value), false);
  };
  const waiting = readState(p).playbackDiagnostics;
  assertPublic(waiting);
  assert.equal(waiting.cue.status, "waiting");
  assert.equal(waiting.providerName, "Visible service");
  assert.equal(waiting.newTranslatedCues, 0);
  for (const inFlight of [-1, 0.1, NaN, Infinity, "1"]) assert.equal(isPlaybackDiagnosticsState({ ...waiting, inFlight }), false);
  for (const accepted of [-1, 0.5, waiting.activeBlocks[0].expected + 1]) {
    assert.equal(isPlaybackDiagnosticsState({ ...waiting, activeBlocks: [{ ...waiting.activeBlocks[0], accepted }] }), false);
  }
  assert.equal(isPlaybackDiagnosticsState({ ...waiting, liveTranslationPreview: [] }), false);
  p.translations[0].respond({ items: [{ id: "0", text: privateData.translated }] });
  await waitFor(() => readState(p).playbackDiagnostics.cue?.status === "ready", "summary updates to ready");
  const ready = readState(p).playbackDiagnostics;
  assertPublic(ready);
  assert.equal(ready.newTranslatedCues, 1);
  assert.equal(ready.cacheHits, 0);
});

test("D163 14d4007e 508932dd contract addition: invalid custom headers reject before dispatch, while Safari rejects only custom User-Agent", async () => {
  const header = (name, size = 1) => ({ name, value: "x".repeat(size) });
  const cases = [["name_too_long", [header("a".repeat(129))]], ["value_too_long", [header("x-limit", 4097)]],
    ["duplicate_name", [header("x-dupe"), header("X-DuPE")]], ["forbidden_header", [header("Cookie")]],
    ["invalid_value", [{ name: "x-value", value: "😀" }]], ["invalid_name", [header("x space")]],
    ["too_many_rows", Array.from({ length: 17 }, (_, n) => header(`x-${n}`))]];
  const total = Array.from({ length: 4 }, (_, i) => header(`x${i}`, 4094));
  const init = (headers) => ({ headers, credential: "fixture-key" });
  for (const [reason, headers] of [...cases, ["total_too_large", [...total.slice(0, 3), header("x3", 4095)]]]) {
    const before = structuredClone(headers);
    for (const rows of [headers, headers.toReversed()]) {
      assert.ok(normalizeProviderHeaders(rows).errors.some((error) => error.reason === reason));
      assert.throws(() => providerSnapshot(init(rows)), { code: "configuration" });
    }
    assert.deepEqual(headers, before);
  }
  for (const [browser, protocol] of [["firefox", "moz-extension"], ["safari", "safari-web-extension"]]) {
    const calls = [];
    const transport = createProviderHeadersTransport({ runtime: { runtime: { getURL: () => `${protocol}://self/` } },
      fetcher: async (_url, request) => { calls.push(new Headers(request.headers)); return Response.json({ ok: true }); } });
    const options = { signal: new AbortController().signal, retry: false };
    for (const rows of [total, [header("X".repeat(128), 4096)], [header("user-AGENT", 23)]]) {
      const snapshot = providerSnapshot(init(rows));
      const dispatch = () => transport.request("https://fixture.invalid/v1/models", "GET", snapshot, options);
      const count = calls.length;
      if (browser === "safari" && rows[0].name === "user-AGENT") {
        await assert.rejects(dispatch, { code: "headers_unsupported" });
        assert.equal(calls.length, count);
      } else {
        assert.equal((await dispatch()).ok, true);
        assert.equal(calls.length, count + 1);
        for (const { name, value } of rows) assert.equal(calls.at(-1).get(name), value);
      }
    }
  }
});
