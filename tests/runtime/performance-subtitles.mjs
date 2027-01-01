import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { isAbsolute, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const baseline = execFileSync("git", ["rev-parse", "61cfe9a^{commit}"], { cwd: root, encoding: "utf8" }).trim();
const gitRead = (path) => execFileSync("git", ["show", `${baseline}:${path}`], { cwd: root, encoding: "utf8" });
const fixture = JSON.parse(gitRead("cases/youtube/captions.json"));
const bilibili = gitRead("cases/bilibili/subtitle-body.json");
const completionFixture = JSON.parse(gitRead("cases/model-benchmark/fixtures.json")).cases[0];
const content = (file) => new URL(`../../extension/src/content/${file}.ts`, import.meta.url);
const modules = Object.fromEntries([
  "subtitleStore", "subtitleParser", "youtubeTracks", "subtitleLoading", "playbackRendering", "playbackState",
  "playbackSession", "playbackTranslation", "playbackView", "promptArbiter", "translation_prefetch_scheduler", "translation_dispatch_capacity", "bilibiliTracks",
].map((file) => [file, content(file)]));
modules.defaults = new URL("../../extension/src/settingsDefaults.ts", import.meta.url);
modules.source = new URL("../../extension/src/subtitleSourcePolicy.ts", import.meta.url);
modules.executor = new URL("../../extension/src/background/translation_block_executor.ts", import.meta.url);

const baseOnly = process.argv.includes("--baseline-only");
const verifyOnly = process.argv.includes("--verify-only");
const integrated = process.argv.includes("--integrated");
const rounds = Number(process.env.PERF_ROUNDS ?? 25);
const match = process.env.PERF_MATCH ? new RegExp(process.env.PERF_MATCH) : null;
assert.ok(Number.isInteger(rounds) && rounds >= 2);
let block = 0;
const offline = {
  crypto: { subtle: globalThis.crypto.subtle, randomUUID: () => String(++block).padStart(36, "0") },
  fetch: () => { throw new Error("Network is unavailable in the subtitle benchmark"); },
};
// Read Git objects through the bundler. The default candidate isolates this thread in the shared worktree.
const changed = new Set([
  "bilibiliTracks", "japaneseAnnotationScheduler", "nativeSubtitleVisibility", "playbackRendering", "playbackTranslation",
  "playbackView", "promptArbiter", "subtitleParser", "subtitleTimelineIndex",
  "subtitleLoading", "subtitleStore", "translation_dispatch_capacity", "translation_prefetch_scheduler", "youtubeTracks",
].map((name) => `extension/src/content/${name}.ts`));
changed.add("extension/src/background/translation_block_executor.ts");
changed.add("extension/src/content/types.ts");
const blobs = new Map();
function snapshot(candidate) {
  return {
    name: candidate ? "bilayer-scoped-candidate" : "bilayer-read-only-baseline",
    enforce: "pre",
    load(id) {
      if (!isAbsolute(id)) return null;
      const path = relative(root, id);
      if (!/^(extension|ui)\//.test(path) || (candidate && changed.has(path))) return null;
      if (!blobs.has(path)) blobs.set(path, gitRead(path));
      return blobs.get(path);
    },
  };
}
const left = (await prepareModuleGraph({ modules, plugins: [snapshot(false)] })).run(offline).modules;
const right = baseOnly ? null : (await prepareModuleGraph({ modules, plugins: integrated ? [] : [snapshot(true)] })).run(offline).modules;

const normal = (size) => Array.from({ length: size }, (_, i) => ({
  startMs: i * 1700, endMs: i * 1700 + 1520 + (i % 7 === 0 ? 290 : 0),
  text: `${["We should leave.", "明日また会いましょう。", "Wait, what?", "雨が止んだ。"][i % 4]} ${i}`,
}));
const asJson = (cues) => ({ contentType: "application/json", text: JSON.stringify({ cues }) });
const vttTime = (ms) => new Date(ms).toISOString().slice(11, 23);
const asVtt = (cues) => ({ contentType: "text/vtt", text: "WEBVTT\n\n" + cues.map(({ startMs, endMs, text }) =>
  `${vttTime(startMs)} --> ${vttTime(endMs)} align:start\n${text}`).join("\n\n") });
const cueTrack = (size, mode) => {
  const cues = normal(size);
  if (mode === "overlap") cues[0].endMs = size * 1700;
  if (mode === "unordered") {
    for (let i = 0; i + 4 < cues.length; i += 7) [cues[i], cues[i + 4]] = [cues[i + 4], cues[i]];
  }
  return cues;
};
const ytTrack = { key: "yt:ja", type: "manual" };
const noAsr = new Set();
const normalizeYT = (m, body, track = ytTrack) => m.youtubeTracks.normalizeYouTubeCueResponse(body, track, noAsr);
const json3 = (size, missing, shuffled = false) => ({ contentType: "application/json", text: JSON.stringify({
  events: normal(size).map(({ startMs, text }, i) => ({
    tStartMs: shuffled && i % 7 === 0 ? startMs + 5800 : startMs,
    ...(missing ? {} : { dDurationMs: 1460 }), wWinId: shuffled ? i % 3 : 0, segs: [{ utf8: text }],
  })),
}) });
const native = (key, language = "en") => ({ key, language, format: "text", origin: "human", type: "manual" });
const firstTrack = native("track-1");
const secondTrack = native("track-2", "ja");
const identity = { providerId: "offline", model: "local-fixture", modelParametersKey: "{}" };
const context = {
  contextKey: "perf:track", identity, mediaId: "perf", sourceTrackKey: "track-1", sourceVersion: "a".repeat(64),
  sourceLanguage: "en", targetLanguage: "ja",
};
const plain = structuredClone;
const flush = () => new Promise((resolve) => setImmediate(resolve));
const slot = () => {
  const listeners = new Set();
  return { addListener: (fn) => listeners.add(fn), removeListener: (fn) => listeners.delete(fn),
    emit: (value) => { for (const fn of listeners) fn(value); } };
};
function localPorts(record) {
  const ports = [];
  return { ports, open() {
    const port = { onMessage: slot(), onDisconnect: slot(), postMessage(message) {
      if (message.type === "block.open") port.message = message;
      record?.(message);
    }, disconnect() { port.closed = true; } };
    ports.push(port);
    return port;
  } };
}

function playback(m, body, { ai = false, cached = [], record, liveView = false, loadTrack, readCache } = {}) {
  const settings = { ...m.defaults.DEFAULT_SETTINGS, myLanguage: "ja", aiSource: { kind: "first" },
    aiJapaneseRuby: false, aiWaitForFirstSubtitle: false, secondSubtitle: ai ? { kind: "ai" } : { kind: "auto" },
    guidance: { aiCostAcknowledged: true } };
  const state = m.playbackState.createPlaybackState(settings);
  const initial = { mediaId: "perf", contextKey: "perf:track" };
  state.session = m.playbackSession.createPlaybackSession(initial, settings);
  state.tracks = [firstTrack, secondTrack];
  state.video = { currentTime: 0, playbackRate: 1 };
  state.readiness.configured = ai;
  state.readiness.cacheIdentity = identity;
  state.disposal.initialized = true;
  state.disposal.permissionGranted = true;
  let latest;
  let cacheRead;
  const ready = new Promise((resolve) => { cacheRead = resolve; });
  const ports = localPorts(record);
  const resolution = () => m.source.resolveSubtitles(settings, state.session, state.tracks, ai);
  const viewPort = {
    active: () => true, resolution, controls() {}, dismissPrompt() {},
    render() {
      m.playbackRendering.renderPlayback({ settings, session: state.session, resolved: resolution(),
        translation: translation.render, annotation: translation.annotation, timelines: state.timelines,
        timeMs: state.video.currentTime * 1000, active: true, rate: 1, epoch: state.generations.subtitleEpoch,
        overlay: { render(value) { latest = value; } } });
    },
  };
  const adapter = { siteId: "youtube", setNativeSubtitlesHidden() {}, loadTrack: loadTrack ?? (async () => body),
    ...(body.youtube && { normalizeSubtitleResponse: normalizeYT.bind(null, m) }),
    ...(body.bilibili && { normalizeSubtitleResponse: (response, track) =>
      m.bilibiliTracks.normalizeCuesForTrack(m.bilibiliTracks.parseBilibiliCues(response.text), track) }) };
  const store = m.subtitleStore.createSubtitleStore(adapter);
  const controls = { status: "mounted", update() {} };
  const arbiter = m.promptArbiter.createPromptArbiter({
    prompts: controls, isActive: () => true, isDisposed: () => state.disposal.disposed,
    hasSession: () => Boolean(state.session), text: (key) => key, onTracksNoticeExpired() {},
  });
  const view = liveView ? m.playbackView.createPlaybackView({ state, adapter, prompts: controls, arbiter,
    overlay: { render(value) { latest = value; } }, getTranslation: () => translation.render,
    getAnnotation: () => translation.annotation, getToggle: () => null, getColumn: () => controls, getButton: () => controls,
  }) : viewPort;
  const translation = m.playbackTranslation.createPlaybackTranslation({ state, getView: () => view, arbiter, openPort: ports.open,
    async send(message) {
      if (message.type === "BILAYER_READ_TRANSLATION_CUES") {
        cacheRead();
        return readCache ? readCache(message) : { ok: true, rows: cached };
      }
      return { ok: true };
    },
  });
  const loading = m.subtitleLoading.createSubtitleLoading({ state, store, adapter, view, arbiter, translation });
  return {
    state, store, translation, ports: ports.ports,
    async select(timeMs, track = firstTrack) {
      state.video.currentTime = timeMs / 1000;
      const previous = state.session.nativeSelection;
      state.session = m.playbackSession.reducePlaybackSession(state.session, { type: "selection", observedAt: 0,
        event: { cause: "external", snapshot: { ...previous, state: "selected", revision: previous.revision + 1, trackKey: track.key } } });
      await loading.refresh();
      return latest;
    },
    ready: async () => { await ready; await flush(); },
    tick(timeMs, seek = false, observe = true) {
      state.video.currentTime = timeMs / 1000;
      if (observe) translation.observeCurrent(seek);
      view.render();
      return latest;
    },
    dispose() { translation.dispose(); store.clear(); },
  };
}

function renderHot(m, timeline, ruby = false, readTranslation, contextCount = 2) {
  let latest;
  let annotation;
  const input = {
    settings: { aiJapaneseRuby: ruby, aiContextCount: contextCount }, active: true, epoch: 1,
    session: { mediaId: "perf", contextKey: "render", subtitlesVisible: true, firstSubtitleOnTop: true },
    resolved: { firstTrack: { key: "ja", language: "ja" }, second: { source: { kind: "ai" } },
      aiSource: { key: "ja", language: "ja" }, aiTargetLanguage: "ja", targetLanguage: "ja" },
    timelines: { first: timeline, source: timeline, second: [], placeholder: [] },
    translation: { secondLine: readTranslation ?? ((id) => Number(id) % 3 === 0 ? `訳${id}` : ""), isFailed: () => false,
      isPending: (id) => Number(id) % 3 === 1, request: () => null },
    annotation: { update(value) { annotation = value; }, decorate: (cues) => cues, requestFor: () => null },
    overlay: { render(value) { latest = value; } },
  };
  return (timeMs) => { input.timeMs = timeMs; m.playbackRendering.renderPlayback(input); return [latest, annotation]; };
}

function prefetch(m, timeline, cache, timeMs, record) {
  const ports = localPorts(record);
  const capacity = m.translation_dispatch_capacity.createTranslationDispatchCapacity(2);
  const timers = new Map();
  let now = 17000;
  let key = 0;
  const scheduler = m.translation_prefetch_scheduler.createTranslationPrefetchScheduler({
    capacity, maxInFlight: 2, openPort: ports.open, getAccepted: (_identity, id) => cache.get(id),
    getContextCount: () => 3, onAccepted: cache.set.bind(cache), onPrompt: record,
    clock: { now: () => now, setTimeout(fn, ms) { timers.set(++key, [now + ms, fn]); return key; },
      clearTimeout: (id) => timers.delete(id) },
  });
  scheduler.updatePlaybackHead(timeMs / 1000);
  scheduler.updateContext(context, timeline);
  return { scheduler, ports: ports.ports,
    tick(ms, seek = false) { scheduler[seek ? "seek" : "updatePlaybackHead"](ms / 1000); },
    advance(ms) {
      now += ms;
      for (const [id, [at, fn]] of [...timers]) if (at <= now && timers.delete(id)) fn();
    },
    dispose() { scheduler.dispose(); capacity.dispose(); },
  };
}
const schedulerCues = (cues) => cues.map(({ startMs, endMs, text }, i) => ({
  id: String(i), start: startMs / 1000, end: endMs / 1000, text,
}));
const head = (size) => Math.floor(size * 0.83) * 1700 + 300;
const steps = (size, seek) => Array.from({ length: 120 }, (_, i) => seek
  ? ((i * 239 + Math.floor(size / 2)) % size) * 1700 + (i % 2 ? 0 : 1520)
  : head(size) + i * 40);
const cacheRows = (cues) => cues.map((_, i) => ({ id: String(i), text: `訳${i}` }));

async function trace(m, kind, size) {
  const cues = cueTrack(size, kind);
  const body = asJson(cues);
  const records = [];
  const p = playback(m, body, { ai: true, cached: cacheRows(cues).slice(0, Math.floor(size / 2)), record: (msg) => records.push(msg) });
  const frames = [await p.select(head(size))];
  await p.ready();
  for (const [index, timeMs] of steps(size, true).entries()) {
    frames.push(p.tick(timeMs, index % 3 === 0));
    await flush();
  }
  const status = p.translation.status();
  const preview = p.translation.livePreview();
  p.dispose();
  return { frames, records, status, preview, errors: p.state.loadErrors };
}

async function schedulingTrace(m, mode) {
  const cues = schedulerCues(cueTrack(280, mode));
  const cache = new Map(cues.slice(0, 127).map(({ id }) => [id, `訳${id}`]));
  const records = [];
  const h = prefetch(m, cues, cache, head(200), (message) => records.push(message));
  const snapshots = [];
  const emit = (port, type, values) => port.onMessage.emit({ ...port.message, type, ...values });
  await flush();
  const first = h.ports[0];
  assert.ok(first?.message, `expected local block for ${mode}`);
  const concurrent = h.ports[1]?.message;
  assert.ok(concurrent, `expected concurrent block for ${mode}`);
  assert.ok(concurrent.expectedIds.every((id) => !first.message.expectedIds.includes(id)), "concurrent block cue ownership is disjoint");
  emit(first, "block.accepted", { id: first.message.expectedIds[0], text: "訳", acceptedAt: 17000 });
  emit(first, "block.completed", { acceptedIds: first.message.expectedIds.slice(0, 1), missingIds: first.message.expectedIds.slice(1) });
  snapshots.push(h.scheduler.getState());
  await flush();
  const other = h.ports.find((port) => port.message && !port.closed);
  assert.ok(other, `expected sibling block for ${mode}`);
  emit(other, "block.failed", { classification: "rate_limit", reason: "429", retryAt: 17100 });
  snapshots.push(h.scheduler.getState(), h.scheduler.lastFailure());
  h.advance(101);
  h.tick(24000, true);
  await flush();
  h.tick(412000, true);
  await flush();
  snapshots.push(h.scheduler.getState(), h.scheduler.pendingIds(), h.scheduler.livePreview());
  h.dispose();
  return { records, snapshots };
}

async function disconnectTrace(m) {
  const cues = Array.from({ length: 2 }, (_, index) => ({ id: String(index), text: `Line ${index}`, start: index, end: index + 1 }));
  const cache = new Map();
  const h = prefetch(m, cues, cache, 0);
  await flush();
  const first = h.ports[0];
  assert.deepEqual(plain(first.message.expectedIds), ["0", "1"]);
  first.onMessage.emit({ ...first.message, type: "block.accepted", id: "0", text: "先", acceptedAt: 17000 });
  first.onDisconnect.emit();
  await flush();
  assert.equal(first.closed, true);
  const resumed = h.ports[1];
  assert.deepEqual(plain(resumed.message.expectedIds), ["1"]);
  assert.notEqual(resumed.message.blockId, first.message.blockId);
  assert.equal(h.scheduler.nextRetryAt(), null);
  assert.equal(h.scheduler.getState().consecutiveFailures, 0);
  first.onMessage.emit({ ...first.message, type: "block.accepted", id: "1", text: "late", acceptedAt: 17000 });
  first.onDisconnect.emit();
  assert.equal(cache.has("1"), false);
  resumed.onMessage.emit({ ...resumed.message, type: "block.accepted", id: "1", text: "今", acceptedAt: 17000 });
  resumed.onMessage.emit({ ...resumed.message, type: "block.completed", acceptedIds: ["1"], missingIds: [] });
  await flush();
  assert.deepEqual([...cache], [["0", "先"], ["1", "今"]]);
  const result = { messages: h.ports.map(({ message }) => message), state: h.scheduler.getState(), preview: h.scheduler.livePreview() };
  h.dispose();
  return result;
}

async function retryTrace(m) {
  const h = prefetch(m, [{ id: "0", text: "First line.", start: 0, end: 100 }], new Map(), 0);
  await flush();
  const fail = (port) => port.onMessage.emit({ ...port.message, type: "block.failed", classification: "transient", reason: "network" });
  fail(h.ports[0]);
  const first = h.scheduler.getState();
  assert.equal(first.phase, "Cooling");
  assert.equal(h.scheduler.nextRetryAt(), 47000);
  h.advance(29999);
  await flush();
  assert.equal(h.ports.length, 1);
  h.advance(1);
  await flush();
  assert.equal(h.ports.length, 2);
  fail(h.ports[1]);
  h.advance(30000);
  await flush();
  assert.equal(h.ports.length, 2);
  assert.equal(h.scheduler.nextRetryAt(), null);
  const second = h.scheduler.getState();
  h.dispose();
  return { first, second, messages: h.ports.map(({ message }) => message) };
}

async function awaitFixture(test, description) {
  const deadline = performance.now() + 2000;
  while (!test() && performance.now() < deadline) await flush();
  assert.ok(test(), description);
}

async function hydrationTrace(m) {
  const reads = [];
  const p = playback(m, asJson(normal(48)), { ai: true, liveView: true,
    readCache(message) {
      const read = Promise.withResolvers();
      reads.push({ message, ...read });
      return read.promise;
    },
  });
  await p.select(300);
  await awaitFixture(() => reads.length === 1, "first source hydrates");
  await p.select(300, secondTrack);
  await awaitFixture(() => reads.length === 2, "second source hydrates before first resolves");
  reads[1].resolve({ ok: true, rows: [{ id: "0", text: "current translation" }] });
  await flush();
  const current = plain(p.tick(300));
  assert.ok(JSON.stringify(current).includes("current translation"));
  reads[0].resolve({ ok: true, rows: [{ id: "0", text: "stale translation" }] });
  await flush();
  const late = plain(p.tick(300));
  assert.deepEqual(late, current);
  await p.select(300);
  await awaitFixture(() => reads.length === 3, "selected source hydrates again");
  reads[2].resolve({ ok: false, errorCode: "context_changed" });
  await flush();
  const cleared = { view: p.tick(300), status: p.translation.status(), cache: p.translation.cache() };
  assert.equal(cleared.status.inFlight, 0);
  p.dispose();
  return { current, late, cleared, reads: reads.map(({ message }) => message), blocks: p.ports.map(({ message }) => message) };
}

async function concurrentStoreTrace(m) {
  const requests = [];
  const p = playback(m, asJson(normal(2)), { loadTrack(track, { signal }) {
    const next = Promise.withResolvers();
    requests.push({ key: track.key, signal, ...next });
    return next.promise;
  } });
  const first = p.store.load(firstTrack);
  const shared = p.store.load(firstTrack);
  assert.equal(requests.length, 1);
  p.store.clear();
  assert.equal(requests[0].signal.aborted, true);
  const fresh = p.store.load(firstTrack);
  assert.equal(requests.length, 2);
  requests[1].resolve(asJson([{ startMs: 0, endMs: 1000, text: "current" }]));
  const freshResult = await fresh;
  requests[0].resolve(asJson([{ startMs: 0, endMs: 1000, text: "superseded" }]));
  const old = await first;
  const coalesced = await shared;
  const retained = await p.store.load(firstTrack);
  assert.equal(old, coalesced);
  assert.equal(freshResult, retained);
  p.dispose();
  return { old, retained };
}

async function adapterOwnership(m, method, frozen) {
  const extra = { tag: "adapter" };
  const cue = { startMs: 100, endMs: 200, text: "original", extra };
  const held = [cue, cue];
  const store = m.subtitleStore.createSubtitleStore(method === "direct"
    ? { async getSubtitleCues() { return held; } }
    : { async loadTrack() { return { text: "unused" }; }, normalizeSubtitleResponse() { return held; } });
  const loaded = await store.load(firstTrack);
  const initial = plain(loaded);
  assert.equal(loaded[0], loaded[1], "duplicate cue reference is retained within the published timeline");
  assert.equal(Object.isFrozen(held), false);
  assert.equal(Object.isFrozen(cue), false);
  assert.equal(Object.isFrozen(extra), false);
  if (frozen) {
    assert.equal(Object.isFrozen(loaded), true);
    assert.equal(Object.isFrozen(loaded[0]), true);
    assert.notEqual(loaded, held);
    assert.notEqual(loaded[0], cue);
  }
  cue.endMs = 250;
  cue.text = "adapter may write";
  extra.tag = "adapter may write extra metadata";
  held.push({ startMs: 300, endMs: 400, text: "appended" });
  const retained = await store.load(firstTrack);
  assert.equal(retained, loaded);
  if (frozen) {
    assert.equal(retained[0].endMs, 200);
    assert.equal(retained[0].text, "original");
    assert.equal(retained.length, 2);
  }
  store.clear();
  const reloaded = await store.load(firstTrack);
  assert.equal(reloaded[0].endMs, 250);
  assert.equal(reloaded[0].text, "adapter may write");
  assert.equal(reloaded.length, 3);
  store.clear();
  return { initial, reloaded, held };
}

async function workerTrace(m, mode, count = 20, record = true) {
  const provider = { id: identity.providerId, model: identity.model, credential: "offline-fixture", headers: [],
    endpoint: "https://fixture.invalid/v1/chat/completions", apiKind: "chat_completions", streamMode: "never",
    modelParameters: { temperature: null, top_p: null, max_tokens: null } };
  const baseItem = completionFixture.message.items[0];
  const items = Array.from({ length: count }, (_, i) => i === 0 ? baseItem : { id: `cue-${i + 1}`, text: `We are leaving ${i}.` });
  const requests = [], events = [], committed = new Map();
  let call = 0;
  const executor = m.executor.createTranslationBlockExecutor({
    async readSettings() { return { provider, aiStyleGuide: "", aiContextCount: 3 }; },
    async resolveContext(input) { return { ...input, subtitleRange: null }; },
    cache: { async prepare() { return { async commit(row) { committed.set(row.id, row.text); return { ok: true, inserted: true }; } }; } },
    records: { async start() { return null; } },
    clock: { now: () => 17000, setTimeout: () => 1, clearTimeout() {} },
    transport: { async request(_url, _method, _snapshot, options) {
      await options.beforeDispatch();
      options.onDispatch();
      if (record) requests.push(options.body);
      call++;
      if (mode === "rate_limit") return new Response("{}", { status: 429, headers: { "Retry-After": "1" } });
      if (mode === "repair" && call === 1) return Response.json(completionFixture.offlineCompletion);
      const { messages } = JSON.parse(options.body);
      const batch = JSON.parse(messages.at(-1).content).items;
      return Response.json({ choices: [{ finish_reason: "stop", message: { content: batch.map(({ id }, i) => `${id}\t译文${i}。`).join("\n") } }] });
    } },
  });
  const input = slot();
  let terminal;
  const done = executor.runBlockPort({ onMessage: input, onDisconnect: slot(), disconnect() {}, postMessage(event) {
    if (record) events.push(event);
    if (event.type === "block.completed" || event.type === "block.failed") terminal = event;
  } });
  input.emit({ type: "block.open", ...context, targetLanguage: "zh-Hans", generation: 1, planRevision: 0,
    blockId: "offline-1", items, expectedIds: mode === "invalid" ? [] : items.map(({ id }) => id), contextBefore: [] });
  await done;
  assert.equal(terminal.type, mode === "invalid" || mode === "rate_limit" ? "block.failed" : "block.completed", `${mode}: ${JSON.stringify(terminal)}`);
  if (mode === "repair") assert.equal(call, 2);
  if (mode === "normal" || mode === "repair") assert.equal(committed.size, count);
  return { terminal, requests, events, committed: [...committed] };
}

async function ordinaryPath(m, body, cues, record = false) {
  const play = steps(cues.length, false), seek = steps(cues.length, true);
  const cached = cacheRows(cues);
  const start = performance.now();
  const p = playback(m, body, { ai: true, cached, liveView: true });
  const initial = await p.select(head(cues.length));
  await p.ready();
  const frames = record ? [plain(initial)] : null;
  for (const time of play) {
    const render = p.tick(time);
    if (frames) frames.push(plain(render));
  }
  for (const time of seek) {
    const render = p.tick(time, true);
    if (frames) frames.push(plain(render));
  }
  const elapsed = performance.now() - start;
  assert.equal(p.translation.cache().hits, cues.length);
  const status = record ? p.translation.status() : null;
  p.dispose();
  return { elapsed, frames, status };
}

async function bilibiliFrame(m, body) {
  const p = playback(m, { bilibili: true, text: JSON.stringify({ body }) }, { liveView: true });
  try { return plain(await p.select(500)); }
  finally { p.dispose(); }
}

async function fractionalFrames(m, startMs) {
  const cue = { startMs, endMs: 1, text: "current" };
  const store = m.subtitleStore.createSubtitleStore({ loadTrack: async () => asJson([cue]) });
  try {
    const timeline = await store.load(firstTrack);
    assert.deepEqual(plain(timeline), [cue]);
    const render = renderHot(m, timeline, false, () => "");
    return { cue, frames: [0.5, 1, 1.001].map((timeMs) => plain(render(timeMs))) };
  } finally { store.clear(); }
}

async function differential(a, b) {
  let comparisons = 0;
  const same = (make) => { block = 0; const expected = make(a); block = 0; assert.deepEqual(plain(make(b)), plain(expected)); comparisons++; };
  const sameAsync = async (make) => { block = 0; const expected = await make(a); block = 0; assert.deepEqual(plain(await make(b)), plain(expected)); comparisons++; };
  for (const body of [asJson(normal(48)), asJson(cueTrack(6000, "unordered")), asVtt(normal(73)), asVtt(normal(6000)),
    asJson({ rows: [{ start: "1.52s", dur: "1s", text: ["&amp;lt;", "日本語", "テスト"] },
      { start: "2f", end: "600t", text: "bad range" }, { start: "200.5ms", end: "1000", body: "plain" }] }),
    { text: "WEBVTT\r\n\r\n1\r\n00:01.5 --> 00:03.000 first --> ignored\n  hi <i>there</i>\n— answer\n\ninvalid --> 00:05\nno" },
  ]) same((m) => m.subtitleParser.parseSubtitle(body.text, body.contentType));
  for (const body of [...Object.values(fixture.subtitleBodies).map((text) => ({ text })), json3(48, false), json3(12000, true),
    json3(1300, true, true), { text: '{"events":[}' }, { text: '{"events":[]}' }]) {
    same((m) => normalizeYT(m, body));
    same((m) => normalizeYT(m, body, { ...ytTrack, type: "asr" }));
  }
  const explicitEvents = [1000, 0].map((tStartMs) => ({ tStartMs, dDurationMs: 40, segs: [{ utf8: String(tStartMs) }] }));
  const uncoercible = { toString: null };
  for (const [prefix, expected] of [
    [{ dDurationMs: uncoercible }, [0, 1000]],
    [{ tStartMs: "invalid", dDurationMs: uncoercible }, [0, 1000]],
    [{ tStartMs: 20, dDurationMs: uncoercible }, []],
    [{ tStartMs: uncoercible }, []],
  ]) same((m) => {
    const body = { text: JSON.stringify({ events: [prefix, ...explicitEvents] }) };
    const cues = normalizeYT(m, body);
    assert.deepEqual(Array.from(cues, ({ startMs }) => startMs), expected);
    return cues;
  });
  let rng = 811;
  const random = (limit) => ((rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0) % limit);
  for (let round = 0; round < 36; round++) {
    const events = Array.from({ length: 180 }, (_, i) => ({ tStartMs: random(32) * 100,
      ...(random(3) ? { dDurationMs: random(16) * 100 } : {}), wWinId: random(5),
      ...(random(3) === 0 ? { aAppend: 1 } : {}), segs: [{ utf8: i % 3 ? ` ${i % 8}` : " " }],
    }));
    same((m) => normalizeYT(m, { text: JSON.stringify({ events }) }));
  }
  await sameAsync(async (m) => {
    const p = playback(m, { text: bilibili, bilibili: true });
    const selected = await p.select(1500);
    const seek = p.tick(4000, true);
    const switched = await p.select(4000, secondTrack);
    const warm = await p.select(1500);
    p.dispose();
    return { selected, seek, switched, warm };
  });
  for (const mode of ["normal", "repair", "rate_limit", "invalid"]) await sameAsync((m) => workerTrace(m, mode));
  await sameAsync(async (m) => {
    const dense = normal(6000).map(({ text }, i) => ({ id: String(i), text: `${text}!`, start: i / 100, end: i / 100 + 0.01 }));
    const records = [];
    const p = prefetch(m, dense, new Map(), 22000, (message) => records.push(message));
    await flush();
    assert.equal(p.ports.length, 2);
    p.tick(12200, true);
    await flush();
    p.dispose();
    return records;
  });
  for (const ruby of [false, true]) same((m) => {
    const identical = { startMs: 100, endMs: 200, text: "same cue object" };
    let translation = "initial translation";
    const render = renderHot(m, [identical, identical, identical], ruby, (id) => id === "2" ? translation : "");
    const initial = plain(render(100));
    identical.text = "same object, changed text";
    translation = "updated translation";
    const changed = plain(render(100));
    assert.ok(JSON.stringify(changed).includes("updated translation"));
    assert.ok(JSON.stringify(changed).includes(identical.text));
    return [initial, changed, ...[200, 201].map(render)];
  });
  for (const ruby of [false, true]) same((m) => {
    const first = { startMs: 100, endMs: 140, text: "current" };
    const cues = [first, { startMs: 300, endMs: 1300, text: "later" }];
    const render = renderHot(m, cues, ruby, () => "");
    const before = plain(render(150));
    assert.equal(before[0].primaryCues.length, 0);
    first.endMs = 200;
    const extended = plain(render(150));
    assert.equal(extended[0].primaryCues[0]?.text, "current");
    first.endMs = 140;
    const shortened = plain(render(150));
    assert.equal(shortened[0].primaryCues.length, 0);
    return [before, extended, shortened];
  });
  for (const mutation of ["duration-beyond-bound", "start-before-bound", "replace-source-member"]) same((m) => {
    const first = { startMs: 100, endMs: 140, text: "current" };
    const cues = [first, { startMs: 300, endMs: 350, text: "later" }];
    const text = (id) => id === "0" ? "译文" : "";
    const render = renderHot(m, cues, false, text);
    const initial = plain(render(200));
    const time = mutation === "replace-source-member" ? 120 : 200;
    if (mutation === "duration-beyond-bound") first.endMs = 220;
    else if (mutation === "start-before-bound") Object.assign(first, { startMs: 180, endMs: 220 });
    else cues[0] = { ...first, text: "replacement" };
    const retained = plain(render(time));
    assert.equal(retained[0].secondaryCues.length, 0, "in-place change remains outside the baseline index contract");
    assert.equal(retained[0].primaryCues.length, mutation === "replace-source-member" ? 1 : 0);
    const reindexed = plain(renderHot(m, cues.slice(), false, text)(time));
    assert.equal(reindexed[0].secondaryCues[0]?.text, "译文");
    return { initial, retained, reindexed };
  });
  for (const method of ["direct", "normalize"]) await sameAsync((m) => adapterOwnership(m, method, m === b));
  for (const mode of ["normal", "overlap", "unordered"]) await sameAsync(async (m) => {
    const store = m.subtitleStore.createSubtitleStore({ async getSubtitleCues() { return cueTrack(600, mode); } });
    const render = renderHot(m, await store.load(firstTrack), true);
    const frames = [...steps(600, false), ...steps(600, true)].map(render);
    store.clear();
    return frames;
  });
  for (const startMs of [0.25, 0.3]) same((m) => {
    const body = asJson([{ startMs: 0, endMs: 2, text: "a" },
      { startMs: 0.01, endMs: 0.9, text: "b" }, { startMs, endMs: 1, text: "c" }]);
    const timeline = m.subtitleParser.parseSubtitle(body.text, body.contentType);
    const annotation = renderHot(m, timeline, true, (id) => ({ 1: "先", 2: "今" })[id], 0);
    const [view, ruby] = annotation(1);
    assert.deepEqual(Array.from(view.secondaryCues, ({ text }) => text), ["今"]);
    assert.deepEqual(Array.from(ruby.rows.filter(({ key }) => key.startsWith("second:")), ({ body }) => body), ["今"]);
    return [view, ruby];
  });
  await sameAsync(disconnectTrace);
  await sameAsync(async (m) => {
    let endMs = 1500;
    let reads = 0;
    const row = { startMs: 0, text: "extended in milliseconds", get endMs() { reads++; return endMs; } };
    const timeline = m === a ? [{ id: "0", start: 0, text: row.text, get end() { return row.endMs / 1000; } }]
      : { source: [row] };
    const h = prefetch(m, timeline, new Map(), 2000);
    await flush();
    assert.equal(reads, 1);
    assert.equal(h.ports.length, 0);
    endMs = 2000;
    h.tick(2000);
    await flush();
    assert.equal(reads, 2);
    assert.equal(h.ports.length, 0, "a cue ending at the playback head remains expired");
    endMs = 2000.001;
    h.tick(2000);
    await flush();
    const { message } = h.ports[0];
    assert.deepEqual(plain(message.expectedIds), ["0"]);
    h.dispose();
    return message;
  });
  await sameAsync(async (m) => {
    const expired = { id: "0", text: "extended", start: 0, end: 1 };
    const cues = [expired];
    const h = prefetch(m, cues, new Map(), 2000);
    await flush();
    assert.equal(h.ports.length, 0);
    expired.end = 5;
    cues.push({ id: "1", text: "appended", start: 5, end: 6 });
    h.tick(2000);
    await flush();
    const { message } = h.ports[0];
    assert.deepEqual(plain(message.expectedIds), ["0", "1"]);
    h.dispose();
    return message;
  });
  await sameAsync(hydrationTrace);
  await sameAsync(concurrentStoreTrace);
  await sameAsync(retryTrace);
  const later = { from: 2, to: 3, content: "later" };
  const early = { from: 0, to: 1, content: "early" };
  await sameAsync(async (m) => {
    const ordered = await bilibiliFrame(m, [early, later]);
    const earlyCue = { startMs: 0, endMs: 1000, text: "early" };
    assert.deepEqual(ordered.primaryCues, [earlyCue]);
    assert.deepEqual(ordered.secondaryCues, [earlyCue]);
    return ordered;
  });
  for (const [cues, body] of [[normal(48), asVtt(normal(48))], [normal(12000), { ...json3(12000, false), youtube: true }]]) {
    await sameAsync(async (m) => {
      const { frames, status } = await ordinaryPath(m, body, cues, true);
      return { frames, status };
    });
  }
  for (const mode of ["normal", "overlap", "unordered"]) {
    for (const ruby of [false, true]) same((m) => {
      const render = renderHot(m, cueTrack(600, mode), ruby);
      return [...steps(600, false), ...steps(600, true), -1, Infinity, NaN].map(render);
    });
    await sameAsync((m) => trace(m, mode, 600));
    await sameAsync((m) => schedulingTrace(m, mode));
  }
  for (const body of [{ text: "{broken", contentType: "application/json" }, { text: "WEBVTT\n\ninvalid" }, asJson([])]) {
    await sameAsync(async (m) => {
      const p = playback(m, body);
      const direct = await p.store.load(firstTrack).catch((error) => ({ name: error.name, message: error.message }));
      const input = await p.select(0);
      p.dispose();
      return { direct, input, errors: p.state.loadErrors };
    });
  }
  const ordered = await bilibiliFrame(a, [early, later]);
  assert.deepEqual(await bilibiliFrame(a, [later, early]), { ...ordered, primaryCues: [], secondaryCues: [] },
    "B01 baseline: both rows are empty for an unordered track at 500 ms");
  assert.deepEqual(await bilibiliFrame(b, [later, early]), ordered,
    "B01 candidate: the unordered track produces the full ordered frame at 500 ms");

  for (const startMs of [0.25, 0.3]) {
    const { cue, frames: baselineFrames } = await fractionalFrames(a, startMs);
    const { frames: candidateFrames } = await fractionalFrames(b, startMs);
    assert.deepEqual(baselineFrames[0][0].primaryCues, [cue]);
    assert.deepEqual(baselineFrames[2][0].primaryCues, []);
    assert.deepEqual(baselineFrames[1][0].primaryCues, startMs === 0.25 ? [cue] : [], `B05 baseline [${startMs}, 1] ms`);
    assert.deepEqual(candidateFrames, baselineFrames.map(([view, annotation], index) =>
      startMs === 0.3 && index === 1 ? [{ ...view, primaryCues: [cue] }, annotation] : [view, annotation]),
    `B05 candidate [${startMs}, 1] ms: only the missing inclusive-end cue changes`);
  }
  console.log(`Differential: ${comparisons} comparable cases passed (complete cues, render/annotation inputs, local port messages, state and errors).`);
  console.log(`Expected changes verified against ${baseline} (${integrated ? "integrated" : "scoped"}): B01 unordered Bilibili at 500 ms; B05 fractional inclusive endpoint.`);
}

const stat = (values, q) => values.sort((a, b) => a - b)[Math.ceil(values.length * q) - 1];
const format = (v) => v.toFixed(3);
const paired = right ? [left, right] : [left];
async function measure(name, work) {
  if (match && !match.test(name)) return;
  const samples = paired.map(() => []);
  for (let round = -4; round < rounds; round++) {
    for (let offset = 0; offset < paired.length; offset++) {
      const i = (offset + Math.abs(round % paired.length)) % paired.length;
      const sample = await work(paired[i], i);
      if (round >= 0) samples[i].push(sample);
    }
  }
  const pairs = samples.map((values) => [stat(values, 0.5), stat(values, 0.95)]);
  console.log(`${name}\t${pairs.map(([median, p95]) => `${format(median)} / ${format(p95)}`).join("\t")}${right ? `\t${(pairs[0][0] / pairs[1][0]).toFixed(2)}×` : ""}`);
}
const timed = (fn) => { const start = performance.now(); fn(); return performance.now() - start; };
async function cold(m, body, size, ai = false) {
  const start = performance.now();
  const p = playback(m, body, { ai });
  await p.select(head(size));
  if (ai) await p.ready();
  const elapsed = performance.now() - start;
  if (ai) assert.ok(p.ports[0]?.message, "cold AI track should reach block.open");
  p.dispose();
  return elapsed;
}
async function bench() {
  console.log(`baseline=${baseline} candidate=${integrated ? "integrated" : "scoped"} node=${process.version} ${process.platform}/${process.arch} rounds=${rounds} warmup=4 timings=ms median/P95, speedup=median`);
  const short = normal(48), long = normal(12000), vtt = asVtt(long);
  const missing = { ...json3(12000, true), youtube: true };
  const ordered = { ...json3(12000, false), youtube: true };
  const shortBody = asVtt(short);
  const unordered = json3(6000, true, true);
  for (const [cues, body] of [[short, shortBody], [long, ordered]]) {
    const size = cues.length;
    const rows = cacheRows(cues);
    const play = steps(size, false), seek = steps(size, true);
    await measure(`E2E whole ordinary/${size} cold select + hydration + 120 play + 120 seek`,
      async (m) => (await ordinaryPath(m, body, cues)).elapsed);
    const players = paired.map((m) => playback(m, body, { ai: true, cached: rows, liveView: true }));
    for (const p of players) { await p.select(head(size)); await p.ready(); }
    await measure(`E2E production view warm/${size} play ×120`, (_m, i) => timed(() => { for (const time of play) players[i].tick(time); }));
    await measure(`E2E production view warm/${size} seek ×120`, (_m, i) => timed(() => { for (const time of seek) players[i].tick(time, true); }));
    if (size === long.length) {
      await measure(`component production hydrated view/${size} play ×120`, (_m, i) => timed(() => { for (const time of play) players[i].tick(time, false, false); }));
      await measure(`component production hydrated view/${size} seek times ×120`, (_m, i) => timed(() => { for (const time of seek) players[i].tick(time, false, false); }));
    }
    for (const p of players) p.dispose();
  }
  await measure("hot first render overlap cold track", (m) => {
    const render = renderHot(m, cueTrack(12000, "overlap"));
    return timed(() => render(head(12000)));
  });
  await measure("component native JSON.parse long", () => timed(() => JSON.parse(missing.text)));
  await measure("hot parse VTT short (×20)", (m) => timed(() => { for (let i = 0; i < 20; i++) m.subtitleParser.parseSubtitle(shortBody.text); }));
  await measure("hot parse VTT normal long", (m) => timed(() => m.subtitleParser.parseSubtitle(vtt.text)));
  await measure("hot parse JSON3 explicit long", (m) => timed(() => normalizeYT(m, ordered)));
  await measure("hot parse JSON3 inferred long", (m) => timed(() => normalizeYT(m, missing)));
  await measure("hot parse JSON3 inferred unordered", (m) => timed(() => normalizeYT(m, unordered)));
  await measure("E2E cold select VTT short", (m) => cold(m, shortBody, short.length));
  await measure("E2E cold select JSON3 explicit long", (m) => cold(m, ordered, long.length));
  await measure("E2E cold select JSON3 inferred long", (m) => cold(m, missing, long.length));
  await measure("E2E cold select AI long through opened block", (m) => cold(m, ordered, long.length, true));
  const warmSelectors = paired.map((m) => playback(m, ordered));
  for (const p of warmSelectors) await p.select(head(long.length));
  await measure("E2E warm cached native track switch long (×20)", async (_m, i) => {
    const start = performance.now();
    for (let j = 0; j < 20; j++) await warmSelectors[i].select(head(long.length), j % 2 ? firstTrack : secondTrack);
    return performance.now() - start;
  });
  for (const p of warmSelectors) p.dispose();
  await measure("worker normal dispatch through completed (20 cues)", async (m) => {
    const t = performance.now();
    await workerTrace(m, "normal", 20, false);
    return performance.now() - t;
  });
  const dense = schedulerCues(normal(12000)).map((cue, index) => ({ ...cue, start: index / 100, end: index / 100 + 0.01 }));
  await measure("hot scheduler dense seek / local open (×12)", async (m) => {
    const p = prefetch(m, dense, new Map(), 121000);
    const start = performance.now();
    for (let i = 0; i < 12; i++) {
      p.tick((i * 25247) % 114000, true);
      await flush();
    }
    const elapsed = performance.now() - start;
    assert.equal(p.ports.length, 24, "two local blocks per seek");
    p.dispose();
    return elapsed;
  });
  for (const [mode, size] of [["normal", 48], ["normal", 12000], ["overlap", 12000], ["unordered", 6000]]) {
    const cues = cueTrack(size, mode);
    const body = asJson(cues);
    const renderers = paired.map((m) => renderHot(m, cues));
    const rubyRenderers = mode === "overlap" ? paired.map((m) => renderHot(m, cues, true)) : [];
    const storedRuby = mode === "overlap" ? await Promise.all(paired.map(async (m) => {
      const store = m.subtitleStore.createSubtitleStore({ async getSubtitleCues() { return cues; } });
      return renderHot(m, await store.load(firstTrack), true);
    })) : [];
    const players = paired.map((m) => playback(m, body, { ai: true, cached: cacheRows(cues) }));
    for (const p of players) { await p.select(head(size)); await p.ready(); }
    const timeline = schedulerCues(cues);
    const schedulers = paired.map((m) => prefetch(m, timeline, new Map(), size * 1700 + 2000));
    for (const seek of [false, true]) {
      const times = steps(size, seek);
      const path = `${mode}/${size} ${seek ? "seek" : "play"} ×${times.length}`;
      await measure(`hot render ${path}`, (_m, i) => timed(() => { for (const time of times) renderers[i](time); }));
      if (mode === "overlap" && seek) {
        await measure(`hot ruby render ${path}`, (_m, i) => timed(() => { for (const time of times) rubyRenderers[i](time); }));
        await measure(`hot ruby render through subtitle store ${path}`, (_m, i) => timed(() => { for (const time of times) storedRuby[i](time); }));
      }
      await measure(`E2E warm AI ${path}`, (_m, i) => timed(() => { for (const time of times) players[i].tick(time, seek); }));
      if (mode === "normal" && size === long.length) {
        await measure(`component hydrated view ${path}`, (_m, i) => timed(() => { for (const time of times) players[i].tick(time, seek, false); }));
      }
    }
    const beyond = Array.from({ length: 120 }, (_, i) => size * 1700 + 2000 + i * 40);
    await measure(`hot scheduler EOF ${mode}/${size} ×${beyond.length}`, (_m, i) => timed(() => { for (const time of beyond) schedulers[i].tick(time); }));
    for (const p of players) p.dispose();
    for (const s of schedulers) s.dispose();
  }
  if (globalThis.gc) {
    const memory = () => { globalThis.gc(); globalThis.gc(); return process.memoryUsage(); };
    const retained = globalThis.subtitlePerformanceRoots = { input: null, result: null };
    for (const [name, prepare] of [
      ["render initial index", (m) => {
        const cues = cueTrack(12000, "overlap"), render = renderHot(m, cues);
        return { cues, run() { return render(head(cues.length)); } };
      }],
      ["prefetch initial index", (m) => {
        const cues = schedulerCues(cueTrack(12000, "overlap"));
        return { cues, run() { return prefetch(m, cues, new Map(), cues.length * 1700 + 2000); } };
      }],
      ["JSON3 inferred parse", (m) => ({ run() { return normalizeYT(m, missing); } })],
    ]) {
      if (match && !match.test(name)) continue;
      const samples = paired.map(() => ({ setup: [], heap: [], buffers: [] }));
      for (let i = 0; i < 6; i++) {
        for (let j = 0; j < paired.length; j++) {
          const index = (i + j) % paired.length;
          const { setup, heap, buffers } = samples[index];
          retained.input = prepare(paired[index]);
          const before = memory();
          const start = performance.now();
          retained.result = retained.input.run();
          setup.push(performance.now() - start);
          const after = memory();
          heap.push((after.heapUsed - before.heapUsed) / 1024);
          buffers.push((after.arrayBuffers - before.arrayBuffers) / 1024);
          retained.result.dispose?.();
          retained.input = retained.result = null;
        }
      }
      for (const [index, { setup, heap, buffers }] of samples.entries()) {
        console.log(`cold ${name} ${index ? "candidate" : "baseline"} n=12000, 6 AB/BA rounds: ${format(stat(setup, 0.5))} / ${format(stat(setup, 0.95))} ms, ${Math.round(stat(heap, 0.5))} KiB JS heap + ${Math.round(stat(buffers, 0.5))} KiB ArrayBuffer median retained GC delta (includes harness objects)`);
      }
    }
    delete globalThis.subtitlePerformanceRoots;
  }
}

if (right) await differential(left, right);
if (!verifyOnly) await bench();
