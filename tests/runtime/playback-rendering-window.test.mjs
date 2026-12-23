import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const { rendering: { renderPlayback }, store: { createSubtitleStore } } = (await loadModuleGraph({
  modules: {
    rendering: new URL("../../extension/src/content/playbackRendering.ts", import.meta.url),
    store: new URL("../../extension/src/content/subtitleStore.ts", import.meta.url),
  },
})).modules;

const CUE_COUNT = 240;
const CUE_MS = 2000;
const timeline = Array.from({ length: CUE_COUNT }, (_, index) => ({
  startMs: index * CUE_MS,
  endMs: index * CUE_MS + CUE_MS - 500,
  text: `Line ${index}.`,
}));

const baseSettings = { aiJapaneseRuby: true, aiContextCount: 2 };
const baseSession = {
  mediaId: "netflix:42",
  contextKey: "netflix:42",
  subtitlesVisible: true,
  translationOnly: false,
  firstSubtitleOnTop: false,
};
const aiResolved = {
  firstTrack: { key: "ja", language: "ja" },
  secondTrack: null,
  second: { source: { kind: "ai" } },
  aiSource: { key: "ja", language: "ja" },
  targetLanguage: "zh-Hans",
};

function projection(accepted, counters) {
  return {
    secondLine(id) {
      counters.secondLine += 1;
      return accepted.get(id) ?? "";
    },
    isFailed() {
      counters.isFailed += 1;
      return false;
    },
    isPending() {
      return false;
    },
    request() {
      return null;
    },
    failure() {
      return null;
    },
    consecutiveFailures() {
      return 0;
    },
  };
}

function annotationRecorder() {
  const input = { rows: [], identity: "", contextCount: 0 };
  return {
    input,
    scheduler: {
      update(next) {
        input.rows = next.rows ?? [];
        input.identity = next.identity ?? "";
        input.contextCount = next.contextCount ?? 0;
      },
      decorate(cues) {
        return cues;
      },
      requestFor() {
        return null;
      },
    },
  };
}

function renderAt({ timeMs, accepted = new Map(), settings = baseSettings, resolved = aiResolved,
  first = timeline, source = timeline, rate = 1 }) {
  const counters = { secondLine: 0, isFailed: 0 };
  const recorder = annotationRecorder();
  let view = null;
  renderPlayback({
    settings,
    session: baseSession,
    resolved,
    timelines: { first, second: [], source, placeholder: [] },
    timeMs,
    active: true,
    rate,
    epoch: 1,
    translation: projection(accepted, counters),
    annotation: recorder.scheduler,
    overlay: { render: (next) => { view = next; } },
  });
  return { view, counters, annotation: recorder.input };
}

function acceptAll() {
  return new Map(timeline.map((_, index) => [String(index), `译${index}`]));
}

test("AI second-row projection reads only the lookahead window instead of the whole source timeline", () => {
  const result = renderAt({ timeMs: 100000, accepted: acceptAll() });
  assert.equal(result.view.primaryCues[0].text, "译50");
  assert.ok(
    result.counters.secondLine < 80,
    `单帧 secondLine 调用=${result.counters.secondLine}，仍按整部 ${CUE_COUNT} 条来源扫描`,
  );
});

test("seek rescopes the accepted window without rebuilding a full accepted projection", () => {
  const accepted = acceptAll();
  const first = renderAt({ timeMs: 100000, accepted });
  assert.equal(first.view.primaryCues[0].text, "译50");
  const second = renderAt({ timeMs: 300000, accepted });
  assert.equal(second.view.primaryCues[0].text, "译150");
  assert.ok(
    second.counters.secondLine < 80,
    `seek 后单帧 secondLine 调用=${second.counters.secondLine}，仍在重扫整部来源`,
  );
});

test("repeated paused-style renders reuse cached rows and stay window-bounded", () => {
  const accepted = acceptAll();
  let previous = null;
  for (let frame = 0; frame < 6; frame += 1) {
    const result = renderAt({ timeMs: 100000, accepted });
    assert.ok(
      result.counters.secondLine < 80,
      `第 ${frame + 1} 帧 secondLine 调用=${result.counters.secondLine}，窗口外仍在扫描`,
    );
    if (previous) {
      assert.deepEqual(JSON.parse(JSON.stringify(result.view.primaryCues.map((cue) => cue.text))), previous);
    }
    previous = JSON.parse(JSON.stringify(result.view.primaryCues.map((cue) => cue.text)));
  }
});

test("a newly accepted line is reflected on the next render with incremental window reads", () => {
  const accepted = new Map();
  const before = renderAt({ timeMs: 100000, accepted });
  assert.equal(before.view.primaryCues.length, 0);
  accepted.set("50", "新的译文");
  const after = renderAt({ timeMs: 100000, accepted });
  assert.equal(after.view.primaryCues[0].text, "新的译文");
  assert.ok(
    after.counters.secondLine < 80,
    `接受行变更后单帧 secondLine 调用=${after.counters.secondLine}，发生整部重扫`,
  );
});

test("ruby off keeps the second line and reads only the active cue", () => {
  const accepted = acceptAll();
  const result = renderAt({
    timeMs: 100000,
    accepted,
    settings: { ...baseSettings, aiJapaneseRuby: false },
  });
  assert.equal(result.view.primaryCues[0].text, "译50");
  assert.equal(result.counters.secondLine, 1, "关闭注音时不应扫描整部来源");
});

test("overlapping first-row cues still project by interval semantics", () => {
  const overlapping = [
    { startMs: 0, endMs: 10000, text: "Long." },
    { startMs: 9000, endMs: 9500, text: "Short." },
    { startMs: 11000, endMs: 12000, text: "After." },
  ];
  const nativeResolved = {
    firstTrack: { key: "en", language: "en" },
    secondTrack: null,
    second: { source: { kind: "native" } },
    aiSource: null,
    targetLanguage: "zh-Hans",
  };
  const middle = renderAt({
    timeMs: 9200,
    first: overlapping,
    source: [],
    resolved: nativeResolved,
    settings: { ...baseSettings, aiJapaneseRuby: false },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(middle.view.secondaryCues.map((cue) => cue.text))), ["Long.", "Short."]);
  const between = renderAt({
    timeMs: 10500,
    first: overlapping,
    source: [],
    resolved: nativeResolved,
    settings: { ...baseSettings, aiJapaneseRuby: false },
  });
  assert.equal(between.view.secondaryCues.length, 0);
  const later = renderAt({
    timeMs: 11500,
    first: overlapping,
    source: [],
    resolved: nativeResolved,
    settings: { ...baseSettings, aiJapaneseRuby: false },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(later.view.secondaryCues.map((cue) => cue.text))), ["After."]);
});

test("ruby lookahead keeps a still-active long cue when ends are not monotonic", () => {
  const overlapping = [
    { startMs: 0, endMs: 1000, text: "一。" },
    { startMs: 500, endMs: 5500, text: "二。" },
    { startMs: 1000, endMs: 1500, text: "三。" },
    { startMs: 1500, endMs: 2500, text: "四。" },
  ];
  const nativeResolved = {
    firstTrack: { key: "ja", language: "ja" },
    secondTrack: null,
    second: { source: { kind: "native" } },
    aiSource: null,
    targetLanguage: "zh-Hans",
  };
  const result = renderAt({ timeMs: 3000, first: overlapping, source: [], resolved: nativeResolved });
  assert.deepEqual(JSON.parse(JSON.stringify(result.view.secondaryCues.map((cue) => cue.text))), ["二。"]);
  const keys = result.annotation.rows.map((row) => row.key);
  assert.ok(keys.includes("first:ja:1"), `active long cue must be prepared: ${keys.join(",")}`);
});

test.each([false, true])("parsed fractional cues keep their inclusive end on cold, warm and seek frames (ruby: %s)", async (aiJapaneseRuby) => {
  const text = JSON.stringify([
    { startMs: 0.3, endMs: 1, text: "今" },
    { startMs: 2, endMs: 2.2, text: "後" },
  ]);
  const store = createSubtitleStore({ loadTrack: async () => ({ text, contentType: "application/json" }) });
  const first = await store.load({ key: "ja" });
  const resolved = { firstTrack: aiResolved.firstTrack, second: { source: { kind: "none" } }, targetLanguage: "en" };
  for (const [timeMs, active] of [[1, true], [1 + Number.EPSILON, false], [0.5, true], [1, true], [1 + Number.EPSILON, false]]) {
    const { view, annotation } = renderAt({ timeMs, first, source: [], resolved, settings: { ...baseSettings, aiJapaneseRuby } });
    assert.deepEqual(Array.from(view.secondaryCues, ({ text }) => text), active ? ["今"] : [], String(timeMs));
    if (active) assert.equal(view.secondaryCues[0], first[0], "the same loaded cue reaches the overlay");
    if (aiJapaneseRuby) {
      assert.deepEqual(Array.from(annotation.rows, ({ key, active }) => [key, active]),
        active ? [["first:ja:0", true], ["first:ja:1", false]] : [["first:ja:1", false]]);
    }
  }
});
