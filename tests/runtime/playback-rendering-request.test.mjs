import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const { renderPlayback } = (await loadModuleGraph({
  modules: { rendering: new URL("../../extension/src/content/playbackRendering.ts", import.meta.url) },
})).modules.rendering;

const settings = { aiJapaneseRuby: true, aiContextCount: 0 };
const session = { mediaId: "netflix:42", contextKey: "netflix:42", subtitlesVisible: true,
  translationOnly: false, firstSubtitleOnTop: false };
const cue = (text, startMs = 0, endMs = 2000) => ({ text, startMs, endMs });
const resolved = { firstTrack: { key: "ja-track", language: "ja" }, secondTrack: null,
  second: { source: { kind: "ai" } }, aiSource: { key: "ja-track" }, targetLanguage: "ja", aiTargetLanguage: "ja" };

function render({ first = [], source = [], translation, annotation, firstSubtitleOnTop = false }) {
  let view = null;
  renderPlayback({
    settings, session: { ...session, firstSubtitleOnTop }, resolved,
    timelines: { first, second: [], source, placeholder: [] },
    timeMs: 1000, active: true, rate: 1, epoch: 1,
    translation, annotation,
    overlay: { render: (next) => { view = next; } },
  });
  return view;
}

const translationFor = (byId) => ({
  secondLine: (id) => byId.get(id)?.text ?? "",
  isFailed: () => false,
  isPending: () => false,
  request: (id) => byId.get(id)?.request ?? null,
  failure: () => null,
  consecutiveFailures: () => 0,
});

const annotationFor = (requestFor) => ({
  update() {}, clear() {}, status: () => ({}), decorate: (cues) => cues,
  requestFor,
});

test("same-text different cues keep their own translation request refs", () => {
  const byId = new Map([
    ["0", { text: "译文一", request: { task: "translation", batchId: "block-0", cueId: "0" } }],
    ["1", { text: "译文二", request: { task: "translation", batchId: "block-1", cueId: "1" } }],
  ]);
  const view = render({ source: [cue("同句"), cue("同句")],
    translation: translationFor(byId), annotation: annotationFor(() => null) });
  assert.deepEqual(JSON.parse(JSON.stringify(view.primaryCues.map((entry) => entry.request.batchId))), ["block-0", "block-1"]);
  assert.deepEqual(JSON.parse(JSON.stringify(view.primaryCues.map((entry) => entry.request.cueId))), ["0", "1"]);
});

test("swapping lines moves the request ref with the logical translated row", () => {
  const byId = new Map([["0", { text: "译文", request: { task: "translation", batchId: "block-a", cueId: "0" } }]]);
  const view = render({ first: [cue("原文")], source: [cue("原文")],
    firstSubtitleOnTop: true, translation: translationFor(byId), annotation: annotationFor(() => null) });
  assert.equal(view.secondaryCues[0].request.batchId, "block-a");
  assert.equal(view.primaryCues.length, 1);
  assert.equal(view.primaryCues[0].request, undefined);
});

test("a translated line with its own ruby prefers that annotation over the source-line request", () => {
  const byId = new Map([["0", { text: "訳文", request: { task: "translation", batchId: "block-a", cueId: "0" } }]]);
  const own = { task: "annotation", batchId: "own-ann", cueId: "a2" };
  const sourceRef = { task: "annotation", batchId: "source-ann", cueId: "a0" };
  const view = render({ first: [cue("原文")], source: [cue("原文")],
    translation: translationFor(byId), annotation: annotationFor((key) => key.startsWith("second:") ? own : sourceRef) });
  assert.deepEqual(view.primaryCues[0].request.related, own);
});

test("without the translated line's own ruby the same source cue provides the related annotation", () => {
  const byId = new Map([["0", { text: "译文", request: { task: "translation", batchId: "block-a", cueId: "0" } }]]);
  const sourceRef = { task: "annotation", batchId: "source-ann", cueId: "a0" };
  const view = render({ first: [cue("原文")], source: [cue("原文")],
    translation: translationFor(byId), annotation: annotationFor((key) => key.startsWith("first:") ? sourceRef : null) });
  assert.deepEqual(view.primaryCues[0].request.related, sourceRef);
});
