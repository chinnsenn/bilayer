import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph, prepareModuleGraph } from "./helpers/esm-test-loader.mjs";

const track = { key: "en", language: "en", url: "https://example.test/subtitles.vtt" };

// 真实解析器：直接驱动生产 parseSubtitle（VTT 不需要 DOMParser）。
const { parseSubtitle, normalizeAsrCues } = (await loadModuleGraph({
  modules: { parser: new URL("../../extension/src/content/subtitleParser.ts", import.meta.url) }
})).modules.parser;

// store 用例只关心下载合并与 generation fence：解析结果用固定替身，避免正文格式干扰断言。
const storeGraph = await prepareModuleGraph({
  modules: { store: new URL("../../extension/src/content/subtitleStore.ts", import.meta.url) },
  stubs: [{
    specifier: "./subtitleParser",
    code: "export function parseSubtitle(text) { return [{ startMs: 1000, endMs: 2000, text }]; }\n" +
      "export function collapseSubtitleLines(text) { return text; }\n"
  }]
});

function createStore() {
  const requests = [];
  const browser = { runtime: { sendMessage(message, callback) { requests.push(callback); } } };
  const { modules } = storeGraph.run({ browser });
  return { store: modules.store.createSubtitleStore(), requests };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));

test("concurrent loads of the same track share a download", async () => {
  const { store, requests } = createStore();
  const first = store.load(track);
  const second = store.load(track);
  await flush();
  assert.equal(requests.length, 1);
  requests[0]({ ok: true, text: "Hello", contentType: "text/vtt" });
  assert.equal((await first)[0].text, "Hello");
  assert.equal((await second)[0].text, "Hello");
});

test("clearing a track aborts its request and prevents a late response from crossing into the next episode", async () => {
  const { store, requests } = createStore();
  const old = store.load(track);
  await flush();
  const oldRejected = assert.rejects(old, { name: "AbortError" });
  store.clear();
  requests[0]({ ok: true, text: "Old", contentType: "text/vtt" });
  await oldRejected;
  const next = store.load(track);
  await flush();
  assert.equal(requests.length, 2);
  requests[1]({ ok: true, text: "New", contentType: "text/vtt" });
  assert.equal((await next)[0].text, "New");
});

test("subtitleParser collapses multi-line subtitles into single line unless dialogue marker", () => {
  const vtt = `WEBVTT

00:00:01.000 --> 00:00:03.000
今日はとてもいい天気ですね。
散歩に行きましょう。

00:00:04.000 --> 00:00:06.000
I was thinking about
what you said earlier.

00:00:07.000 --> 00:00:09.000
- Who is it?
- It's me.
`;

  const cues = parseSubtitle(vtt);
  assert.equal(cues.length, 3);
  assert.equal(cues[0].text, "今日はとてもいい天気ですね。散歩に行きましょう。");
  assert.equal(cues[1].text, "I was thinking about what you said earlier.");
  assert.equal(cues[2].text, "- Who is it?\n- It's me.");
});

test("subtitleParser strips &lrm;, &rlm; and invisible BiDi marks from subtitles", () => {
  const vtt = `WEBVTT

00:00:01.000 --> 00:00:03.000
&lrm;（コナン：小五郎の声）&lrm; そしてもう1人
`;

  const cues = parseSubtitle(vtt);
  assert.equal(cues.length, 1);
  assert.equal(cues[0].text, "（コナン：小五郎の声） そしてもう1人");
});

test("ASR sentence groups end exactly when the next overlapping group starts", () => {
  const cues = [
    { startMs: 0, endMs: 2500, text: "First" },
    { startMs: 1000, endMs: 3500, text: "sentence." },
    { startMs: 2000, endMs: 4500, text: "Next sentence." }
  ];
  const original = structuredClone(cues);
  const result = normalizeAsrCues(cues);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), [
    { startMs: 0, endMs: 2000, text: "First sentence." },
    { startMs: 2000, endMs: 4500, text: "Next sentence." }
  ]);
  assert.deepEqual(cues, original, "normalization does not mutate downloaded cues");
});

test("ASR discards groups with no positive duration after clipping at the next start", () => {
  const result = normalizeAsrCues([
    { startMs: 1000, endMs: 3000, text: "Superseded." },
    { startMs: 1000, endMs: 4000, text: "Replacement." },
    { startMs: 500, endMs: 4500, text: "Earlier replacement." }
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), [
    { startMs: 500, endMs: 4500, text: "Earlier replacement." }
  ]);
});

test("ASR preserves real gaps and manual parsing preserves overlapping cue boundaries", () => {
  const cues = [
    { startMs: 0, endMs: 1000, text: "First." },
    { startMs: 2000, endMs: 3000, text: "Second." }
  ];
  assert.deepEqual(JSON.parse(JSON.stringify(normalizeAsrCues(cues))), cues);
  const manual = parseSubtitle("WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nFirst.\n\n" +
    "00:00:02.000 --> 00:00:05.000\nSecond.\n");
  assert.equal(manual[0].endMs, 4000);
  assert.equal(manual[1].startMs, 2000);
});
