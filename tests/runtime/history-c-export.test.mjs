// [INPUT]: Production export pipeline, diagnostics controller, and deterministic WebExtension/DOM ports.
// [OUTPUT]: D085 and D093 payload, timeout, and fallback properties.
// [POS]: Executes the browser-side Safari contract without launching Safari or a signed app.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { prepareModuleGraph } from './helpers/esm-test-loader.mjs';
import { clock, flush, plain, waitFor } from './history-c-harness.mjs';

const scope = new URL('../../ui/src/settings/usage/', import.meta.url);
const createGraph = (browser) => prepareModuleGraph({ modules: { export: new URL('exportAll.ts', scope) }, plugins: [{
  name: `history-c-export-target-${browser}`, enforce: 'pre', transform(source, id) {
    if (id.endsWith('/exportAll.ts')) return source.replaceAll('import.meta.env.BROWSER', JSON.stringify(browser));
  },
}] });
const [safari, chromium] = await Promise.all([createGraph('safari'), createGraph('chrome')]);
const buffer = new TextEncoder();

function browserPort(graph, handler) {
  const time = clock(), downloads = [], revoked = [], messages = [], urls = new Map(), children = new Set();
  const document = {
    createElement(tag) { assert.equal(tag, 'a'); const node = { click() {
      assert.ok(children.has(node)); downloads.push({ filename: node.download, hidden: node.hidden, blob: urls.get(node.href) });
    }, remove() { children.delete(node); } }; return node; },
    body: { append(node) { children.add(node); } },
  };
  class BrowserURL extends URL {
    static createObjectURL(blob) { const url = `blob:fixture:${urls.size + 1}`; urls.set(url, blob); return url; }
    static revokeObjectURL(url) { assert.ok(urls.delete(url), 'a live URL may be revoked once only'); revoked.push(url); }
  }
  class BrowserDate extends Date { static now() { return time.now(); } }
  const browser = handler ? { runtime: { sendNativeMessage(host, body, reply) {
    assert.equal(host, 'com.chinnsenn.bilayer'); messages.push(plain(body)); handler(body, reply);
  } } } : undefined;
  const { modules } = graph.run({ document, URL: BrowserURL, Date: BrowserDate, setTimeout: time.setTimeout, clearTimeout: time.clearTimeout, browser });
  return { api: modules.export, time, downloads, revoked, messages, children };
}

test('D085 c3487f3f ed4bfec8 63b8e338 2f979cd3 04c0d5fc ab24b56d fallback sends exact UTF-8 bytes and name before its one delayed revocation', async () => {
  for (const [target, graph] of [['safari', safari], ['chrome', chromium]]) for (const mode of ['shareable','raw']) {
    const h = browserPort(graph);
    for (const token of ['漢字😀', 'line\n"\\', 'é\u0301']) {
      const text = JSON.stringify({body: token.repeat(12)});
      const filename = h.api.exportFilename(new Date('2000-02-29T00:00:01.000Z'), mode);
      assert.equal(filename, `bilayer-diagnostics-${mode}-2000-02-29-00-00-01.json`);
      if (target === 'safari') h.api.downloadBlob(filename, text);
      else assert.equal(await h.api.downloadJson(filename, text), 'downloaded');
      const event = h.downloads.at(-1);
      assert.deepEqual([event.filename, event.hidden, event.blob.type], [filename, true, target === 'safari' ? 'application/octet-stream' : 'application/json']);
      assert.deepEqual(new Uint8Array(await event.blob.arrayBuffer()), buffer.encode(text));
      assert.equal(h.children.size, 0);
    }
    assert.equal(h.downloads.length, 3);
    if (target === 'safari') { await h.time.tick(59999); assert.deepEqual(h.revoked, []); await h.time.tick(1); }
    else await h.time.tick(0);
    assert.equal(h.revoked.length, 3);
    await h.time.tick(60001);
    assert.equal(h.revoked.length, 3); assert.equal(h.time.timers.size, 0);
  }
});

test('D093 d69a7c7a 8895a2af f3fbbd3a handoff preserves UTF-8 across chunk boundaries and requires the correct staged acknowledgements', async () => {
  const boundary = 256 * 1024;
  const success = { begin: 'ready', append: 'appended', commit: 'handed_off' };
  for (const mode of ['raw','shareable']) for (const offset of [-1,0,1]) for (const token of ['😀','漢','\\"\n']) {
    const text = 'x'.repeat(boundary + offset) + token + 'y'.repeat(boundary);
    const held = [];
    const h = browserPort(safari, (body, reply) => { if (body.op === 'commit') held.push(reply); else reply({ok:true,status:success[body.op]}); });
    const filename = h.api.exportFilename(new Date(0), mode);
    let settled = false;
    const pending = h.api.downloadJson(filename, text).then((value) => { settled = true; return value; });
    await waitFor(() => held.length === 1);
    assert.equal(settled, false);
    const chunks = h.messages.filter(({op}) => op === 'append').map(({chunk}) => chunk);
    assert.ok(chunks.length >= 2);
    assert.deepEqual(h.messages.map(({op}) => op), ['begin', ...chunks.map(() => 'append'), 'commit']);
    assert.ok(h.messages.every((message) => message.action === 'saveDiagnostics' && message.filename === filename));
    assert.equal(h.messages[0].totalChars, text.length);
    assert.equal(h.messages.at(-1).totalBytes, buffer.encode(text).byteLength);
    assert.equal(chunks.join(''), text);
    assert.deepEqual(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))), Buffer.from(text));
    assert.ok(chunks.every((chunk) => chunk.isWellFormed() && chunk.length <= boundary + 1));
    held[0]({ok:true,status:'handed_off'});
    assert.equal(await pending, 'handed_off'); assert.equal(h.downloads.length, 0); assert.equal(h.time.timers.size, 0);
  }
  const reasons = { wrong_ack:'rejected', missing_ack:'rejected', unwritable:'rejected', host_unavailable:'host', no_app_group:'app_group', too_large:'too_large', timeout:'timeout' };
  for (const point of ['begin','append','commit']) for (const [failure, reason] of Object.entries(reasons)) {
    let lateReply;
    const h = browserPort(safari, (body, reply) => {
      if (body.op !== point) { reply({ok:true,status:success[body.op]}); return; }
      lateReply = reply;
      if (failure === 'wrong_ack') reply({ok:true,status:'saved'});
      else if (failure === 'missing_ack') reply({ok:true});
      else if (failure !== 'timeout') reply({ok:false,errorCode:failure});
    });
    const rejected = assert.rejects(h.api.downloadJson('bilayer-diagnostics-raw-2000-01-01-00-00-00.json', '😀x'), (error) =>
      error.code === 'handoff' && error.reason === reason);
    await flush(); assert.equal(h.messages.at(-1).op, point);
    if (failure === 'timeout') { await h.time.tick(19999); assert.equal(h.time.timers.size, 1); await h.time.tick(1); }
    await rejected;
    const count = h.messages.length;
    lateReply({ok:true,status:success[point]});
    await flush(); assert.equal(h.messages.length, count); assert.equal(h.time.timers.size, 0); assert.deepEqual(h.downloads, []);
  }
  const noHost = browserPort(safari);
  await assert.rejects(noHost.api.downloadJson('bilayer-diagnostics-raw-2000-01-01-00-00-00.json', '{}'), { code:'handoff', reason:'unavailable' });
  assert.deepEqual(noHost.downloads, []);
});

test('D101 contract b25a22da export client assembles Unicode snapshots and rejects mismatched continuations', async () => {
  const { api } = browserPort(chromium);
  for (const mode of ['raw','shareable']) for (const cut of [-1,0,1]) {
    const scope = {filter:'all',count:1,...(mode === 'raw' ? {search:'漢'} : {hasSearch:true})};
    const snapshot = {schemaVersion:2,generation:3,version:10,exportedAt:new Date(0).toISOString(),scope,
      ...(mode === 'shareable' ? {exportMode:mode} : {}),records:[{body:'a😀漢\\\n'}]};
    const text = JSON.stringify(snapshot), offset = text.indexOf('😀') + 1 + cut;
    const metadata = {ok:true,schemaVersion:2,snapshotId:'frozen',totalChars:text.length,generation:3,version:10,scope};
    const head = {...metadata,offset:0,chunk:text.slice(0,offset),nextCursor:'frozen:1'};
    const tail = {...metadata,offset,chunk:text.slice(offset),nextCursor:null};
    const rejected = [
      {snapshotId:'other'}, {generation:4}, {version:11}, {offset:offset-1}, {totalChars:text.length+1},
      {scope:{...scope,count:2}}, {chunk:tail.chunk.slice(1)}, {nextCursor:'frozen:1'}, {ok:false,errorCode:'export_expired'},
    ];
    for (const mutate of [null,...rejected]) {
      const requests = [];
      const result = api.collectSnapshot(async (message) => {
        requests.push(plain(message));
        return requests.length === 1 ? head : {...tail,...mutate};
      },{filter:'all',search:' 漢 '},'fixture',mode);
      if (mutate) await assert.rejects(result,{code:mutate.errorCode === 'export_expired' ? 'expired' : 'export'});
      else assert.deepEqual(JSON.parse(await result),snapshot);
      assert.deepEqual(requests,[{clientId:'fixture',filter:'all',search:'漢',mode},{clientId:'fixture',cursor:'frozen:1'}]);
    }
  }
});
