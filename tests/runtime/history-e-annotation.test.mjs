/**
 * [INPUT]: Real annotation contract/scheduler/rendering entries and repository module loader.
 * [OUTPUT]: D160–D162 deterministic occurrence, byte-budget and interval properties.
 * [POS]: History E runtime regressions; transport fixtures never implement selection or rendering.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";
import { annotationPrepare, annotationSender, createWorker, providerResponse, testProvider } from "./helpers/translationWorkerHarness.mjs";

const graph = await prepareModuleGraph({ modules: {
  contract: new URL("../../extension/src/background/japanese_annotation_contract.ts", import.meta.url),
  scheduler: new URL("../../extension/src/content/japaneseAnnotationScheduler.ts", import.meta.url),
  rendering: new URL("../../extension/src/content/playbackRendering.ts", import.meta.url),
} });
const plain = value => JSON.parse(JSON.stringify(value));
const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
const candidates = [
  { id: "living", reading: "せいぶつ", partOfSpeech: "名詞" },
  { id: "food", reading: "なまもの", partOfSpeech: "名詞" },
];
function row(id, prefix = "", after = "") {
  return { id, bodyVersion: `v-${id}`, body: `${prefix}生物${after}`, contextBefore: [id], contextAfter: [after],
    spans: [{ occurrenceId: `o-${id}`, start: prefix.length, end: prefix.length + 2, surface: "生物", candidates }] };
}

test("D160 2aaf48ca bb12d7f6 occurrence selections are permutation-equivariant and UTF16/version fenced", () => {
  const { contract } = graph.run().modules;
  for (const prefix of ["", "😀", "前😀"]) for (const selected of ["living", "food"]) {
    const rows = [row("a", prefix), row("b", prefix)];
    const replies = rows.map((r, i) => ({ id: r.id, bodyVersion: r.bodyVersion,
      selections: [{ occurrenceId: r.spans[0].occurrenceId, candidateId: i ? (selected === "food" ? "living" : "food") : selected }] }));
    for (const order of [replies, replies.toReversed()]) {
      const result = contract.validateCompletionResponse(JSON.stringify({ items: order }), rows);
      assert.equal(result.ok, true);
      assert.deepEqual(plain(result.items.map(x => x.id)), ["a", "b"]);
      for (let i = 0; i < rows.length; i++) {
        const [span] = contract.materializeSelections(rows[i], result.items[i].selections);
        assert.equal(span.start, prefix.length);
        assert.equal(span.end, prefix.length + 2);
        assert.equal(span.reading, candidates.find(c => c.id === replies[i].selections[0].candidateId).reading);
      }
    }
    for (const mutation of [
      { bodyVersion: "stale" },
      { selections: [{ occurrenceId: "o-b", candidateId: selected }] },
      { selections: [{ occurrenceId: "o-a", candidateId: "invented" }] },
      { selections: [replies[0].selections[0], replies[0].selections[0]] },
    ]) {
      const result = contract.validateCompletionResponse(JSON.stringify({ items: [{ ...replies[0], ...mutation }, replies[1]] }), rows);
      assert.equal(result.ok, true, "one malformed occurrence must not discard its independent neighbor");
      assert.deepEqual(plain(result.items.map(x => x.id)), ["b"]);
      assert.deepEqual(plain(result.rejected.map(x => x.id)), ["a"]);
    }
    const invalidSpan = { ...rows[0], spans: [{ ...rows[0].spans[0], start: 1, end: 2, surface: rows[0].body.slice(1, 2) }] };
    if (prefix.startsWith("😀")) {
      assert.equal(contract.validateCompletionResponse(JSON.stringify({ items: [replies[0]] }), [invalidSpan]).ok, false,
        "splitting a surrogate pair cannot create a valid reading anchor");
    }
  }
});

test("D160 2aaf48ca bb12d7f6 scheduler preserves duplicate-body context and rejects late body generations", async () => {
  const { scheduler: api } = graph.run().modules;
  for (const order of [[0, 1], [1, 0]]) {
    const requests = [], pending = new Map();
    const scheduler = api.createJapaneseAnnotationScheduler({
      onUpdate() {}, cancel: async () => ({ ok: true }),
      capacity: { acquire: async () => ({ release() {} }) },
      prepare: async request => {
        requests.push(request);
        const nonce = `n${requests.length}`;
        return { ok: true, requestCount: 0,
          items: request.items.map(x => ({ id: x.id, bodyVersion: x.bodyVersion, status: "pending", selections: [] })),
          dispatches: [{ nonce, cueIds: request.items.map(x => x.id), characters: 4 }] };
      },
      dispatch: ({ nonce }) => new Promise(resolve => pending.set(nonce, resolve)),
    });
    const base = { enabled: true, visible: true, identity: "netflix:42:ja", contextKey: "ctx", contextCount: 2 };
    const rows = ["研究", "食べる"].map((context, i) => ({ key: `row${i}`, body: "生物", bodyVersion: "old", contextBefore: [context], contextAfter: [] }));
    scheduler.update({ ...base, rows: order.map(i => rows[i]) });
    await flush();
    assert.equal(requests[0].items.length, 2);
    const reply = (request, version) => ({ ok: true, requestCount: 1, batchId: version,
      items: request.items.map(r => ({ id: r.id, bodyVersion: r.bodyVersion,
        selections: [{ start: 0, end: 2, surface: "生物", reading: r.contextBefore.at(-1) === "食べる" ? "なまもの" : "せいぶつ" }] })) });
    pending.get("n1")(reply(requests[0], "old"));
    await flush();
    for (let i = 0; i < rows.length; i++) {
      const cue = scheduler.decorate([{ text: "生物" }], () => `row${i}`)[0];
      assert.equal(cue.annotations[0].reading, i ? "なまもの" : "せいぶつ");
    }
    scheduler.update({ ...base, rows: [{ ...rows[0], bodyVersion: "middle", contextBefore: ["別"] }] });
    await flush();
    scheduler.update({ ...base, rows: [{ ...rows[0], bodyVersion: "new", contextBefore: ["再試行", "食べる"] }] });
    pending.get("n2")(reply(requests[1], "middle"));
    await flush();
    assert.equal(scheduler.decorate([{ text: "生物" }], () => "row0")[0].annotations, undefined);
    await flush();
    pending.get("n3")(reply(requests[2], "new"));
    await flush();
    assert.equal(scheduler.decorate([{ text: "生物" }], () => "row0")[0].annotations[0].reading, "なまもの");
    assert.equal(scheduler.requestFor("row0").batchId, "new");
    scheduler.clear();
  }
});

test("D161 0c1eec35 6e2f549d exact serialized UTF8 envelope partitions rows at B-1/B/B+1", () => {
  const { contract } = graph.run().modules;
  for (const apiKind of ["chat_completions", "responses"]) for (const prefix of ["", "😀前"]) {
    const one = row("one", prefix);
    const args = { apiKind, model: "org/日本😀", contextBefore: ["共通"], contextAfter: ["後"], parameters: { temperature: 0.3 } };
    const body = contract.buildAnnotationRequestBody({ ...args, rows: [one] });
    const bytes = Buffer.byteLength(body, "utf8");
    const parsed = JSON.parse(body);
    assert.equal(parsed.model, args.model);
    const payload = JSON.parse(apiKind === "responses" ? parsed.input : parsed.messages.find(x => x.role === "user").content);
    assert.deepEqual(payload.items[0].contextBefore, one.contextBefore, "per-cue context wins over shared context");
    assert.equal("stream" in parsed, false);
    for (const limit of [bytes - 1, bytes, bytes + 1]) {
      const result = contract.splitRows([one], args.contextBefore, args.contextAfter, { ...args, maxBytes: limit });
      assert.deepEqual(plain(result.oversized), limit < bytes ? [one.id] : []);
      assert.deepEqual(plain(result.chunks.flat().map(x => x.id)), limit < bytes ? [] : [one.id]);
    }
    const rows = [row("a", prefix), row("too-large", "漢".repeat(8000)), row("b", prefix)];
    const limit = Math.max(...[rows[0], rows[2]].map(r => Buffer.byteLength(contract.buildAnnotationRequestBody({ ...args, rows: [r] }), "utf8")));
    const result = contract.splitRows(rows, args.contextBefore, args.contextAfter, { ...args, maxBytes: limit });
    assert.deepEqual(plain(result.oversized), ["too-large"]);
    assert.deepEqual(plain(result.chunks.flat().map(x => x.id)), ["a", "b"]);
    result.chunks.forEach((chunk, i) => {
      const measured = Buffer.byteLength(contract.buildAnnotationRequestBody({ ...args, rows: chunk }), "utf8");
      assert.equal(result.sizes[i], measured);
      assert.ok(measured <= limit);
    });
  }
});

test("D161 0c1eec35 6e2f549d real provider transport preserves prepared per-cue context and rejects a changed dispatch snapshot", async () => {
  for (const apiKind of ["chat_completions", "responses"]) {
    const provider = { ...testProvider, apiKind, endpoint: `https://provider.example/v1/${apiKind === "responses" ? "responses" : "chat/completions"}` };
    const wires = [];
    const worker = createWorker(async (url, options) => {
      const request = JSON.parse(options.body);
      const payload = JSON.parse(request.input ?? request.messages.at(-1).content);
      wires.push({ url, request, payload });
      const result = JSON.stringify({ items: payload.items.map(({ id, bodyVersion, spans }) => {
        const [span] = spans;
        return { id, bodyVersion, selections: [{ occurrenceId: span.occurrenceId, candidateId: span.candidates[0].id }] };
      }) });
      return apiKind === "responses" ? Response.json({ output_text: result }) : providerResponse(result);
    }, { enabled: true, aiJapaneseRuby: true, providers: [provider], aiProviderId: provider.id });
    const sender = annotationSender(6300 + Number(apiKind === "responses"));
    const items = [{ id: "a", bodyVersion: "alpha", body: "😀生物", contextBefore: ["化学の講義"], contextAfter: ["顕微鏡"] },
      { id: "b", bodyVersion: "beta", body: "生物", contextBefore: ["市場"], contextAfter: ["食べる"] }];
    const prepare = () => worker(annotationPrepare({ items, contextCount: 2 }), sender);
    const original = await prepare();
    assert.equal(original.dispatches.length, 1);
    const dispatch = (nonce) => worker({ type: "BILAYER_DISPATCH_JA_ANNOTATION", contextKey: "netflix:42", nonce }, sender);
    worker.fireStorageChanged("providers", [{ ...provider, endpoint: provider.endpoint.replace("provider.example", "rotated.example"), model: "rotated-model" }]);
    const stale = await dispatch(original.dispatches[0].nonce);
    assert.equal(stale.ok, false);
    assert.equal(stale.requestCount, 0);
    assert.deepEqual(wires, []);
    const current = await prepare();
    assert.equal(current.dispatches.length, 1);
    const result = await dispatch(current.dispatches[0].nonce);
    assert.equal(result.ok, true);
    assert.equal(wires.length, 1);
    const [{ request, url, payload }] = wires;
    assert.equal(url, provider.endpoint.replace("provider.example", "rotated.example"));
    assert.equal(request.model, "rotated-model");
    assert.equal("input" in request, apiKind === "responses");
    assert.equal("messages" in request, apiKind === "chat_completions");
    for (const expected of items) {
      const actual = payload.items.find(({ id }) => id === expected.id);
      for (const key of ["bodyVersion", "body", "contextBefore", "contextAfter"]) assert.deepEqual(actual[key], expected[key]);
    }
  }
});

test("D162 3c3d1e3b interval oracle retains active long cues and rate-monotone annotation lookahead", () => {
  const { rendering } = graph.run().modules;
  for (const ends of [[8000, 2500, 6000], [1000, 8000, 2500], [0, 2000, 2000]]) {
    const timeline = ends.map((endMs, i) => ({ startMs: i * 1000, endMs: Math.max(i * 1000, endMs), text: `日本${i}` }));
    const settings = { aiJapaneseRuby: true, aiContextCount: 0 };
    const session = { mediaId: "netflix:42", contextKey: "ctx", subtitlesVisible: true, translationOnly: false, firstSubtitleOnTop: true };
    const resolved = { firstTrack: { key: "ja", language: "ja" }, secondTrack: null,
      second: { source: { kind: "none" } }, aiSource: null, targetLanguage: "en" };
    const times = [...new Set(timeline.flatMap(c => [c.startMs - 1, c.startMs, c.startMs + 1, c.endMs - 1, c.endMs, c.endMs + 1]))].filter(t => t >= 0);
    for (const timeMs of times) {
      let previous = [];
      for (const rate of [0.5, 1, 2, 4]) {
        let view, input;
        rendering.renderPlayback({ settings, session, resolved, timelines: { first: timeline, second: [], source: [], placeholder: [] },
          timeMs, rate, active: true, epoch: 1, translation: {},
          annotation: { update: value => { input = value; }, decorate: cues => cues, requestFor: () => null },
          overlay: { render: value => { view = value; } } });
        const active = timeline.filter(c => c.startMs <= timeMs && c.endMs >= timeMs).map(c => c.text);
        assert.deepEqual(plain(view.primaryCues.map(c => c.text)), active, JSON.stringify({ ends, timeMs, rate }));
        const keys = input.rows.map(r => r.key);
        assert.deepEqual(plain(input.rows.filter((row) => row.active).map((row) => row.body)), active);
        for (let i = 0; i < timeline.length; i++) if (active.includes(timeline[i].text)) assert.ok(keys.includes(`first:ja:${i}`));
        assert.ok(previous.every(key => keys.includes(key)), "increasing rate cannot shrink the annotation window");
        previous = keys;
      }
    }
  }
});

test("D162 3c3d1e3b lookahead waits for a batch, active work starts immediately and clear fences queued results", async () => {
  for (const size of [1, 3, 4, 5]) {
    const timers = new Map();
    const prepared = [];
    const canceled = [];
    let nextTimer = 0;
    const deferred = Promise.withResolvers();
    const { scheduler: api } = graph.run({ setTimeout(action) { timers.set(++nextTimer, action); return nextTimer; },
      clearTimeout(id) { timers.delete(id); } }).modules;
    const scheduler = api.createJapaneseAnnotationScheduler({ capacity: { acquire: async () => ({ release() {} }) },
      prepare(request) { prepared.push(request); return deferred.promise; },
      dispatch() { assert.fail("late preparation must not dispatch after clear"); },
      cancel({ nonce }) { canceled.push(nonce); },
    });
    const batch = Array.from({ length: size }, (_, index) => ({ key: `key-${index}`, body: `日本語${index}`, active: false }));
    const input = { enabled: true, identity: "netflix:42:ja", contextKey: "netflix:42", rows: batch };
    scheduler.update(input);
    await flush();
    if (size < 4) {
      assert.deepEqual(prepared, []);
      scheduler.update({ ...input, rows: [{ ...batch[0], active: true }, ...batch.slice(1)] });
      await flush();
    }
    assert.equal(prepared.length, 1);
    assert.equal(prepared[0].items.length, size);
    scheduler.clear();
    deferred.resolve({ ok: true, items: prepared[0].items.map(({ id, bodyVersion }) => ({ id, bodyVersion, status: "pending", selections: [] })),
      dispatches: [{ nonce: `late-${size}`, cueIds: prepared[0].items.map(({ id }) => id), characters: size * 4 }] });
    await flush();
    assert.equal(timers.size, 0);
    assert.deepEqual(canceled, [`late-${size}`]);
    assert.equal(scheduler.status().pending, 0);
  }
});
