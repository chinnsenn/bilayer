// [INPUT]: Production Vue diagnostics controller, extension message router client and Vue host fixture.
// [OUTPUT]: D081, D102 and D108 page and detail order properties.
// [POS]: Controlled message interleavings with independent observations of loaded rows and selection.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { markRaw } from 'vue';
import { prepareModuleGraph } from './helpers/esm-test-loader.mjs';
import { createDom } from './helpers/domFixture.mjs';
import { clock, deferred, flush, plain, waitFor } from './history-c-harness.mjs';
const graph = await prepareModuleGraph({ modules: {
  diagnostics: new URL('../../ui/src/settings/usage/useDiagnostics.ts', import.meta.url), host: new URL('./helpers/vueHost.ts', import.meta.url),
  page: new URL('../../ui/src/settings/groups/DataGroup.vue', import.meta.url),
}, stubs: [
  { specifier: '../context', code: `import { ref } from 'vue'; export const useSettingsContext = () => ({ store: { settings: ref(null), providers: ref([]) }, drawerDiagnostic: ref(null), consumeDrawerDiagnostic: () => null });` },
  { specifier: 'i18next-vue', code: `export const useTranslation = () => ({ t: (key) => key });` },
  { specifier: '@/components/soft/BlButton.vue', code: `import { h } from 'vue'; export default { inheritAttrs: false, setup: (_, {attrs,slots}) => () => h('button', attrs, slots.default?.()) };` },
  { specifier: /(?:BlNotice|BlConfirmDialog|GroupHeader|CurrentPlayback)\.vue$/, code: `export default () => null;` },
  { specifier: '../usage/DiagnosticsPanel.vue', code: `import { h } from 'vue'; export default {
    inheritAttrs: false, props: ['diagnostics', 'historyVisible'], emits: ['open', 'update:historyVisible', 'navigate'], setup: (p,{emit}) => () => [
      h('button', { 'data-history-toggle': '', onClick: () => emit('update:historyVisible', true) }),
      p.historyVisible ? h('input', { 'data-diagnostic-search': '' }) : null,
      ...(p.historyVisible ? p.diagnostics.list.value.summaries : []).map(({id}) => h('button', { 'data-diagnostic-id': id, onClick: () => emit('open', String(id)) })),
    ], };` },
  { specifier: '../usage/DiagnosticDetail.vue', code: `import { h } from 'vue'; export default { inheritAttrs: false, emits: ['back', 'enableCapture', 'navigate', 'openRelated'], setup: (_, {emit}) => () => [
    h('h2', { 'data-diagnostic-detail-heading': '' }), h('button', { 'data-diagnostic-back': '', onClick: () => emit('back') }),
  ] };` },
] });
const queryType = 'BILAYER_QUERY_RAW_DIAGNOSTICS';
const detailType = 'BILAYER_GET_RAW_DIAGNOSTIC';
const counts = { all: 2, pending: 0, normal: 2, abnormal: 0 };
const base = (patch = {}) => ({ ok: true, generation: 2, version: 5, records: [{id:2, label:'two'}, {id:1, label:'one'}], total: 2, counts, matchingCounts: counts, ...patch });

function mount(renderPage = false) {
  const time = clock(), sent = [], messages = new Set();
  const targets = () => {
    const handlers = new Map();
    return { addEventListener(type, listener) { if (!handlers.has(type)) handlers.set(type, new Set()); handlers.get(type).add(listener); },
      removeEventListener(type, listener) { handlers.get(type)?.delete(listener); }, dispatch(type, target) { for (const fn of handlers.get(type) ?? []) fn({ target }); } };
  };
  let active, root;
  const window = { setTimeout: time.setTimeout, ...targets() };
  const document = { ...createDom().document, defaultView: window, ...targets(), get activeElement() {
    return active && (active === outside || root?.contains(active)) ? active : document.body;
  } };
  const scroll = { value: 0 };
  class BrowserDate extends Date { static now() { return time.now(); } }
  const browser = { runtime: { id:'fixture', onMessage:{ addListener(fn) { messages.add(fn); }, removeListener(fn) { messages.delete(fn); } },
    sendMessage(message) { const gate = deferred(); sent.push({ message:plain(message), reply:gate.resolve }); return gate.promise; } } };
  const { modules, context } = graph.run({ document, window, browser, Date: BrowserDate, setTimeout: time.setTimeout, clearTimeout: time.clearTimeout,
    scrollY: 0, scrollTo: ({ top }) => { scroll.value = top; context.scrollY = top; } });
  const { host: { Host, createHostRenderer }, diagnostics: { useDiagnostics } } = modules;
  class FocusHost extends Host {
    ownerDocument = document;
    style = {};
    constructor(tag) { super(tag); markRaw(this); }
    getAttribute(key) { return this.props[key] === undefined ? null : String(this.props[key]); }
    focus() { active = this; document.dispatch('focusin', this); }
    contains(node) { return this === node || this.children.some((child) => child.contains(node)); }
    querySelectorAll(selector) {
      const [, attribute, value] = /^\[([^=\]]+)(?:="([^"]+)")?\]$/.exec(selector) ?? [];
      const match = attribute && this.props[attribute] !== undefined && (value === undefined || String(this.props[attribute]) === value);
      return [...(match ? [this] : []), ...this.children.flatMap((child) => child.querySelectorAll(selector))];
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  }
  const outside = new FocusHost('outside');
  document.body = new FocusHost('body'); document.documentElement = new FocusHost('html');
  let controller;
  const app = createHostRenderer(FocusHost).createApp(renderPage ? modules.page.default : { setup() { controller = useDiagnostics(); return () => null; } });
  root = new FocusHost('root'); app.mount(root);
  return { controller, time, sent, root, document, outside, scroll, setScroll(top) { context.scrollY = top; }, close: () => app.unmount(), broadcast(change, sender = 'fixture') {
    for (const receive of messages) receive({ type:'BILAYER_DIAGNOSTICS_CHANGED', generation:2, ...change }, { id:sender });
  } };
}

test('D081 15d96d7f stale cursor recovers at most once while transport failures preserve loaded rows', async () => {
  for (const first of ['stale','foreign-version','transport']) for (const recovered of [false,true]) {
    const h = mount(), d = h.controller;
    try {
      const cursor = { generation:2, version:5, beforeAt:42, beforeId:1, limit:100, search:'', filter:'all' };
      h.sent[0].reply(base({nextCursor:cursor})); await flush();
      const pending = d.loadMore();
      assert.equal(h.sent[1].message.type, queryType);
      assert.deepEqual(h.sent[1].message.cursor, cursor);
      h.sent[1].reply(first === 'stale' ? {ok:false,errorCode:'stale_cursor'} : first === 'foreign-version' ? base({version:6,records:[{id:3}]}) : {ok:false,errorCode:'unavailable'});
      if (first !== 'transport') {
        await waitFor(() => h.sent.length === 3);
        assert.equal(h.sent[2].message.cursor ?? null, null);
        h.sent[2].reply(recovered ? base({version:6,records:[{id:4}],nextCursor:null}) : {ok:false,errorCode:'stale_cursor'});
      }
      await pending;
      assert.equal(d.loading.value, false);
      assert.deepEqual(Array.from(d.list.value.summaries, ({id}) => id), first === 'transport' ? [2,1] : recovered ? [4] : []);
      assert.equal(h.sent.length, first === 'transport' ? 2 : 3);
      assert.equal(d.notice.value?.key, first === 'transport' || !recovered ? 'diagnosticsQueryFailed' : undefined);
    } finally { h.close(); }
  }
});

test('D102 40c1d699 loaded diagnostics reconcile only on a committed event or one expiry and retain reading range', async () => {
  for (const kind of ['start','finish','clear']) for (const withExpiry of [true,false]) {
    const h = mount(), d = h.controller;
    try {
      h.sent[0].reply(base({nextExpiryAt:withExpiry ? h.time.now()+50 : null})); await flush();
      h.broadcast({version:10,kind:'start',changedIds:[99]}, 'foreign');
      h.broadcast({version:4,kind:'finish',changedIds:[1]});
      await h.time.tick(49);
      assert.equal(h.sent.length, 1);
      h.broadcast({version:6,generation:kind === 'clear' ? 3 : 2,kind,changedIds:kind === 'start' ? [99] : [1]});
      await waitFor(() => h.sent.length === 2);
      assert.equal(h.sent[1].message.view, 'status');
      const generation = kind === 'clear' ? 3 : 2;
      const status = base({generation,version:6,records:[],nextExpiryAt:withExpiry ? h.time.now()+20 : null});
      h.sent[1].reply(status);
      if (kind === 'finish') {
        await waitFor(() => h.sent.length === 3);
        assert.equal(h.sent[2].message.view, 'summaries');
        assert.deepEqual(h.sent[2].message.ids, [1]);
        h.sent[2].reply({...status, matched:[{id:1,label:'updated'}, {id:99,label:'new'}]});
      }
      await flush();
      assert.equal(d.hasUpdates.value, kind === 'start');
      assert.deepEqual(Array.from(d.list.value.summaries, ({label}) => label), kind === 'clear' ? [] : ['two', kind === 'finish' ? 'updated' : 'one']);
      const before = h.sent.length;
      await h.time.tick(19); assert.equal(h.sent.length, before);
      await h.time.tick(1);
      if (withExpiry) {
        assert.equal(h.sent.length, before + 1);
        h.sent[before].reply({...status, nextExpiryAt:null}); await flush();
        if (h.sent.length === before + 2) h.sent.at(-1).reply({...status, nextExpiryAt:null});
      }
      await flush(); const after = h.sent.length;
      await h.time.tick(600000); assert.equal(h.sent.length, after);
    } finally { h.close(); }
  }
  for (const remaining of [1,1000]) {
    const h = mount(), d = h.controller;
    try {
      h.sent[0].reply(base({nextExpiryAt:h.time.now()+remaining})); await flush();
      const clearing = d.clearAll(); h.sent[1].reply({ok:false,errorCode:'storage_unavailable'}); await clearing;
      assert.equal(d.notice.value?.key,'diagnosticsClearFailed');
      assert.deepEqual(Array.from(d.list.value.summaries, ({id}) => id), [2,1]);
      await h.time.tick(remaining-1); assert.equal(h.sent.length,2);
      await h.time.tick(1); assert.equal(h.sent[2].message.view,'status');
      h.sent[2].reply(base({records:[],nextExpiryAt:null})); await flush();
      if (h.sent.length === 4) h.sent[3].reply(base({matched:[],nextExpiryAt:null}));
      await flush(); const count = h.sent.length;
      await h.time.tick(600000); assert.equal(h.sent.length,count);
    } finally { h.close(); }
  }
});

function detailResponse(result, id) {
  if (result === 'valid') return {ok:true,generation:2,version:5,record:{id,marker:`detail-${id}`}};
  if (result === 'foreign-generation') return {ok:true,generation:3,version:5,record:{id}};
  return {ok:false,errorCode:result};
}

test('D108 39841c3b 47aa1cf3 f02150d6 only current detail replies can publish and failure reasons remain distinct', async () => {
  for (const newest of ['valid','not_found','unavailable','stale_cursor','foreign-generation']) for (const order of ['old-first','new-first','returned']) {
    const h = mount(), d = h.controller;
    try {
      h.sent[0].reply(base()); await flush();
      const old = d.selectRecord(1), latest = d.selectRecord(2);
      assert.deepEqual(h.sent.slice(1).map(({message}) => [message.type,message.id,message.generation]), [[detailType,1,2],[detailType,2,2]]);
      assert.equal(d.detailState.value, 'loading');
      if (order === 'returned') d.clearDetail();
      if (order === 'new-first') { h.sent[2].reply(detailResponse(newest,2)); await latest; }
      h.sent[1].reply(detailResponse('valid',1)); await old;
      if (order !== 'new-first') {
        assert.equal(d.detailState.value, order === 'returned' ? 'idle' : 'loading');
        h.sent[2].reply(detailResponse(newest,2)); await latest;
      }
      const expected = order === 'returned' ? 'idle' : newest === 'valid' ? 'success' : newest === 'unavailable' ? 'error' : 'unavailable';
      assert.equal(d.detailState.value, expected);
      assert.equal(d.detail.value?.marker, expected === 'success' ? 'detail-2' : undefined);
      assert.equal(d.selectedId.value, order === 'returned' ? null : '2');
      if (expected === 'error') {
        const retry = d.retryDetail(); assert.equal(d.detailState.value,'loading');
        h.sent[3].reply(detailResponse('valid',2)); await retry;
        assert.equal(d.detail.value.marker, 'detail-2');
      }
      assert.deepEqual(Array.from(d.list.value.summaries, ({id}) => id), [2,1]);
    } finally { h.close(); }
  }
});

test('D108 39841c3b 47aa1cf3 f02150d6 detail focus respects departure and restores the originating row and scroll', async () => {
  for (const departure of ['stay','focusin','pointerdown','blur']) for (const available of [false,true]) {
    const h = mount(true);
    const find = (attr) => h.root.querySelector(attr);
    try {
      await waitFor(() => h.sent.length === 1);
      h.sent[0].reply(base({ records: [] })); await flush();
      find('[data-history-toggle]').props.onClick();
      await waitFor(() => h.sent.length === 2);
      h.sent[1].reply(base()); await flush();
      const trigger = find('[data-diagnostic-id="1"]');
      assert.ok(trigger);
      h.setScroll(271);
      trigger.focus(); trigger.props.onClick();
      await waitFor(() => h.sent.length === 3);
      await flush();
      const fallback = find('[data-diagnostic-back]');
      assert.ok(fallback);
      assert.ok(h.document.activeElement === fallback, 'the loading fallback must own focus');
      assert.equal(h.scroll.value, 0);
      if (departure === 'focusin') h.outside.focus();
      if (departure === 'pointerdown') h.document.dispatch('pointerdown', h.outside);
      if (departure === 'blur') h.document.defaultView.dispatch('blur', fallback);
      h.sent[2].reply(detailResponse(available ? 'valid' : 'not_found', 1)); await flush();
      if (available) {
        const heading = find('[data-diagnostic-detail-heading]');
        assert.ok(heading);
        const expected = departure === 'stay' ? heading : departure === 'focusin' ? h.outside : h.document.body;
        assert.ok(h.document.activeElement === expected, `detail focus after ${departure}: ${h.document.activeElement?.tag}`);
      } else assert.equal(find('[data-diagnostic-detail-heading]'), null);
      find('[data-diagnostic-back]').props.onClick();
      await waitFor(() => h.sent.length === 4);
      h.sent[3].reply(base({ records: available ? [{id:1}] : [] })); await flush();
      const returned = find(available ? '[data-diagnostic-id="1"]' : '[data-diagnostic-search]');
      assert.ok(returned);
      assert.ok(h.document.activeElement === returned, 'return must focus the originating row or search');
      assert.equal(h.scroll.value, 271);
    } finally { h.close(); }
  }
});
