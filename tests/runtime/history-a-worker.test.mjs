import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createOverlay } from './helpers/overlayHarness.mjs';
import { prepareModuleGraph } from './helpers/esm-test-loader.mjs';
import { createIndexedDBHarness, IDBKeyRange } from './helpers/indexeddb-harness.mjs';
import { waitForCondition } from './helpers/test-wait.mjs';
import { createWorker } from './helpers/translationWorkerHarness.mjs';
import { normalizeResponseText } from '../../extension/src/background/translation_response_normalizer';
import { LineAccumulator } from '../../extension/src/background/translation_line_contract';
import { extractCompletionText } from '../../extension/src/background/provider_protocol_adapter';
import * as annotationContract from '../../extension/src/background/japanese_annotation_contract';
import { buildAnnotationRequestBody, materializeSelections, validateCompletionResponse } from '../../extension/src/background/japanese_annotation_contract';
import { create as createAnnotationService } from '../../extension/src/background/japanese_annotation_service';
import { BLOCK_TIMEOUTS, createTranslationBlockExecutor } from '../../extension/src/background/translation_block_executor';

const graph = await prepareModuleGraph({ modules: {
  service: new URL('../../extension/src/background/diagnostics_service.ts', import.meta.url),
  store: new URL('../../extension/src/background/diagnostics_store.ts', import.meta.url),
} });

test('D006 1b133a76 fae32760 b4e57ca5 3786af71 e10466fa current wire normalizer preserves one valid result per requested ID across envelope variants', () => {
  const items = [{ id: '4', text: 'First' }, { id: '9', text: 'Next' }, { id: '12', text: 'Last' }];
  const translations = ['今：「一」', '现在说\n下一行', '끝.'];
  const ids = new Set(items.map(({ id }) => id));
  for (const preferred of [0, 1, 2]) for (const variant of ['lines', 'items', 'array', 'map']) for (const missing of [false, true]) {
    const order = [0, 1, 2].map((offset) => (preferred + offset) % 3).filter((index) => index !== 2 || !missing);
    const rows = order.map((index) => ({ id: items[index].id, text: translations[index] }));
    const noisy = [...rows, { id: 'foreign', text: 'discard' }, { id: rows[0].id, text: 'duplicate' }];
    const json = variant === 'map' ? Object.fromEntries(noisy.slice(0, -1).map(({ id, text }) => [id, text]))
      : variant === 'array' ? noisy : { items: noisy };
    const wire = variant === 'lines' ? noisy.map(({ id, text }) => `${id}\t${text.replaceAll('\n', '\\n')}`).join('\r\n') : JSON.stringify(json);
    const assistant = `\uFEFF\n\`\`\`json\n${wire}\n\`\`\`\n`;
    const payload = JSON.stringify({ output: [{ content: [{ type: 'output_text', text: assistant.slice(0, 11) },
      { type: 'annotation', text: 'ignored' }, { type: 'output_text', text: assistant.slice(11) }] }] });
    const extracted = extractCompletionText('responses', payload);
    assert.equal(extracted.ok, true);
    const { lines } = normalizeResponseText(extracted.text, ids);
    const accumulator = new LineAccumulator({ items, expectedIds: [...ids] });
    for (const line of lines) accumulator.accept(line);
    const state = accumulator.getState();
    assert.deepEqual(state.accepted, items.slice(0, missing ? 2 : 3).map(({ id }, index) => ({ id, text: translations[index] })));
    assert.deepEqual(state.missingIds, missing ? ['12'] : []);
  }
});

const annotationRow = (id, prefix = '') => ({ id, bodyVersion: `${id}-version`, body: `${prefix}今日。{字|面}！`, spans: [
  { occurrenceId: 'word', start: prefix.length, end: prefix.length + 2, surface: '今日',
    candidates: [{ id: 'kyou', reading: 'きょう', partOfSpeech: 'noun' }] },
] });
const answer = ({ id, bodyVersion }, candidateId = 'kyou') => ({ id, bodyVersion, selections: [{ occurrenceId: 'word', candidateId }] });

test('D007 efc96efd 2aaf48ca d0ea91c4 d6f12503 rejected candidate edits cannot corrupt the translated body or neighboring ruby', () => {
  for (const prefix of ['', '𠮷', '👋英']) for (const defect of ['reading', 'version', 'foreign', 'offset']) for (const reverse of [true, false]) {
    const valid = annotationRow('keep', prefix), invalid = annotationRow('drop', prefix);
    const bad = answer(invalid);
    if (defect === 'reading') bad.selections[0].reading = '漢字';
    if (defect === 'version') bad.bodyVersion = 'previous';
    if (defect === 'foreign') bad.selections[0].candidateId = 'outside-the-dictionary';
    if (defect === 'offset') invalid.spans[0].end++;
    const replies = [answer(valid), bad];
    if (reverse) replies.reverse();
    const verdict = validateCompletionResponse(JSON.stringify({ items: replies }), [valid, invalid]);
    assert.deepEqual(verdict.items, [answer(valid)]);
    assert.deepEqual(verdict.rejected.map(({ id }) => id), ['drop']);
    const { overlay, primary, secondary } = createOverlay();
    const withRuby = materializeSelections(valid, verdict.items[0].selections);
    overlay.render({ primaryCues: [{ text: valid.body, annotations: withRuby }], secondaryCues: [{ text: invalid.body }] });
    assert.equal(primary.children[0].textContent, `${prefix}今日きょう。{字|面}！`);
    assert.equal(secondary.children[0].textContent, invalid.body);
  }
});

test('D009 b4e57ca5 9000bc4d e10466fa efdf66e6 cold diagnostics honor the persisted capture preference before reading raw', async () => {
  for (const initial of [true, false]) for (const afterRestart of [true, false]) {
    const db = createIndexedDBHarness();
    const prefs = { __raw_capture_enabled__: initial };
    function startWorker() {
      let pendingRead;
      const runtime = { runtime: { sendMessage(_message, cb) { cb?.(); } }, storage: { local: {
        get(_keys, callback) { pendingRead = callback; }, set(data, callback) { Object.assign(prefs, data); callback(); },
      } } };
      const { modules } = graph.run({ indexedDB: db.indexedDB, IDBKeyRange, structuredClone });
      const service = modules.service.createDiagnosticsService({ runtime, store: modules.store });
      return { service, store: modules.store, read() { pendingRead({ ...prefs }); } };
    }
    let rawReads = 0;
    const capture = (actor, batchId) => actor.service.captureStart({ task: 'translation', batchId, mediaId: 'netflix:42', at: Date.now() }, () => {
      rawReads++;
      return { body: batchId };
    });
    const first = startWorker();
    const cold = capture(first, 'first-worker');
    assert.equal(rawReads, 0);
    first.read();
    const started = await cold;
    assert.equal(started.capturesRaw(), initial);
    await first.service.captureFinish({ ...started, completedAt: Date.now(), validated: true });
    assert.equal((await first.service.handleDiagnosticsMessage({ type: 'BILAYER_SET_RAW_DIAGNOSTICS', enabled: afterRestart })).persisted, true);
    const second = startWorker();
    const next = capture(second, 'restarted-worker');
    assert.equal(rawReads, Number(initial));
    second.read();
    const restarted = await next;
    assert.equal(restarted.capturesRaw(), afterRestart);
    assert.equal(rawReads, Number(initial) + Number(afterRestart));
    const prior = await second.store.findByBatch('first-worker', 'netflix:42', 'translation');
    assert.equal(prior.ok, true);
    assert.equal(prior.records[0]?.id, started.id);
    const firstDetail = await second.store.detail(started.id, started.generation);
    assert.equal(firstDetail.ok, true);
    assert.equal(firstDetail.record.request?.body ?? null, initial ? 'first-worker' : null);
    const nextDetail = await second.store.detail(restarted.id, restarted.generation);
    assert.equal(nextDetail.record.request?.body ?? null, afterRestart ? 'restarted-worker' : null);
  }
});

test('D010 309d3df3 current connectivity probe classifies upstream denial without spending translation cache', async () => {
  for (const status of [401, 403, 429]) {
    const requests = [];
    const worker = createWorker(async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return Response.json({ error: { message: 'Fixture upstream denial' } }, { status });
    });
    const result = await worker.asSettings({ type: 'BILAYER_TEST_PROVIDER', target: { kind: 'saved', providerId: 'openai' } });
    assert.equal(result.ok, false);
    assert.equal(result.status, status);
    assert.equal(requests.length, 1);
    const cached = worker.idbSnapshot();
    assert.equal((cached?.cues ?? []).length, 0);
  }
});

test('D013 e2910ece annotation prepare distinguishes absent cache from unavailable storage without dispatch', async () => {
  const context = { contextKey: 'netflix:42', mediaId: 'netflix:42' };
  for (const fault of ['none', 'generation', 'lookup']) for (const cacheMode of ['local', 'session']) {
    const row = annotationRow('r1');
    const item = { id: row.id, bodyVersion: row.bodyVersion, body: row.body };
    let reads = 0;
    const service = createAnnotationService({
      runtime: { runtime: { id: 'fixture' }, crypto: { randomUUID: () => 'fixture-nonce' } }, contract: annotationContract,
      async verifyContext() { return context; }, async readSettings() {
        return { enabled: true, aiJapaneseRuby: true, cacheIdentity: { providerId: 'fixture', model: 'fixture', modelParametersKey: '{}' },
          provider: { modelParameters: { temperature: null, top_p: null, max_tokens: null } }, aiCacheMode: cacheMode,
          aiCacheMaxBytes: 64_000, aiCacheRetentionDays: 1, aiContextCount: 2 };
      },
      candidateService: { async getCandidateBatch() { return { rows: [{ ...row, status: 'ready', reason: null }] }; } },
      cacheStore: { async generation() { if (fault === 'generation') throw new Error('IO failure'); return { global: 1, episode: 1 }; },
        async hash(value) { return value; }, async readJapaneseAnnotation() {
          reads++;
          return fault === 'lookup' ? { ok: false } : { ok: true, value: null };
        }, async commitJapaneseAnnotation() { throw new Error('prepare cannot commit a translation'); } },
      async dispatchBatch() { throw new Error('prepare must never make a paid request'); },
    });
    const sender = { id: 'fixture', url: 'https://www.netflix.com/watch/42', frameId: 0, tab: { id: 1 } };
    const reply = await service.prepare({ type: 'BILAYER_PREPARE_JA_ANNOTATION', contextKey: context.contextKey,
      items: [item], contextBefore: [], contextAfter: [], contextCount: 0 }, sender);
    if (fault === 'generation') assert.deepEqual(reply, { ok: false, errorCode: 'storage_unavailable' });
    else {
      assert.equal(reply.ok, true);
      assert.equal(reply.requestCount, 0);
      assert.equal(reply.items[0].id, item.id);
      assert.equal(reply.items[0].bodyVersion, item.bodyVersion);
      assert.equal(reply.items[0].status, 'pending');
      assert.deepEqual(reply.items[0].selections, []);
    }
    assert.equal(reads, fault !== 'generation' && cacheMode === 'local' ? 1 : 0);
  }
});

test('D014 e2910ece annotation wire preserves only candidate requests across provider envelope types', () => {
  for (const apiKind of ['responses', 'chat_completions']) for (const side of ['left', 'right', 'both']) {
    const row = { ...annotationRow('r1'), role: 'secondary', targetLanguage: 'zh-CN', sourceLanguage: 'ja', styleGuide: 'excluded style' };
    const contextBefore = side === 'right' ? [] : ['前'];
    const contextAfter = side === 'left' ? [] : ['後'];
    const full = JSON.parse(buildAnnotationRequestBody({ apiKind, model: 'fixture', rows: [row], contextBefore, contextAfter,
      parameters: { temperature: null, top_p: null, max_tokens: null } }));
    const user = JSON.parse(apiKind === 'responses' ? full.input : full.messages.at(-1).content);
    const [item] = user.items;
    assert.deepEqual(item, { id: row.id, body: row.body, bodyVersion: row.bodyVersion, spans: row.spans, contextBefore, contextAfter });
    assert.equal(user.task, 'select_japanese_reading_candidates');
    assert.doesNotMatch(JSON.stringify(full), /excluded style|targetLanguage|sourceLanguage|secondary/);
  }
});

function portEvent() {
  const handlers = new Set();
  return { addListener(fn) { handlers.add(fn); }, removeListener(fn) { handlers.delete(fn); },
    emit(value) { for (const fn of [...handlers]) fn(value); } };
}

function blockTransport(apiKind, respond) {
  const events = [], commits = [], requests = [], records = [], timers = new Map();
  let seq = 0;
  const port = { onMessage: portEvent(), onDisconnect: portEvent(), postMessage: (value) => events.push(value), disconnect() {} };
  const open = { type: 'block.open', contextKey: 'netflix:42', generation: 3, planRevision: 2, blockId: 'history-block',
    identity: { providerId: 'fixture', model: 'history', modelParametersKey: '{}' }, mediaId: 'netflix:42',
    sourceTrackKey: 'en', sourceVersion: 'a'.repeat(64), sourceLanguage: 'en', targetLanguage: 'ja',
    items: [{ id: '0', text: 'Source zero' }, { id: '1', text: 'Source one' }, { id: '2', text: 'Source two' }],
    expectedIds: ['0', '1', '2'], contextBefore: [] };
  const executor = createTranslationBlockExecutor({
    async readSettings() { return { provider: { id: 'fixture', model: 'history', apiKind, streamMode: 'never', endpoint: `https://provider.invalid/v1/${apiKind === 'responses' ? 'responses' : 'chat/completions'}`,
      credential: 'synthetic', headers: [], modelParameters: { temperature: null, top_p: null, max_tokens: null } }, aiStyleGuide: '' }; },
    async resolveContext(input) { return { ...input, subtitleRange: null }; },
    transport: { async request(_url, _method, _config, options) {
      await options.beforeDispatch(); options.onDispatch();
      const body = JSON.parse(options.body);
      const payload = JSON.parse(apiKind === 'responses' ? body.input : body.messages.at(-1).content);
      requests.push(payload);
      return respond(requests.length, options.signal);
    } },
    cache: { async prepare() { return { async commit(row) { commits.push(row); return { ok: true }; } }; } },
    records: { async start() { return { id: 1, generation: 0, capturesRaw: () => false }; }, async finish(_handle, record) { records.push(record); } },
    clock: { now: () => 123000, setTimeout(fn, ms) { timers.set(++seq, { fn, ms }); return seq; }, clearTimeout(id) { timers.delete(id); } },
  });
  const done = executor.runBlockPort(port);
  port.onMessage.emit(open);
  return { port, done, open, events, commits, requests, records, timers };
}

test('D028 5a2d2fcf repair sends only unresolved original items within the dispatch budget', async () => {
  const line = ['訳ゼロ。', '訳一。', '訳二。'];
  for (const apiKind of ['responses', 'chat_completions']) for (const firstAccepted of [0, 1, 2]) for (const repairs of [true, false]) {
    const h = blockTransport(apiKind, (attempt) => {
      const text = attempt === 1 ? `${firstAccepted}\t${line[firstAccepted]}\n999\tunknown` : repairs
        ? line.flatMap((text, id) => id === firstAccepted ? [] : [`${id}\t${text}`]).join('\n') : 'invalid format';
      return Response.json(apiKind === 'responses' ? { output_text: text } : { choices: [{ message: { content: text } }] });
    });
    await h.done;
    assert.equal(h.requests.length, 2);
    assert.deepEqual(h.requests[1].items, h.open.items.filter(({ id }) => Number(id) !== firstAccepted));
    const final = h.events.at(-1);
    assert.equal(final.type, 'block.completed');
    assert.deepEqual(final.acceptedIds, repairs ? h.open.expectedIds : [String(firstAccepted)]);
    assert.deepEqual(final.missingIds, repairs ? [] : h.open.expectedIds.filter((id) => Number(id) !== firstAccepted));
    assert.deepEqual(h.commits.map(({ id }) => id).sort(), [...final.acceptedIds].sort());
  }
});

test('D028 5a2d2fcf an abort before the first line distinguishes user cancellation from the dispatch deadline', async () => {
  for (const mode of ['cancel', 'timeout']) {
    const h = blockTransport('chat_completions', (_attempt, signal) => new Promise((_resolve, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })));
    await waitForCondition(() => h.requests.length === 1, 'fixture request did not dispatch');
    if (mode === 'cancel') h.port.onMessage.emit({ ...h.open, type: 'block.cancel', reason: 'seek' });
    else {
      const timer = [...h.timers.values()].find(({ ms }) => ms === BLOCK_TIMEOUTS.firstLineMs);
      assert.ok(timer);
      timer.fn();
    }
    await h.done;
    await waitForCondition(() => h.records.length === 1, 'fixture diagnostic did not commit');
    assert.equal(h.records[0].outcome, mode === 'cancel' ? 'interrupted' : 'failed');
    assert.equal(h.records[0].reason, mode === 'cancel' ? 'seek' : 'first_line_timeout');
    if (mode === 'cancel') assert.deepEqual(h.events, []);
    else assert.equal(h.events.at(-1).type, 'block.failed');
    assert.equal(h.requests.length, 1);
    assert.deepEqual(h.commits, []);
  }
});

test('D029 05f37add 00920166 c27e5207 installation seeds missing settings without rewriting existing intent', async () => {
  for (const style of [undefined, '', 'Custom intent']) for (const reason of ['install', 'update']) {
    const disk = { myLanguage: 'ja', ...(style === undefined ? {} : { aiStyleGuide: style }) };
    const worker = createWorker(async () => { throw new Error('install made a provider call'); }, {}, true, disk);
    await worker.triggerInstalled({ reason });
    assert.equal(disk.myLanguage, 'ja');
    assert.equal(disk.aiStyleGuide, style ?? '');
    assert.equal(typeof disk.enabled, 'boolean');
  }
});
