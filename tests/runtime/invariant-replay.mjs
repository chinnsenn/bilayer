// [INPUT]: 真实字幕加载与渲染、SSE 执行器、设置 UI 和缓存事务。
// [OUTPUT]: 提供原五项见证与独立判据、成功对照和当前实际结果。
// [POS]: invariant 默认回归测试与独立 CLI 共用的生产路径重放。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
import { createIndexedDBHarness, IDBKeyRange } from "./helpers/indexeddb-harness.mjs";
import { auditIdentityKey, auditMediaId, cacheCue, loadCacheStore } from "./invariant-cache-port.mjs";
import { replayImport } from "./invariant-import-port.mjs";

const ext = (path) => new URL(`../../extension/src/${path}`, import.meta.url);
const plain = (value) => structuredClone(value);
const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function draw(rendering, first, timeMs, track = { key: "native", language: "en" }, ruby = false) {
  let view, rows;
  rendering.renderPlayback({
    settings: { aiJapaneseRuby: ruby, aiContextCount: 0 },
    session: { mediaId: auditMediaId, contextKey: "video", subtitlesVisible: true, firstSubtitleOnTop: true },
    resolved: { firstTrack: track, second: { source: { kind: "none" } }, targetLanguage: "en" },
    timelines: { first, second: [], source: [], placeholder: [] }, active: true, epoch: 1, timeMs,
    annotation: { update: (input) => { rows = plain(input.rows); }, decorate: (cues) => cues, requestFor: () => null },
    overlay: { render: (input) => { view = input; } },
  });
  return { drawn: Array.from(view.primaryCues, ({ text }) => text),
    annotation: Array.from(rows, ({ body, active }) => ({ body, active })) };
}

async function B01() {
  const { modules: { bilibili, rendering, store, index } } = await loadModuleGraph({ modules: {
    bilibili: ext("content/bilibiliTracks.ts"), rendering: ext("content/playbackRendering.ts"),
    store: ext("content/subtitleStore.ts"), index: ext("content/subtitleTimelineIndex.ts"),
  } });
  // Preserve the original two human cues and their reversed-order control.
  const body = [{ from: 2, to: 3, content: "later" }, { from: 0, to: 1, content: "now" }];
  const track = { key: "bilibili:11:en:1", language: "en", origin: "human" };
  async function observe(input, timeMs, nested = false) {
    const rawInput = JSON.stringify(nested ? { data: { body: input } } : { body: input });
    const expected = input.filter(({ from, to, content }) => Number.isFinite(Number(from)) && Number(from) >= 0
      && Number.isFinite(Number(to)) && Number(to) > Number(from) && typeof content === "string" && content.trim())
      .map(({ from, to, content }) => ({ startMs: Math.round(Number(from) * 1000), endMs: Math.round(Number(to) * 1000), text: content.trim() }))
      .sort((a, b) => a.startMs - b.startMs);
    const source = bilibili.parseBilibiliCues(rawInput);
    const { load } = store.createSubtitleStore({ getSubtitleCues: async () => bilibili.normalizeCuesForTrack(source, track) });
    const timeline = await load(track);
    assert.equal(index.isStableTimeline(timeline), true);
    assert.deepEqual(plain(timeline), expected, "human sorting must preserve every boundary and equal-start order");
    const oracle = expected.filter(({ startMs, endMs }) => startMs <= timeMs && timeMs <= endMs).map(({ text }) => text);
    const actual = draw(rendering, timeline, timeMs, track);
    assert.deepEqual(actual.drawn, oracle);
    return { rawInput, timeMs, starts: Array.from(timeline, ({ startMs }) => startMs), oracle, ...actual };
  }
  const observations = [await observe(body, 500), await observe([...body].reverse(), 500)];
  const boundaries = [];
  for (const length of [1, 2, 31, 32, 33, 65]) {
    const cues = Array.from({ length }, (_, i) => ({ from: Math.floor(i / 2), to: Math.floor(i / 2) + (i % 3 ? 1 : 4), content: `cue${i}` })).reverse();
    for (const timeMs of [-1, 0, 1000, 1500, 4000, 40000]) boundaries.push(await observe(cues, timeMs, length % 2 === 1));
  }
  return { predicate: "all active human cues reach overlay regardless of reply order", timeMs: 500, observations,
    boundaries, violated: [...observations, ...boundaries].some(({ oracle, drawn }) => !equal(oracle, drawn)) };
}

async function B02() {
  const original = await replayImport({ aiProviderId: "b", enabled: false });
  const boundaries = [];
  for (const settings of [{ aiProviderId: "missing", enabled: false }, { aiProviderId: "", enabled: false },
    { enabled: false }, { aiProviderId: "b" }, { aiProviderId: "missing" }, { aiProviderId: "" }]) {
    boundaries.push(await replayImport(settings));
  }
  const serviceSelection = await replayImport({ aiProviderId: "b" }, { selection: true });
  return { predicate: "failed confirmed import preserves persistent settings, UI and retry intent", ...original,
    boundaries, serviceSelection, violated: [original, ...boundaries, serviceSelection].some(({ violated }) => violated) };
}

function byteStream(chunks) {
  return new ReadableStream({ start(controller) {
    for (const chunk of chunks) controller.enqueue(chunk);
    controller.close();
  } });
}

async function executePrefix(chunks) {
  const { modules: { executor, commit, cache } } = await loadModuleGraph({ modules: {
    executor: ext("background/translation_block_executor.ts"), commit: ext("background/translation_cache_commit.ts"),
    cache: ext("background/translation_cache_store.ts"),
  }, globals: { indexedDB: createIndexedDBHarness().indexedDB, IDBKeyRange } });
  const provider = { id: "fixture", name: "Fixture", model: "m", apiKind: "chat_completions", streamMode: "always",
    endpoint: "https://fixture.invalid/v1/chat/completions", credential: "synthetic-secret",
    modelParameters: { temperature: null, top_p: null, max_tokens: null } };
  const input = { type: "block.open", contextKey: "ctx", generation: 1, planRevision: 1, blockId: "prefix",
    mediaId: auditMediaId, sourceTrackKey: "en", sourceVersion: "a".repeat(64), sourceLanguage: "en", targetLanguage: "fr",
    identity: { providerId: provider.id, model: provider.model, modelParametersKey: "{}" },
    items: [{ id: "0", text: "hello" }, { id: "1", text: "later" }], expectedIds: ["0", "1"], contextBefore: [] };
  const listeners = new Set(), disconnects = new Set(), messages = [], records = [];
  const port = { postMessage: (message) => messages.push(plain(message)), disconnect() {},
    onMessage: { addListener: (listener) => listeners.add(listener), removeListener: (listener) => listeners.delete(listener) },
    onDisconnect: { addListener: (listener) => disconnects.add(listener), removeListener: (listener) => disconnects.delete(listener) } };
  let requests = 0;
  const block = executor.createTranslationBlockExecutor({
    readSettings: async () => ({ provider, aiStyleGuide: "", aiContextCount: 0 }),
    resolveContext: async () => ({ mediaId: input.mediaId, sourceTrackKey: input.sourceTrackKey, sourceVersion: input.sourceVersion, subtitleRange: null }),
    transport: { async request(_url, _method, _snapshot, options) {
      requests++;
      await options.beforeDispatch?.();
      options.onDispatch();
      return new Response(byteStream(chunks), { headers: { "Content-Type": "text/event-stream" } });
    } },
    cache: commit.createTranslationCacheCommit({ settings: { mode: "local", retentionDays: 0, maxBytes: 0 } }),
    records: { start: async () => ({ id: 1, generation: 0, capturesRaw: () => false }), finish: async (_handle, record) => records.push(plain(record)) },
    clock: { now: () => 123000, setTimeout, clearTimeout },
  });
  const done = block.runBlockPort(port);
  for (const listener of listeners) listener(input);
  await done;
  assert.equal(requests, 1, `decoding failure must not invoke a repair/fallback: ${JSON.stringify(messages)}`);
  assert.equal(records.length, 1);
  const accepted = messages.filter(({ type }) => type === "block.accepted").map(({ id, text }) => ({ id, text }));
  const terminal = messages.at(-1);
  const persisted = plain(await cache.readCues(commit.translationIdentityKey(records[0].identity), { mode: "local", retentionDays: 0 }));
  assert.deepEqual(accepted, [{ id: "0", text: "bonjour" }]);
  assert.deepEqual(persisted, accepted);
  assert.equal(terminal.type, "block.failed");
  assert.equal(terminal.reason, "decode_failed");
  assert.deepEqual(terminal.missingIds, ["1"]);
  assert.equal(listeners.size, 0);
  assert.equal(disconnects.size, 0);
  return { chunkBytes: chunks.map(({ length }) => length), accepted, persisted, terminal };
}

async function B03() {
  const { modules: { sse } } = await loadModuleGraph({ modules: { sse: ext("background/provider_sse.ts") } });
  const encoder = new TextEncoder();
  // The original byte sequence is unchanged: one complete delta, followed by FF.
  const good = encoder.encode('data: {"choices":[{"delta":{"content":"0\\tbonjour\\n"}}]}\n\n');
  const bad = Uint8Array.of(0xff), bytes = Uint8Array.from([...good, ...bad]);
  const expected = [{ kind: "delta", text: "0\tbonjour\n" }, { kind: "failed", reason: "decode_failed" }];
  async function observe(chunks, oracle, api = "chat_completions") {
    const events = [];
    for await (const event of sse.readStreamEvents(byteStream(chunks), api, new AbortController().signal)) events.push(plain(event));
    assert.deepEqual(events, oracle, "valid frames and the real terminal reason must be chunk-independent");
    return { chunkBytes: chunks.map(({ length }) => length), oracle, events };
  }
  const observations = [await observe([good, bad], expected), await observe([bytes], expected)];
  const control = await observe([good], [expected[0], { kind: "failed", reason: "unexpected_eof" }]);
  const boundaries = [];
  for (let split = 1; split < bytes.length; split++) boundaries.push(await observe([bytes.subarray(0, split), bytes.subarray(split)], expected));
  boundaries.push(await observe(Array.from(bytes, (byte) => Uint8Array.of(byte)), expected));
  for (const api of ["chat_completions", "responses"]) for (const ending of ["\n", "\r\n", "\r"]) {
    const payload = api === "responses" ? { type: "response.output_text.delta", delta: "0\t界\n" }
      : { choices: [{ delta: { content: "0\t界\n" } }] };
    const prefix = encoder.encode(`\uFEFF:before${ending}data: ${JSON.stringify(payload)}${ending}${ending}:after${ending}`);
    // A complete multibyte prefix and comments, then an incomplete UTF-8 sequence.
    const malformed = Uint8Array.from([...prefix, 0xe2, 0x82]);
    const oracle = [{ kind: "activity" }, { kind: "delta", text: "0\t界\n" }, { kind: "activity" }, { kind: "failed", reason: "decode_failed" }];
    boundaries.push(await observe([malformed], oracle, api));
    boundaries.push(await observe(Array.from(malformed, (byte) => Uint8Array.of(byte)), oracle, api));
    const invalid = Uint8Array.from([...prefix, 0xff, ...good]);
    boundaries.push(await observe([invalid], oracle, api));
    boundaries.push(await observe(Array.from(invalid, (byte) => Uint8Array.of(byte)), oracle, api));
  }
  const done = encoder.encode("data: [DONE]\n\n");
  boundaries.push(await observe([Uint8Array.from([...good, ...done, 0xff])], [expected[0], { kind: "completed" }]));
  const production = [await executePrefix([good, bad]), await executePrefix([bytes])];
  return { predicate: "valid prefix frames and committed cue survive the later decoding error for any chunking",
    rawBytes: Array.from(bytes), observations, control, boundaries, production,
    violated: [...observations, ...boundaries].some(({ oracle, events }) => !equal(oracle, events)) || !equal(production[0].persisted, production[1].persisted) };
}

async function B04() {
  async function observe(mode, scope) {
    const harness = createIndexedDBHarness();
    let inject = false, failureHits = 0;
    const indexedDB = { open(...args) {
      const request = harness.indexedDB.open(...args);
      return new Proxy(request, { get(target, key) {
        if (key !== "result" || !target.result) return target[key];
        return new Proxy(target.result, { get(connection, field) {
          if (field !== "transaction") return connection[field];
          return (names, access) => {
            const tx = connection.transaction(names, access);
            if (inject && Array.isArray(names) && names.includes("cacheSources") && access === "readwrite") {
              const objectStore = tx.objectStore;
              tx.objectStore = (name) => {
                const store = objectStore(name);
                if (name === "meta") {
                  const put = store.put;
                  store.put = (row) => { const result = put(row); failureHits++; tx.abort(); return result; };
                }
                return store;
              };
            }
            return tx;
          };
        } });
      } });
    } };
    const store = await loadCacheStore(indexedDB);
    const settings = { mode, retentionDays: 0, maxBytes: 0 };
    const otherMediaId = "netflix:43", otherKey = "other-key";
    const generationBefore = plain(await store.generation(auditMediaId));
    const otherGeneration = plain(await store.generation(otherMediaId));
    assert.equal((await store.commitCue(cacheCue(generationBefore, "current subtitle"), settings)).ok, true);
    const other = cacheCue(otherGeneration, "other subtitle");
    other.row.identity.mediaId = otherMediaId;
    other.row.identityKey = otherKey;
    assert.equal((await store.commitCue(other, settings)).ok, true);
    const read = async (key) => Array.from(await store.readCues(key, settings), ({ text }) => text);
    const before = await read(auditIdentityKey), otherBefore = await read(otherKey);
    assert.deepEqual(before, ["current subtitle"]);
    const target = scope === "all" ? undefined : scope === "episode" ? auditMediaId : otherMediaId;
    inject = true;
    let failure = null;
    try { await store.clear(target); } catch (error) { failure = String(error); }
    inject = false;
    assert.equal(failureHits, 1, "abort must be injected at the actual generation write");
    assert.notEqual(failure, null, "the production clear must report failure");
    const after = await read(auditIdentityKey), otherAfter = await read(otherKey);
    const generationAfter = plain(await store.generation(auditMediaId));
    assert.deepEqual(after, before);
    assert.deepEqual(otherAfter, otherBefore);
    assert.deepEqual(generationAfter, generationBefore);
    assert.deepEqual(plain(await store.generation(otherMediaId)), otherGeneration);
    assert.equal((await store.commitCue({ ...cacheCue(generationBefore, "retry"), replaceExisting: true }, settings)).ok, true);
    const cleared = plain(await store.clear(target));
    assert.equal(cleared.ok, true);
    const control = { cleared, after: await read(auditIdentityKey), otherAfter: await read(otherKey),
      generation: plain(await store.generation(auditMediaId)) };
    assert.deepEqual(control.after, scope === "other" ? ["retry"] : []);
    assert.deepEqual(control.otherAfter, scope === "episode" ? otherBefore : []);
    assert.deepEqual(control.generation, { global: generationBefore.global + Number(scope === "all"), episode: generationBefore.episode + Number(scope === "episode") });
    const oldCommit = await store.commitCue({ ...cacheCue(generationBefore, "old lease"), replaceExisting: true }, settings);
    assert.equal(oldCommit.ok, scope === "other");
    if (!oldCommit.ok) assert.equal(oldCommit.reason, "stale_generation");
    return { mode, scope, failure, failureHits, before, after, otherBefore, otherAfter, generationBefore, generationAfter, control,
      violated: !equal(before, after) || !equal(otherBefore, otherAfter) || !equal(generationBefore, generationAfter) };
  }
  const original = await observe("session", "episode");
  const boundaries = [];
  for (const mode of ["local", "session"]) for (const scope of ["all", "episode", "other"]) {
    if (mode !== "session" || scope !== "episode") boundaries.push(await observe(mode, scope));
  }
  return { predicate: "aborted cache clear preserves session and persistent rows and generations", ...original, boundaries,
    violated: [original, ...boundaries].some(({ violated }) => violated) };
}

async function B05() {
  const { modules: { rendering, store, index } } = await loadModuleGraph({ modules: {
    rendering: ext("content/playbackRendering.ts"), store: ext("content/subtitleStore.ts"), index: ext("content/subtitleTimelineIndex.ts"),
  } });
  async function observe(startMs, endMs, history) {
    const rawInput = JSON.stringify([{ startMs, endMs, text: "current" }]);
    const track = { key: "fractional", language: "ja" };
    const { load } = store.createSubtitleStore({ loadTrack: async () => ({ text: rawInput, contentType: "application/json" }) });
    const timeline = await load(track);
    assert.equal(index.isStableTimeline(timeline), true);
    assert.deepEqual(plain(timeline), [{ startMs, endMs, text: "current" }]);
    const frames = [];
    for (const timeMs of history) {
      const oracle = startMs <= timeMs && timeMs <= endMs ? ["current"] : [];
      const actual = draw(rendering, timeline, timeMs, track, true);
      const cold = draw(rendering, index.snapshotTimeline(timeline), timeMs, track, true);
      assert.deepEqual(actual.drawn, oracle);
      assert.deepEqual(cold.drawn, oracle);
      const expectedRows = endMs >= timeMs && startMs <= timeMs + 60000 ? [{ body: "current", active: oracle.length > 0 }] : [];
      assert.deepEqual(actual.annotation, expectedRows);
      assert.deepEqual(cold.annotation, expectedRows);
      frames.push({ timeMs, oracle, ...actual, cold });
    }
    const original = frames.find(({ timeMs }) => timeMs === endMs);
    return { rawInput, startMs, endMs, timeMs: endMs, singleCueFloor: endMs - (endMs - startMs), ...original, frames };
  }
  const observations = [await observe(0.25, 1, [1]), await observe(0.3, 1, [1])];
  const boundaries = [];
  for (const [start, end] of [[0.1, 0.3], [0.2, 1], [0.3, 1], [999.3, 1000],
    [2 ** 40 + 0.3, 2 ** 40 + 1], [-(2 ** 40) + 0.3, -(2 ** 40) + 1], [Number.MIN_VALUE, 8 * Number.MIN_VALUE]]) {
    const next = end + Math.max(Number.MIN_VALUE, Math.abs(end) * Number.EPSILON);
    boundaries.push(await observe(start, end, [start, end, next, end, start]));
  }
  return { predicate: "a parsed fractional cue is drawn and annotated at its exact inclusive end on cold and warm paths",
    observations, boundaries, violated: [...observations, ...boundaries].some(({ frames }) => frames.some(({ oracle, drawn }) => !equal(oracle, drawn))) };
}

export const replays = { B01, B02, B03, B04, B05 };

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const selection = process.argv.slice(2);
  for (const id of selection.length ? selection : Object.keys(replays)) {
    assert.ok(Object.hasOwn(replays, id), `unknown witness ${id}`);
    const result = await replays[id]();
    assert.equal(result.violated, false, `${id} remains a counterexample`);
    console.log(JSON.stringify({ id, ...result }));
  }
}
