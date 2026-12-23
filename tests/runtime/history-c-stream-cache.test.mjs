// [INPUT]: Real line parser, SSE reader, dispatch capacity and persisted cue cache.
// [OUTPUT]: D088–D091 and D096 partition, ownership and identity properties.
// [POS]: Deterministic exhaustive partitions and event-order models.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { prepareModuleGraph } from './helpers/esm-test-loader.mjs';
import { createIndexedDBHarness, IDBKeyRange } from './helpers/indexeddb-harness.mjs';
import { createTranslationDispatchCapacity } from '../../extension/src/content/translation_dispatch_capacity';
import { createTranslationPrefetchScheduler } from '../../extension/src/content/translation_prefetch_scheduler';
import { translationSourceVersion } from '../../extension/src/translationCacheKey';
import { permutations, plain, flush, provider, port, clock, waitFor } from './history-c-harness.mjs';
const graph = await prepareModuleGraph({ modules: {
  line: new URL('../../extension/src/background/translation_line_contract.ts', import.meta.url),
  sse: new URL('../../extension/src/background/provider_sse.ts', import.meta.url),
  cache: new URL('../../extension/src/background/translation_cache_commit.ts', import.meta.url),
  store: new URL('../../extension/src/background/translation_cache_store.ts', import.meta.url),
} });
const encoder = new TextEncoder();

test('D088 9f04b922 b1cc8754 0dab6f8e 931f342a all two-cut string partitions preserve first valid row and reject isolation', () => {
  const { modules: { line } } = graph.run();
  const texts = ['译文😀', '引号“甲”', 'path\\dir', '第一\\n第二', '甲\t乙'];
  for (const text of texts) for (const ending of ['\n', '\r\n']) {
    const wire = `99\tunknown${ending}0\t${text}${ending}0\tconflict${ending}1\t ${ending}bad${ending}1\t末句`;
    const expectedText = text.replaceAll('\\n', '\n').replaceAll('\t', ' ');
    for (let a = 0; a <= wire.length; a++) for (let b = a; b <= wire.length; b++) {
      const parser = new line.IncrementalLineParser();
      const acc = new line.LineAccumulator({ expectedIds: ['0','1'], items: [{ id: '0', text: 'Original.' }, { id: '1', text: 'Other.' }], sourceLanguage: 'en', targetLanguage: 'zh-Hans' });
      for (const chunk of [wire.slice(0,a), wire.slice(a,b), wire.slice(b)]) for (const row of parser.push(chunk).lines) acc.accept(row);
      for (const row of parser.finish().lines) acc.accept(row);
      const state = plain(acc.getState());
      assert.deepEqual(state.accepted, [{ id: '0', text: expectedText }, { id: '1', text: '末句' }], `${a}/${b}/${JSON.stringify(text)}/${JSON.stringify(ending)}`);
      assert.deepEqual(state.missingIds, []); assert.equal(state.counts.duplicate_id, 1); assert.equal(state.counts.unknown_id, 1); assert.equal(state.counts.empty, 1);
    }
  }
});

test('D089 6e2f549d every UTF8 byte cut preserves API terminal order; EOF and early return release readers', async () => {
  const { modules: { sse } } = graph.run();
  for (const api of ['chat_completions', 'responses']) for (const ending of ['\n', '\r\n', '\r']) {
    const frame = x => `data: ${JSON.stringify(x)}${ending}${ending}`;
    const delta = text => frame(api === 'responses' ? { type: 'response.output_text.delta', delta: text } : { choices: [{ delta: { content: text } }] });
    const terminal = api === 'responses' ? frame({ type: 'response.completed' }) : `data: [DONE]${ending}${ending}`;
    const bytes = encoder.encode(delta('0\t甲😀\n') + terminal + delta('late'));
    for (let cut = 0; cut <= bytes.length; cut++) {
      const body = new ReadableStream({ start(c) { c.enqueue(bytes.subarray(0,cut)); c.enqueue(bytes.subarray(cut)); c.close(); } });
      const events = []; for await (const event of sse.readStreamEvents(body, api, new AbortController().signal)) events.push(plain(event));
      assert.deepEqual(events, [{ kind: 'delta', text: '0\t甲😀\n' }, { kind: 'completed' }], `${api}/${JSON.stringify(ending)}/${cut}`); assert.equal(body.locked, false);
    }
    const body = new ReadableStream({ start(c) { c.enqueue(encoder.encode(delta('partial'))); c.close(); } });
    const events = []; for await (const event of sse.readStreamEvents(body, api, new AbortController().signal)) events.push(plain(event));
    assert.equal(events.at(-1).reason, 'unexpected_eof'); assert.equal(body.locked, false);
    for (const exit of ['abort', 'return']) {
      let cancelled = 0;
      const open = new ReadableStream({ start(c) { if (exit === 'return') c.enqueue(encoder.encode(delta('first'))); }, cancel() { cancelled++; } });
      const controller = new AbortController(), iterator = sse.readStreamEvents(open, api, controller.signal), pending = iterator.next();
      if (exit === 'abort') controller.abort();
      await pending; if (exit === 'return') await iterator.return();
      assert.equal(cancelled, 1); assert.equal(open.locked, false);
    }
  }
});

const playback = { mediaId: 'netflix:42', sourceTrackKey: 'en', sourceVersion: 'a'.repeat(64), sourceLanguage: 'en', targetLanguage: 'zh-Hans', styleGuide: 'natural' };
function cacheFixture() {
  const idb = createIndexedDBHarness(), time = clock();
  class TestDate extends Date { static now() { return time.now(); } }
  const { modules } = graph.run({ indexedDB:idb.indexedDB, IDBKeyRange, Date:TestDate });
  return { ...modules, idb, time, service:modules.cache.createTranslationCacheCommit() };
}

test('D090 8feb2970 54cfb8be 3c3d1e3b all commit/duplicate/conflict/clear permutations obey first-wins and generation fence', async () => {
  for (const order of permutations(['first','same','conflict','clear'])) {
    const h = cacheFixture(), identity = await h.cache.completeTranslationIdentity(playback, provider());
    const session = await h.service.prepare(identity); let winner = null, cleared = false;
    for (const action of order) {
      if (action === 'clear') { await h.store.clear(identity.mediaId); cleared = true; winner = null; }
      else {
        const text = action === 'conflict' ? '乙' : '甲';
        const result = await session.commit({ identity, id: '0', text, blockId: action, generation: 2, planRevision: 1 });
        if (cleared) assert.equal(result.reason, 'stale_generation', order.join(','));
        else if (winner !== null && winner !== text) assert.equal(result.reason, 'conflict');
        else { assert.equal(result.ok, true); winner ??= text; }
      }
      assert.deepEqual(plain(await h.service.read(identity)), winner === null ? [] : [{ id: '0', text: winner }], order.join(','));
    }
  }
});

test('D090 8feb2970 54cfb8be an identical recommit keeps the first persisted provenance and creation time', async () => {
  const candidates = [
    {blockId:'first-choice',generation:4,planRevision:7},
    {blockId:'other-choice',generation:9,planRevision:1},
    {blockId:'fresh-request',generation:2,planRevision:12},
  ];
  for (const order of permutations(candidates)) for (const replaceExisting of [undefined,true]) {
    const h = cacheFixture(), identity = await h.cache.completeTranslationIdentity(playback,provider());
    const firstAt = h.time.now(), text = '同一句译文😀';
    for (const [index, provenance] of order.entries()) {
      if (index) await h.time.tick(index * 17);
      const commit = await h.cache.createTranslationCacheCommit().prepare(identity);
      assert.deepEqual(plain(await commit.commit({identity,id:'0',text,...provenance,replaceExisting})),{ok:true,inserted:index === 0});
      const rows = h.idb.snapshot('bilayer-background').cues;
      assert.equal(rows.length,1);
      const [row] = rows;
      assert.deepEqual([row.cueId,row.text,row.provenance,row.createdAt,row.lastUsedAt], ['0',text,order[0],firstAt,h.time.now()]);
    }
    assert.deepEqual(plain(await h.service.read(identity)),[{id:'0',text}]);
  }
});
test('D091 e29a0132 b0cee721 lease release is idempotent and annotation cannot cross translation demand', async () => {
  for (const slots of [1,2,3]) for (const order of permutations(Array.from({ length: slots }, (_, i) => i))) {
    const capacity = createTranslationDispatchCapacity(slots); capacity.setTranslationDemand(true);
    const leases = await Promise.all(Array.from({ length: slots }, () => capacity.acquire('translation', () => true)));
    let translated = false, annotated = false, current = true;
    const next = capacity.acquire('translation', () => current).then(x => { translated = true; return x; });
    const ann = capacity.acquire('annotation', () => true).then(x => { annotated = true; return x; });
    await flush(); assert.equal(translated, false); assert.equal(annotated, false);
    leases[order[0]].release(); leases[order[0]].release(); await flush();
    const acquired = await next; assert.equal(translated, true); assert.equal(annotated, false);
    for (const index of order.slice(1)) { leases[index].release(); leases[index].release(); }
    acquired.release(); acquired.release(); await flush(); assert.equal(annotated, false);
    capacity.setTranslationDemand(false); const annotation = await ann; assert.ok(annotation); annotation.release(); capacity.dispose();
    assert.equal(await capacity.acquire('translation', () => true), null);
    current = false;
  }
});

test('D091 e29a0132 b0cee721 two live lanes own disjoint cues through either completion order and seek fences old ports', async () => {
  for (const order of [[0,1],[1,0]]) for (const step of [1.75,2,2.25]) {
    const time = clock(), sends = [], accepted = new Map(), rejected = [];
    const capacity = createTranslationDispatchCapacity(2);
    const scheduler = createTranslationPrefetchScheduler({ clock:time, capacity, maxInFlight:2,
      openPort() { const channel = port(); sends.push(channel); return channel; },
      getAccepted: (_identity, id) => accepted.get(id), onAccepted: (id, text, block) => { accepted.set(id,text); rejected.push([id,block]); }, onPrompt() {},
    });
    try {
      const source = Array.from({length:190}, (_,i) => ({ id:`cue-${i}`, text:`line ${i}`, start:37+i*step, end:37+i*step+0.75 }));
      scheduler.updatePlaybackHead(37);
      scheduler.updateContext({contextKey:'fixture', identity:{providerId:'fixture',model:'m',modelParametersKey:'{}'},
        sourceVersion:'a'.repeat(64),sourceLanguage:'en',targetLanguage:'zh-Hans',streamMode:'auto'}, source);
      await waitFor(() => sends.length === 2 && sends.every(({messages}) => messages.length));
      const [left,right] = sends.map(({messages}) => messages[0]);
      assert.notEqual(left.blockId, right.blockId);
      assert.equal(new Set([...left.expectedIds,...right.expectedIds]).size, left.expectedIds.length+right.expectedIds.length);
      for (const index of order) {
        const channel = sends[index], block = channel.messages[0];
        for (const id of block.expectedIds) channel.onMessage.fire({ ...block, type:'block.accepted', id, text:`译${id}`, acceptedAt:time.now() });
        channel.onMessage.fire({ ...block, type:'block.completed', acceptedIds:block.expectedIds, missingIds:[], timing:{} });
        await flush();
      }
      assert.equal(new Set(rejected.map(([id]) => id)).size, left.expectedIds.length + right.expectedIds.length);
      assert.ok(rejected.every(([id, block]) => block === (left.expectedIds.includes(id) ? left.blockId : right.blockId)));
      const oldCount = sends.length;
      scheduler.seek(37 + 100 * step);
      await waitFor(() => sends.length > oldCount);
      const live = sends.at(-1), old = live.messages[0];
      assert.equal(old.type,'block.open');
      scheduler.seek(37 + 150 * step);
      await waitFor(() => live.messages.some(({type,reason}) => type === 'block.cancel' && reason === 'seek'));
      const before = rejected.length;
      live.onMessage.fire({...old,type:'block.accepted',id:old.expectedIds[0],text:'旧',acceptedAt:time.now()});
      await flush(); assert.equal(rejected.length,before);
    } finally { scheduler.dispose(); }
    assert.equal(time.timers.size,0);
    const leases = await Promise.all([capacity.acquire('translation', () => true),capacity.acquire('translation', () => true)]);
    assert.ok(leases.every(Boolean)); leases.forEach((lease) => lease.release()); capacity.dispose();
  }
});
test('D091 e29a0132 b0cee721 synchronous port failures release live leases and retry the same cue', async () => {
  for (const fault of ['openPort','postMessage']) {
    const time = clock(), failures = [], opened = [], accepted = [];
    const capacity = createTranslationDispatchCapacity(1);
    let attempts = 0, disconnections = 0;
    const scheduler = createTranslationPrefetchScheduler({ clock:time, capacity, maxInFlight:1, openPort() {
      attempts++;
      if (attempts === 1 && fault === 'openPort') throw Error('open failure');
      const channel = port(), disconnect = channel.disconnect;
      channel.disconnect = () => { disconnections++; disconnect(); };
      if (attempts === 1 && fault === 'postMessage') channel.postMessage = () => { throw Error('post failure'); };
      opened.push(channel);
      return channel;
    }, getAccepted:() => undefined, onAccepted:(id,text) => accepted.push([id,text]), onPrompt() {}, onFailed:(ids) => failures.push(Array.from(ids)) });
    try {
      scheduler.updatePlaybackHead(37);
      scheduler.updateContext({contextKey:'fixture', identity:{providerId:'fixture',model:'m',modelParametersKey:'{}'},
        sourceVersion:'a'.repeat(64),sourceLanguage:'en',targetLanguage:'zh-Hans',streamMode:'auto'}, [{id:'cue',text:'line',start:37,end:38}]);
      await waitFor(() => failures.length === 1);
      assert.deepEqual(failures,[['cue']]);
      assert.equal(disconnections, Number(fault === 'postMessage'));
      const lease = await capacity.acquire('translation',() => true);
      assert.ok(lease); lease.release();
      await time.tick(29999); assert.equal(attempts,1);
      await time.tick(1);
      const retry = opened.at(-1), block = retry.messages[0];
      assert.equal(attempts,2); assert.deepEqual(block.expectedIds,['cue']);
      retry.onMessage.fire({...block,type:'block.accepted',id:'cue',text:'译',acceptedAt:time.now()});
      retry.onMessage.fire({...block,type:'block.completed',acceptedIds:['cue'],missingIds:[],timing:{}});
      await flush();
      assert.deepEqual(accepted,[['cue','译']]);
    } finally { scheduler.dispose(); capacity.dispose(); }
    assert.equal(time.timers.size,0);
  }
});
test('D096 f3166514 0c1eec35 complete timeline identity matches independent SHA and isolates every semantic mutation', async () => {
  for (const n of [1,2,4]) {
    const timeline = Array.from({ length: n }, (_, i) => ({ startMs: i*1000, endMs: i*1000+900, text: `字幕${i}😀` }));
    const expected = createHash('sha256').update(JSON.stringify(timeline.map(x => [x.startMs,x.endMs,x.text]))).digest('hex');
    assert.equal(await translationSourceVersion(timeline), expected);
    assert.equal(await translationSourceVersion(structuredClone(timeline)), expected);
    for (const mutation of [xs => { xs[0].text += '!'; }, xs => { xs[0].startMs++; }, xs => { xs[0].endMs++; }, xs => { xs.push({ startMs: n*1000, endMs: n*1000+1, text: 'new' }); }]) {
      const changed = structuredClone(timeline); mutation(changed); assert.notEqual(await translationSourceVersion(changed), expected);
    }
    const h = cacheFixture(), identity = await h.cache.completeTranslationIdentity({ ...playback, sourceVersion: expected }, provider());
    const session = await h.service.prepare(identity); await session.commit({ identity, id: '0', text: '译文', blockId: 'b', generation: 2, planRevision: 1 });
    for (const [field, value] of Object.entries(identity)) {
      const changed = { ...identity, [field]: `${value}-other` };
      assert.deepEqual(plain(await h.service.read(changed)), [], field);
    }
    const rotated = provider(); rotated.credential = 'rotated'; rotated.headers[0].value = 'rotated';
    assert.deepEqual(plain(await h.cache.completeTranslationIdentity({ ...playback, sourceVersion: expected }, rotated)), plain(identity));
    assert.deepEqual(plain(await h.service.read(identity)), [{ id: '0', text: '译文' }]);
  }
});
