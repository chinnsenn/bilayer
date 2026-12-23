// [INPUT]: Runtime module loader and IndexedDB fixture; real executor, transport and cue cache.
// [OUTPUT]: Deterministic clock, event port and isolated production execution fixture.
// [POS]: D073–D108 property test support; only browser/network IO is substituted.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { prepareModuleGraph } from './helpers/esm-test-loader.mjs';
import { createIndexedDBHarness, IDBKeyRange } from './helpers/indexeddb-harness.mjs';
import { waitForCondition } from './helpers/test-wait.mjs';
export const plain = value => JSON.parse(JSON.stringify(value));
export const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
export const waitFor = predicate => waitForCondition(predicate, 'history-c observable state did not arrive');
export function deferred() { let resolve, reject; const promise = new Promise((r, j) => { resolve = r; reject = j; }); return { promise, resolve, reject }; }
export function permutations(xs) { return xs.length ? xs.flatMap((x, i) => permutations(xs.filter((_, j) => j !== i)).map(tail => [x, ...tail])) : [[]]; }
export function clock() {
  let now = 2_000_000_000_000, id = 0; const timers = new Map();
  return { now: () => now, timers, setTimeout(fn, ms) { const key = ++id; timers.set(key, { fn, at: now + ms }); return key; }, clearTimeout(key) { timers.delete(key); },
    async tick(ms) { const end = now + ms; for (;;) { const next = [...timers].filter(([, x]) => x.at <= end).sort((a,b) => a[1].at-b[1].at)[0]; if (!next) break; now = next[1].at; timers.delete(next[0]); next[1].fn(); await flush(); } now = end; await flush(); } };
}
export function port() {
  const event = () => { const listeners = new Set(); return { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn), fire: x => { for (const fn of [...listeners]) fn(x); } }; };
  const onMessage = event(), onDisconnect = event(), messages = [];
  return { onMessage, onDisconnect, messages, postMessage: value => messages.push(plain(value)), disconnect: () => onDisconnect.fire() };
}
export const provider = (apiKind = 'chat_completions', streamMode = 'always') => ({ id: 'fixture', name: 'Fixture', model: 'm', apiKind, streamMode,
  endpoint: `https://fixture.invalid/v1/${apiKind === 'responses' ? 'responses' : 'chat/completions'}`, credential: 'synthetic-key', headers: [{ name: 'X-Private', value: 'synthetic-header' }], modelParameters: {} });
export const open = (patch = {}) => ({ type: 'block.open', contextKey: 'netflix:42', generation: 2, planRevision: 1, blockId: 'block',
  identity: { providerId: 'fixture', model: 'm', modelParametersKey: '{"temperature":0.2}' }, mediaId: 'netflix:42', sourceTrackKey: 'en', sourceVersion: 'a'.repeat(64),
  sourceLanguage: 'en', targetLanguage: 'zh-Hans', items: [{ id: '0', text: 'Original zero.' }, { id: '1', text: 'Original one.' }], expectedIds: ['0', '1'], contextBefore: [], ...patch });
export function completion(api, text) { return new Response(JSON.stringify(api === 'responses' ? { output_text: text } : { choices: [{ message: { content: text } }] }), { headers: { 'Content-Type': 'application/json' } }); }
export function sse(api, text) { return new Response((api === 'responses' ? `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: text })}\n\ndata: {"type":"response.completed"}\n\n` : `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`), { headers: { 'Content-Type': 'text/event-stream' } }); }
const graph = await prepareModuleGraph({ modules: {
  executor: new URL('../../extension/src/background/translation_block_executor.ts', import.meta.url),
  transport: new URL('../../extension/src/background/provider_headers_transport.ts', import.meta.url),
  cache: new URL('../../extension/src/background/translation_cache_commit.ts', import.meta.url),
  store: new URL('../../extension/src/background/translation_cache_store.ts', import.meta.url),
} });
export function executorFixture({ config = provider(), respond, readSettings, resolveContext, beforeTransport, beforeTransaction, readCachePolicy, startRecord, capture = true } = {}) {
  const time = clock(), idb = createIndexedDBHarness({ beforeTransaction });
  class TestDate extends Date { static now() { return time.now(); } }
  const { modules } = graph.run({ indexedDB: idb.indexedDB, IDBKeyRange, Date: TestDate, setTimeout: time.setTimeout, clearTimeout: time.clearTimeout });
  const requests = [], records = [], p = port();
  const cache = modules.cache.createTranslationCacheCommit({ policy: readCachePolicy ? { read: readCachePolicy } : undefined });
  const transport = modules.transport.createProviderHeadersTransport({ runtime: { runtime: { getURL: path => `moz-extension://fixture/${path}` } },
    fetcher: async (url, options) => { requests.push({ url, body: JSON.parse(options.body), headers: options.headers }); return respond ? respond(requests.length, options) : sse(config.apiKind, '0\t译零\n1\t译一\n'); } });
  const wrapped = { request: async (...args) => { if (beforeTransport) { args[3].onStage?.('transport_queue'); await beforeTransport(args[3]); } return transport.request(...args); } };
  const executor = modules.executor.createTranslationBlockExecutor({ clock: time, cache, transport: wrapped,
    readSettings: readSettings ?? (async () => ({ provider: config, aiStyleGuide: '', aiContextCount: 4 })),
    resolveContext: resolveContext ?? (async b => ({ mediaId: b.mediaId, sourceTrackKey: b.sourceTrackKey, sourceVersion: b.sourceVersion, subtitleRange: null })),
    records: { start: async () => { await startRecord?.(); return { id: 1, generation: 0, capturesRaw: () => capture }; },
      finish: async (_handle, record) => records.push(plain(record)) } });
  const done = executor.runBlockPort(p);
  return { time, idb, modules, config, cache, requests, records, p, done, start(message = open()) { p.onMessage.fire(message); }, accepted: () => p.messages.filter(x => x.type === 'block.accepted') };
}
