// [INPUT]: Real block executor, provider transport and runtime worker fixtures.
// [OUTPUT]: D076–D079, D087, D092, D094 and D097 dispatch properties.
// [POS]: Historical pipeline regressions; independent network/cue observations.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { prepareModuleGraph } from './helpers/esm-test-loader.mjs';
import { createWorker, blockStream } from './helpers/translationWorkerHarness.mjs';
import { clock, deferred, executorFixture, flush, open, permutations, plain, provider, sse, completion, waitFor } from './history-c-harness.mjs';
const transportGraph = await prepareModuleGraph({ modules: { api: new URL('../../extension/src/background/provider_headers_transport.ts', import.meta.url) } });

test('D076 a983f29f finite transient retry budget and independent 15s/60s deadlines', async () => {
  for (const firstStatus of [200, 400, 401, 403, 408, 422, 429, 499, 500, 502, 599]) {
    const time = clock(), calls = [];
    const { modules: { api } } = transportGraph.run({ setTimeout: time.setTimeout, clearTimeout: time.clearTimeout });
    const transport = api.createProviderHeadersTransport({ runtime: { runtime: { getURL: () => 'moz-extension://test/' } }, fetcher: async (_url, options) => {
      calls.push(options); return new Response(`body-${calls.length}`, { status: calls.length === 1 ? firstStatus : 200 }); } });
    const result = await transport.requestText('https://fixture.invalid/models', 'GET', api.providerSnapshot(provider()), { signal: new AbortController().signal });
    const retries = firstStatus >= 500 && firstStatus <= 599 ? 1 : 0;
    assert.equal(calls.length, 1 + retries, `status ${firstStatus}`);
    assert.equal(result.content, `body-${1 + retries}`);
    assert.equal(time.timers.size, 0);
  }
  for (const phase of ['headers', 'body']) {
    const time = clock(); let signal;
    const { modules: { api } } = transportGraph.run({ setTimeout: time.setTimeout, clearTimeout: time.clearTimeout });
    const transport = api.createProviderHeadersTransport({ runtime: { runtime: { getURL: () => 'moz-extension://test/' } }, fetcher: async (_url, options) => {
      signal = options.signal;
      return phase === 'headers' ? new Promise(() => {}) : { status: 200, text: () => new Promise(() => {}) }; } });
    const pending = transport.requestText('https://fixture.invalid/models', 'GET', api.providerSnapshot(provider()), { retry: false, signal: new AbortController().signal });
    const failure = assert.rejects(pending, /timeout/);
    await waitFor(() => Boolean(signal)); await flush();
    const bound = phase === 'headers' ? 15000 : 60000;
    await time.tick(bound - 1); assert.equal(signal.aborted, false, phase);
    await time.tick(1); await failure; assert.equal(signal.aborted, true); assert.equal(time.timers.size, 0);
  }
  for (const outcome of ['complete','timeout','cancel']) {
    const time = clock(), received = [], caller = new AbortController();
    const { modules: { api } } = transportGraph.run({ setTimeout:time.setTimeout, clearTimeout:time.clearTimeout });
    const transport = api.createProviderHeadersTransport({ runtime:{runtime:{getURL:() => 'moz-extension://test/'}}, fetcher:async (_url,{signal}) => {
      const body = new ReadableStream({start(controller) {
        signal.addEventListener('abort',() => controller.error(signal.reason), {once:true});
        const bytes = new TextEncoder().encode('甲😀');
        for (const [delay, chunk] of [[14000,bytes.subarray(0,4)],[59000,bytes.subarray(4)]]) {
          time.setTimeout(() => { if (!signal.aborted) controller.enqueue(chunk); },delay);
        }
        if (outcome === 'complete') time.setTimeout(() => controller.close(),59999);
      }});
      return new Response(body);
    }});
    const pending = transport.requestText('https://fixture.invalid/models','GET',api.providerSnapshot(provider()),{
      retry:false, signal:caller.signal, onTextChunk:(chunk) => received.push(chunk),
    });
    const failed = outcome === 'complete' ? null : assert.rejects(pending, outcome === 'timeout' ? /timeout/ : /cancelled by caller/);
    await flush();
    await time.tick(14000); assert.deepEqual(received,['甲']);
    await time.tick(45999); assert.deepEqual(received,['甲','😀']);
    if (outcome === 'cancel') caller.abort(new Error('cancelled by caller'));
    await time.tick(1);
    if (failed) await failed;
    else assert.equal((await pending).content,'甲😀');
    assert.equal(time.timers.size,0);
  }
});

test('D077 fbc5e61a ab10a2cc 052e6cc7 overlapping credentials and header values leave final delivery and persisted cues unchanged', async () => {
  const specimens = [
    ['fixture-key','fixture-header','fixture-key','fixture-header'],
    ['12345','67890','12345','67890'],
    ['fixture-key','fixture-header','Bearer fixture-key','正文😀fixture-header尾'],
  ];
  for (const api of ['chat_completions','responses']) for (const streamed of [false,true]) for (const [key,header,first,second] of specimens) {
    const expected = [{id:'0',text:first},{id:'1',text:second}];
    const wire = expected.map(({id,text}) => `${id}\t${text}\n`).join('');
    const run = async (credential, value) => {
      const config = provider(api, streamed ? 'always' : 'never');
      config.credential = credential;
      config.headers[0].value = value;
      const h = executorFixture({config, respond:() => streamed ? sse(api,wire) : completion(api,wire)});
      h.start(); await h.done;
      assert.equal(h.requests.length,1);
      const headers = new Headers(h.requests[0].headers);
      assert.equal(headers.get('authorization'),`Bearer ${credential}`);
      assert.equal(headers.get('x-private'),value);
      const terminal = h.p.messages.at(-1);
      assert.equal(terminal.type,'block.completed');
      assert.deepEqual(terminal.acceptedIds,['0','1']);
      assert.deepEqual(terminal.missingIds,[]);
      const delivered = h.accepted().map(({id,text}) => ({id,text}));
      const identity = h.records[0].identity;
      const cached = plain(await h.modules.cache.createTranslationCacheCommit().read(identity));
      const rows = h.idb.snapshot('bilayer-background').cueEntries;
      assert.deepEqual(rows.map(({cueId,text}) => ({id:cueId,text})).sort((a,b) => a.id.localeCompare(b.id)),expected);
      assert.deepEqual(delivered,expected);
      assert.deepEqual(cached,expected);
      return {delivered,cached,identity};
    };
    assert.deepEqual(await run(key,header), await run('unrelated-key','unrelated-header'));
  }
});

test('D078 124e1ede 0c1eec35 931f342a every queued private/configuration change fences the physical request', async () => {
  const changes = [p => { p.credential = 'rotated'; }, p => { p.headers[0].value = 'rotated'; }, p => { p.headers[0].name = 'X-Other'; },
    p => { p.model = 'other'; }, p => { p.endpoint = 'https://other.invalid/v1/chat/completions'; }, p => { p.modelParameters = { temperature: 0.7 }; },
    p => { p.apiKind = 'responses'; p.endpoint = 'https://fixture.invalid/v1/responses'; }];
  for (const mutate of changes) {
    const config = provider(), gate = deferred(); let queued = false;
    const h = executorFixture({ config, beforeTransport: async () => { queued = true; await gate.promise; } });
    h.start(); await waitFor(() => queued); mutate(config); gate.resolve(); await h.done;
    assert.equal(h.requests.length, 0);
    assert.equal(h.p.messages.at(-1).reason, 'context_changed');
    assert.equal(h.accepted().length, 0);
  }
  for (const changed of [false,true]) {
    const config = provider('chat_completions','never'), gate = deferred();
    let guide = 'first', queued = false;
    const h = executorFixture({config, readSettings:async () => ({provider:config,aiStyleGuide:guide,aiContextCount:4}),
      beforeTransport:async () => { queued=true; await gate.promise; },
      respond:() => completion(config.apiKind,'0\t甲\n1\t乙\n') });
    h.start(); await waitFor(() => queued);
    if (changed) guide = 'updated';
    gate.resolve(); await h.done;
    assert.equal(h.requests.length,Number(!changed));
    assert.equal(h.p.messages.at(-1).type,changed ? 'block.failed' : 'block.completed');
    if (changed) assert.equal(h.p.messages.at(-1).reason,'context_changed');
  }
});

test('D079 fee839c2 0c1eec35 sender/frame/media/private gates reject before network or cache', async () => {
  for (const change of [s => { s.id = 'foreign'; }, s => { s.frameId = 1; }, s => { s.tab.incognito = true; }, s => { s.tab.url = 'https://www.netflix.com/browse'; }]) {
    const calls = [];
    const worker = createWorker(async (...args) => { calls.push(args); return blockStream(['0\t译文']); });
    const sender = structuredClone(worker.blockSender); change(sender);
    const channel = worker.connectBlock(sender); channel.open();
    await flush(); await new Promise(setImmediate);
    assert.equal(calls.length, 0, JSON.stringify(sender)); assert.equal(channel.accepted().length, 0);
    assert.equal((worker.idbSnapshot()?.cues ?? []).length, 0);
    channel.disconnect();
  }
  const calls = [];
  const worker = createWorker(async (...args) => { calls.push(args); return blockStream(['0\t译文']); });
  const channel = worker.connectBlock(); channel.open({ mediaId: 'netflix:43' });
  await waitFor(() => channel.response?.ok === false || channel.messages.some(({ type }) => type === 'block.failed'));
  assert.equal(calls.length, 0); channel.disconnect();
  const valid = worker.connectBlock();
  valid.open({ blockId: 'authorized-control' });
  await waitFor(() => valid.accepted().some(({ blockId, text }) => blockId === 'authorized-control' && text === '译文'));
  assert.equal(calls.length, 1);
  valid.disconnect();
});

test('D087 95c6609f 8feb2970 0c1eec35 envelope validity and Unicode source boundaries precede transport', async () => {
  const mutations = [b => { b.items = []; b.expectedIds = []; }, b => { b.sourceVersion = 'A'.repeat(64); }, b => { b.items[1].id = '0'; b.expectedIds[1] = '0'; },
    b => { b.items[0].id = 'x\ny'; b.expectedIds[0] = 'x\ny'; }, b => { b.targetLanguage = ''; }, b => { b.items[0].text = ' '; },
    b => { b.expectedIds.reverse(); }, b => { b.sourceTrackKey = ''; }, b => { b.contextBefore = [{ source: '', translation: 'a' }]; }];
  for (const mutate of mutations) { const h = executorFixture(), b = open(); mutate(b); h.start(b); await h.done; assert.equal(h.requests.length, 0); assert.equal(h.p.messages.at(-1).reason, 'invalid_block'); }
  for (const total of [3999, 4000, 4001]) {
    const h = executorFixture(), b = open({ items: [{ id: '0', text: '😀'.repeat(total - 1) }, { id: '1', text: 'a' }] });
    h.start(b); await h.done;
    assert.equal(h.requests.length > 0, total <= 4000, `code points ${total}`);
    if (total <= 4000) {
      const payload = JSON.parse(h.requests[0].body.messages.at(-1).content);
      assert.deepEqual(Object.keys(payload).sort(), ['contextBefore', 'items', 'sourceLanguage', 'targetLanguage']);
      assert.equal(payload.items[0].text, b.items[0].text, 'whole cue stays intact');
    }
  }
  for (const glyph of ['a','界','😀','\\']) for (const targetBytes of [39999,40000,40001]) {
    const empty = { sourceLanguage:'en',targetLanguage:'zh-Hans',contextBefore:[],items:[{id:'0',text:''}] };
    const overhead = Buffer.byteLength(JSON.stringify(empty));
    const unit = Buffer.byteLength(JSON.stringify(glyph))-2;
    const remainder = targetBytes-overhead;
    const text = glyph.repeat(Math.floor(remainder/unit))+'a'.repeat(remainder%unit);
    const b = open({items:[{id:'0',text}],expectedIds:['0']});
    assert.equal(Buffer.byteLength(JSON.stringify({...empty,items:b.items})),targetBytes);
    const h = executorFixture({ config:provider('chat_completions','never'), respond:() => completion('chat_completions','0\t甲\n') });
    h.start(b); await h.done;
    assert.equal(h.requests.length,Number(targetBytes <= 40000), `${glyph}/${targetBytes}`);
    if (targetBytes <= 40000) assert.equal(JSON.parse(h.requests[0].body.messages.at(-1).content).items[0].text,text);
    else assert.equal(h.p.messages.at(-1).reason,'invalid_block');
  }
});

test('D092 76f5b6d1 f3166514 API and stream mode matrix has a single capability fallback', async () => {
  for (const api of ['chat_completions', 'responses']) for (const mode of ['auto', 'always', 'never']) for (const status of [400, 401, 429]) {
    const config = provider(api, mode);
    const h = executorFixture({ config, respond: count => count === 1 && mode !== 'never' ? new Response(status === 400 ? 'stream unsupported' : 'failure', { status }) : completion(api, '0\t译零\n1\t译一\n') });
    h.start(); await h.done;
    assert.equal(h.requests.length, mode === 'auto' && status === 400 ? 2 : 1, `${api}/${mode}/${status}`);
    const first = h.requests[0]; assert.equal(first.url.endsWith(api === 'responses' ? '/responses' : '/chat/completions'), true);
    assert.equal(first.body.stream === true, mode !== 'never');
    const payload = api === 'responses' ? JSON.parse(first.body.input) : JSON.parse(first.body.messages.at(-1).content);
    assert.deepEqual(payload.items, open().items);
    assert.equal(payload.targetLanguage, 'zh-Hans');
    if (h.requests.length === 2) { assert.equal('stream' in h.requests[1].body, false); assert.deepEqual(h.accepted().map(x => x.text), ['译零', '译一']); }
    if (mode !== 'never' && !(mode === 'auto' && status === 400)) assert.equal(h.accepted().length, 0);
  }
});

test('D094 c0549bd9 each reachable preparation suspension obeys the deadline from port creation and cancels before dispatch', async () => {
  const phases = ['await_open', 'read_settings', 'resolve_context', 'cache_prepare', 'cache_policy', 'transport_queue', 'before_dispatch'];
  for (const phase of phases) for (const action of ['timeout', 'cancel']) {
    const blocked = deferred();
    let reached = false;
    const suspend = () => { reached = true; return blocked.promise; };
    const h = executorFixture({ readSettings: phase === 'read_settings' ? suspend : undefined,
      resolveContext: phase === 'resolve_context' ? suspend : undefined,
      beforeTransport: phase === 'transport_queue' ? suspend : undefined,
      startRecord: phase === 'before_dispatch' ? suspend : undefined,
      readCachePolicy: phase === 'cache_policy' ? suspend : undefined,
      beforeTransaction: phase === 'cache_prepare' ? ({ stores }) => {
        if (stores.length === 1 && stores[0] === 'meta') return suspend();
      } : undefined });
    const enteredAt = h.time.now();
    await h.time.tick(137);
    if (phase !== 'await_open') {
      h.start();
      await waitFor(() => reached);
    }
    assert.deepEqual([...h.time.timers.values()].map(({at}) => at), [enteredAt + 10000], `${phase}/${action}`);
    if (action === 'timeout') {
      await h.time.tick(9862);
      assert.equal(h.p.messages.filter(({type}) => type === 'block.failed').length, 0);
      await h.time.tick(1);
    } else if (phase === 'await_open') h.p.disconnect();
    else {
      h.p.onMessage.fire({ ...open({ generation: 1 }), type: 'block.cancel', reason: 'seek' });
      await flush();
      assert.equal(h.time.timers.size, 1, `stale cancel at ${phase}`);
      h.p.onMessage.fire({ ...open(), type: 'block.cancel', reason: 'seek' });
    }
    await flush();
    assert.equal(h.time.timers.size, 0, `terminal timer at ${phase}/${action}`);
    await h.done;
    // A late prepare completion can finish its diagnostic handle without changing the already settled port.
    if (phase === 'before_dispatch') blocked.resolve();
    await waitFor(() => h.records.length === 1);
    const record = h.records[0];
    const reason = action === 'timeout' ? 'prepare_timeout' : phase === 'await_open' ? 'port_disconnected' : 'seek';
    assert.equal(record.stage, phase === 'cache_policy' ? 'cache_prepare' : phase);
    assert.equal(record.reason, reason);
    const terminal = h.p.messages.filter(({type}) => type === 'block.failed' || type === 'block.completed');
    assert.deepEqual(terminal.map(({reason}) => reason), action === 'timeout' ? ['prepare_timeout'] : []);
    if (phase === 'cache_prepare' || phase === 'cache_policy' || phase === 'transport_queue') blocked.resolve();
    await flush();
    assert.equal(h.requests.length, 0);
    assert.equal(h.records.length, 1);
    assert.equal(h.time.timers.size, 0);
  }
});

test('D094 c0549bd9 queued transport aborts settle before either occupied lane is released', async () => {
  for (const order of permutations([0, 1])) {
    const occupied = [deferred(), deferred()], calls = [], stages = [];
    const { modules: { api } } = transportGraph.run();
    const transport = api.createProviderHeadersTransport({ runtime: { runtime: { getURL: () => 'moz-extension://fixture/' } }, fetcher: async (_url, { body }) => {
      const id = Number(body);
      calls.push(id);
      if (id < occupied.length) await occupied[id].promise;
      return new Response(String(id));
    } });
    const controllers = Array.from({ length: 5 }, () => new AbortController());
    const promises = controllers.map(({signal}, id) => transport.request(provider().endpoint, 'POST', api.providerSnapshot(provider()), {
      body: String(id), signal, lane: 'translation', onStage: (stage) => stages.push([id, stage]),
    }));
    const rejected = [2, 3].map((id) => assert.rejects(promises[id], /queue cancelled/));
    await flush();
    assert.deepEqual(calls, [0,1]);
    assert.deepEqual(stages, controllers.map((_, id) => [id, 'transport_queue']));
    for (const index of order) {
      controllers[index + 2].abort(new Error('queue cancelled'));
      await flush();
      assert.deepEqual(calls, [0,1]);
      await rejected[index];
    }
    occupied[order[0]].resolve();
    await promises[order[0]];
    assert.equal(await (await promises[4]).text(), '4');
    occupied[order[1]].resolve();
    await promises[order[1]];
    assert.deepEqual(calls, [0,1,4]);
  }
});

test('D097 931f342a initial and repair context share one 0..4 quota and only gaps are repaired', async () => {
  const contextBefore = Array.from({ length: 4 }, (_, i) => ({ source: `source-${i}`, translation: `target-${i}` }));
  for (const limit of [0, 1, 2, 3, 4]) {
    const config = provider('chat_completions', 'never');
    const h = executorFixture({ config, readSettings: async () => ({ provider: config, aiStyleGuide: '', aiContextCount: limit }),
      respond: count => completion(config.apiKind, count === 1 ? '0\t译零\n' : '1\t译一\n') });
    h.start(open({ contextBefore })); await h.done;
    const payloads = h.requests.map(x => JSON.parse(x.body.messages.at(-1).content));
    const attempts = h.records[0].upstreamAttempts;
    assert.deepEqual(attempts.map(({ kind, itemCount, dispatched }) => [kind, itemCount, dispatched]), [['initial',2,true], ['repair',1,true]]);
    assert.equal(payloads.length, 2); assert.deepEqual(payloads[0].contextBefore, limit ? contextBefore.slice(-limit) : []);
    assert.deepEqual(payloads[1].items.map(x => x.id), ['1']);
    assert.ok(payloads.every(x => x.contextBefore.length + (x.acceptedTranslations?.length ?? 0) <= limit));
    assert.deepEqual(h.accepted().map(x => x.id), ['0', '1']);
  }
  let limit = 4, queued = false; const gate = deferred(), config = provider();
  const h = executorFixture({ config, readSettings: async () => ({ provider: config, aiStyleGuide: '', aiContextCount: limit }), beforeTransport: async () => { queued = true; await gate.promise; } });
  h.start(open({ contextBefore })); await waitFor(() => queued); limit = 0; gate.resolve(); await h.done;
  assert.equal(h.requests.length, 0); assert.equal(h.p.messages.at(-1).reason, 'context_changed');
});

test('D100 6e2f549d diagnostic attempts track real fetches and never credit a fenced dispatch', async () => {
  for (const first of ['all','partial','unsupported','fenced']) {
    const config = provider('chat_completions', first === 'unsupported' ? 'auto' : 'never');
    const h = executorFixture({ config, beforeTransport: first === 'fenced' ? async () => {config.credential = 'changed';} : undefined,
      respond: (number) => first === 'unsupported' && number === 1 ? new Response('stream unsupported', { status: 400 })
        : completion('chat_completions', first === 'partial' ? number === 1 ? '0\t甲\n' : '1\t乙\n' : '0\t甲\n1\t乙\n') });
    h.start(open({ blockId:`${first}-batch`, subtitleRange:{firstIndex:0,lastIndex:1,startMs:0,endMs:1000} }));
    await h.done;
    assert.equal(h.records.length, 1);
    const record = h.records[0];
    assert.equal(record.blockId, `${first}-batch`);
    assert.equal(record.mediaId, 'netflix:42');
    assert.deepEqual(record.expectedIds, ['0','1']);
    const expected = ({all:['initial'],partial:['initial','repair'],unsupported:['initial','stream_fallback'],fenced:[]})[first];
    const dispatched = record.upstreamAttempts.filter(({dispatched}) => dispatched);
    assert.deepEqual(dispatched.map(({kind}) => kind), expected);
    assert.equal(h.requests.length, expected.length);
    assert.ok(dispatched.every((attempt) => Number.isFinite(attempt.dispatchedAt)));
    if (first === 'fenced') assert.equal(h.p.messages.at(-1).reason, 'context_changed');
  }
});
