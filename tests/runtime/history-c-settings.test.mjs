// [INPUT]: Background installation, migration, provider mutations, settings transfer and live Vue stores.
// [OUTPUT]: D080, D098 and D103–D107 regression properties.
// [POS]: WebExtension storage and runtime replies are controlled at the I/O boundary.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { createBackgroundSettings } from '../../extension/src/background/background_settings';
import { createProviderMutations } from '../../extension/src/background/provider_mutations';
import { migrateStorage } from '../../extension/src/background/storage_schema';
import { createContentSettings, createDefaultSettings } from '../../extension/src/settingsDefaults';
import { createTmdbCredentialHandler, createTmdbCredentialSettings } from '../../extension/src/background/tmdb_credential_settings';
import { createIndexedDBHarness } from './helpers/indexeddb-harness.mjs';
import { exportNonSecretSettings, parseAndValidateSettingsImport as parse, prepareImportedSettingsUpdate } from '../../extension/src/settingsTransfer';
import { prepareModuleGraph } from './helpers/esm-test-loader.mjs';
import { importFile, importFixture } from './history-c-import.mjs';
import { assertAtomicImport, replayImportFailure } from './history-c-import-replay.mjs';
import { deferred, flush, permutations, plain, provider, waitFor } from './history-c-harness.mjs';

test('TMDB credentials are write-only in settings and key rotation retires the active permission and requests', async () => {
  const { indexedDB } = createIndexedDBHarness();
  vi.stubGlobal('indexedDB', indexedDB);
  const disk = { aiGlossarySources: ['wikidata'] };
  const origins = ['https://api.themoviedb.org/*'];
  const original = '123456789abcdeffedcba98765432100';
  const replacement = 'fixture.TMDBReadAccessToken.value';
  const requests = [];
  let granted = false;
  const runtime = {
    storage: { local: {
      get: async (defaults) => ({ ...defaults, ...disk }),
      set: async (patch) => Object.assign(disk, patch),
    } },
    permissions: {
      contains: async (request) => { assert.deepEqual(request.origins, origins); return granted; },
      remove: async (request) => { assert.deepEqual(request.origins, origins); granted = false; return true; },
    },
  };
  const settings = createTmdbCredentialSettings(runtime);
  settings.onTmdbApiKeyChanged(() => { for (const request of requests) request.abort(); });
  const settingsUrl = 'extension://fixture/settings.html';
  const topLevel = { id: 'fixture', url: settingsUrl, frameId: 0 };
  const drawer = { id: 'fixture', url: settingsUrl + '?drawer=1#grant', frameId: 2 };
  const handle = createTmdbCredentialHandler({ settings,
    isSettingsSender: (sender) => sender.id === 'fixture' && sender.url?.split('?')[0] === settingsUrl,
    authorizeDrawer: async (sender) => ({ ok: sender === drawer }),
  });
  const send = (action, extra = {}, sender = topLevel) => handle({ type: 'BILAYER_TMDB_CREDENTIAL', action, ...extra }, sender);
  try {
    for (const sender of [{ ...topLevel, id: 'other' }, { ...topLevel, url: 'https://www.netflix.com/watch/42' }, { ...drawer }]) {
      assert.deepEqual(await send('save', { key: original }, sender), { ok: false, errorCode: 'configuration' });
      assert.deepEqual(await send('status', {}, sender), { ok: false, errorCode: 'configuration' });
    }
    assert.deepEqual(await send('enable'), { ok: false, errorCode: 'missing_key' });
    assert.deepEqual(await send('save', { key: 'Bearer ' + replacement }, drawer), { ok: false, errorCode: 'invalid_key' });
    assert.deepEqual(await send('save', { key: original }, drawer), { ok: true, configured: true, enabled: false, authorized: false });
    assert.deepEqual(await send('status'), { ok: true, configured: true, enabled: false, authorized: false });
    assert.equal(await settings.readTmdbApiKey(), '');
    assert.deepEqual(await send('enable'), { ok: false, errorCode: 'permission' });
    granted = true;
    assert.deepEqual(await send('enable'), { ok: true, configured: true, enabled: true, authorized: true });
    assert.deepEqual(disk.aiGlossarySources, ['wikidata', 'tmdb']);
    assert.equal(await settings.readTmdbApiKey(), original);
    assert.deepEqual(Object.keys(disk), ['aiGlossarySources']);
    const content = createContentSettings({ ...disk, tmdbApiKey: original }, 'en');
    const backup = exportNonSecretSettings({ ...disk, tmdbApiKey: original }, new Date(0));
    assert.ok(!JSON.stringify({ content, backup }).includes(original));
    const oldRequest = new AbortController(); requests.push(oldRequest);
    assert.deepEqual(await send('save', { key: replacement }), { ok: true, configured: true, enabled: false, authorized: false });
    assert.equal(oldRequest.signal.aborted, true);
    assert.equal(granted, false);
    assert.deepEqual(disk.aiGlossarySources, ['wikidata']);
    assert.equal(await settings.readTmdbApiKey(), '');
    granted = true;
    await send('enable');
    assert.equal(await settings.readTmdbApiKey(), replacement);
    const newRequest = new AbortController(); requests.push(newRequest);
    assert.deepEqual(await send('remove'), { ok: true, configured: false, enabled: false, authorized: false });
    assert.equal(newRequest.signal.aborted, true);
    assert.equal(granted, false);
    assert.equal(await settings.readTmdbApiKey(), '');
    assert.deepEqual(disk.aiGlossarySources, ['wikidata']);
  } finally { vi.unstubAllGlobals(); }
});

const ui = (path) => new URL(`../../ui/src/${path}`, import.meta.url);
const graph = await prepareModuleGraph({ modules: {
  settings: ui('composables/useSettingsStore.ts'), dialog: ui('settings/services/serviceDialog.ts'), permission: ui('settings/services/permissions.ts'),
} });

test('D080 73c3fa5a installer waits for schema and fills only absent values', async () => {
  for (const reason of ['install', 'update', 'browser_update']) for (const complete of [false, true]) for (const initialized of [false, true]) {
    const preserved = { enabled:false, aiContextCount:0, providers:[], myLanguage:'ja', onboardingCompleted:complete };
    const disk = { ...structuredClone(preserved), ...(initialized ? {storageSchemaVersion:3} : {}) };
    const gate = deferred(), opened = [], writes = [];
    let readDefaults = false;
    const runtime = {
      runtime: { getURL: (path) => `fixture:${path}` }, i18n: { getUILanguage: () => 'en-US' }, tabs: { create: ({url}) => opened.push(url) },
      storage: { local: {
        get(keys, reply) { readDefaults ||= keys.includes('enabled'); reply(Object.fromEntries(keys.filter((key) => key in disk).map((key) => [key, disk[key]]))); },
        set(patch, reply) { writes.push(patch); const finish = () => { Object.assign(disk, patch); reply(); };
          if ('storageSchemaVersion' in patch) void gate.promise.then(finish); else finish(); },
      } },
    };
    const boot = createBackgroundSettings({runtime}).onInstalled({reason});
    if (!initialized) {
      await waitFor(() => writes.length === 1);
      assert.equal(readDefaults, false);
      assert.deepEqual(opened, []);
      disk.myLanguage = 'de';
      preserved.myLanguage = 'de';
      gate.resolve();
    }
    await boot;
    assert.equal(readDefaults, true);
    assert.deepEqual(Object.keys(writes.at(-1)).sort(), Object.keys(createDefaultSettings('en-US')).filter((key) => !(key in preserved)).sort());
    for (const [key, value] of Object.entries(preserved)) assert.deepEqual(disk[key], value);
    assert.deepEqual(opened, reason === 'install' && !complete ? ['fixture:onboarding.html'] : []);
  }
});

test('D098 contract 9bbec9dd eb693c55 migration failure retains its previous version and replays safely', async () => {
  for (const version of [undefined,1,2,3]) for (const failure of ['read','secondSubtitle','storageSchemaVersion']) {
    const original = { storageSchemaVersion:version, secondSubtitle:{kind:'native', legacy:'en'}, providers:[{id:'p'}], enabled:false };
    const disk = structuredClone(original), attempts = [];
    let fail = true;
    const storage = { async get(keys) { if (fail && failure === 'read') throw Error('io'); return Object.fromEntries(keys.map((key) => [key,disk[key]])); },
      async set(patch) { const field = Object.keys(patch)[0]; attempts.push(field); if (fail && field === failure) throw Error('io'); Object.assign(disk, patch); } };
    const shouldFail = failure === 'read' || !(version >= 2) || (version === 2 && failure === 'storageSchemaVersion');
    if (shouldFail) await assert.rejects(migrateStorage({storage}), /io/);
    else await migrateStorage({storage});
    assert.equal(disk.storageSchemaVersion, shouldFail || version >= 3 ? version : 3);
    assert.deepEqual(attempts, version >= 3 || failure === 'read' ? [] : version === 2 ? ['storageSchemaVersion'] : failure === 'secondSubtitle' ? ['secondSubtitle'] : ['secondSubtitle','storageSchemaVersion']);
    fail = false;
    await migrateStorage({storage});
    assert.deepEqual(disk, version >= 3 ? original : version === 2 ? {...original, storageSchemaVersion:3} : {...original, storageSchemaVersion:3, secondSubtitle:{kind:'native'}});
    const before = attempts.length;
    await migrateStorage({storage});
    assert.equal(attempts.length, before);
  }
});

function settingsPort(initial = {}) {
  const reads = [], writes = [], mutations = [], listeners = new Set();
  const browser = {
    storage: { local: {
      get() { const gate = deferred(); reads.push(gate); return gate.promise; },
      set(patch) { const gate = deferred(); writes.push({...gate, patch:plain(patch)}); return gate.promise; },
    }, onChanged: { addListener: (fn) => listeners.add(fn), removeListener: (fn) => listeners.delete(fn) } },
    runtime: { sendMessage(message) { const gate = deferred(); mutations.push({...gate, message:plain(message)}); return gate.promise; } },
  };
  const store = graph.run({browser}).modules.settings.createSettingsStore();
  return { store, reads, writes, mutations, listeners, ready: () => reads.at(-1).resolve({...createDefaultSettings('en-US'), ...initial}),
    external(patch) { for (const fn of listeners) fn(Object.fromEntries(Object.entries(patch).map(([key,newValue]) => [key,{newValue}])), 'local'); } };
}

test('D103 47aa1cf3 3c3d1e3b cbf89a96 queued patches honor external ownership and failed reads and writes remain recoverable', async () => {
  for (const readOk of [false,true]) for (const external of [false,true]) for (const stop of [false,true]) {
    const h = settingsPort({enabled:true, aiContextCount:1});
    h.store.start();
    try {
      assert.equal(h.store.readState.value, 'loading');
      assert.equal(await h.store.apply({enabled:false}), false);
      if (!readOk) {
        h.reads[0].reject(Error('read')); await flush();
        assert.equal(h.store.readState.value,'failed'); assert.equal(h.store.settings.value,null);
        const recovery = h.store.reload(); h.ready(); await recovery;
      } else { h.ready(); await flush(); }
      assert.equal(h.store.readState.value,'ready');
      h.store.setSavedToastPaused(true);
      const first = h.store.apply({enabled:false, aiContextCount:2});
      const queued = h.store.apply((current) => ({aiContextCount:current.aiContextCount+1}));
      await waitFor(() => h.writes.length === 1);
      assert.equal(h.store.settings.value.enabled,false);
      if (external) h.external({enabled:false,aiContextCount:3});
      if (stop) h.store.stop();
      h.writes[0].reject(Error('write')); assert.equal(await first,false);
      await waitFor(() => h.writes.length === 2);
      assert.deepEqual(h.writes[1].patch,{aiContextCount:external ? 4 : 2});
      assert.equal(h.store.settings.value.enabled,!external);
      h.writes[1].resolve(); assert.equal(await queued,true);
      if (stop) { assert.equal(h.store.writeState.value,null); assert.equal(h.listeners.size,0); }
      else if (!external) {
        assert.equal(h.store.writeState.value,'unsaved');
        const retry = h.store.retryPending(); await waitFor(() => h.writes.length === 3);
        assert.deepEqual(h.writes[2].patch,{enabled:false}); h.writes[2].resolve(); assert.equal(await retry,true);
      } else { assert.equal(h.store.writeState.value,'saved'); assert.equal(await h.store.retryPending(),false); }
    } finally { h.store.stop(); }
  }
});

test('D104 9f2c6ba5 bdb10f6c 61720f21 transfer rejects invalid files as a whole and routes local provider selection separately', async () => {
  const wrap = (settings, schemaVersion = 1) => ({format:'bilayer-settings',schemaVersion,settings});
  const invalid = [['providers',[]],['credential','secret'],['headers',{}],['unknown',0],['aiContextCount',-1],['aiContextCount',5],
    ['aiContextCount',0.5],['secondSubtitle',{kind:'ai',trackKey:'forbidden'}],['aiProviderId','../x'],
    ['aiGlossaryInferenceEnabled','true'],['aiGlossaryPlotEnabled','true'],['tmdbApiKey','fixture']];
  for (const enabled of [false,true]) for (const [key,value] of invalid) for (const settings of [{enabled,[key]:value},{[key]:value,enabled}]) {
    const result = parse(JSON.stringify(wrap(settings)));
    assert.equal(result.ok,false,key); assert.equal('settings' in result,false);
  }
  for (const version of [null,0,3,'1']) assert.equal(parse(JSON.stringify(wrap({enabled:true},version))).ok,false);
  const base = createDefaultSettings('en-US');
  const exported = exportNonSecretSettings(base, new Date(0));
  assert.deepEqual(exported.settings.providers, []);
  const withSecret = exportNonSecretSettings({...base,providers:[provider()],credential:'secret'},new Date(0));
  assert.equal(JSON.stringify(withSecret).includes('secret'), false);
  assert.equal(withSecret.settings.providers[0].credentialRedacted, true);
  assert.equal(parse(JSON.stringify(exported)).ok,true);
  assert.equal(exported.settings.aiGlossaryInferenceEnabled,false);
  assert.equal(exported.settings.aiGlossaryPlotEnabled,false);
  const glossaryExport = exportNonSecretSettings({...base,aiGlossaryInferenceEnabled:true,aiGlossaryPlotEnabled:true}, new Date(0));
  const glossaryImport = parse(JSON.stringify(glossaryExport));
  assert.equal(glossaryImport.settings.aiGlossaryInferenceEnabled,true);
  assert.equal(glossaryImport.settings.aiGlossaryPlotEnabled,true);
  for (const id of ['', 'missing', 'fixture']) {
    const result = parse(JSON.stringify(wrap({enabled:false,aiProviderId:id})));
    assert.equal(result.ok,true);
    assert.deepEqual(prepareImportedSettingsUpdate(result.settings,[provider()]), {
      update:id === 'fixture' ? {enabled:false,aiProviderId:id} : {enabled:false}, skippedProviderId:id === 'missing',
    });
  }
  const h = settingsPort({enabled:true,providers:[provider()]}); h.store.start(); h.ready(); await flush();
  try {
    h.store.setSavedToastPaused(true);
    assert.equal(await h.store.apply({enabled:false,providers:[provider()]}),false);
    assert.equal(await h.store.apply({aiProviderId:'fixture'}),false);
    const select = h.store.selectProvider('fixture');
    await waitFor(() => h.mutations.length === 1);
    assert.deepEqual(h.mutations[0].message.operation,{kind:'select',id:'fixture'}); assert.deepEqual(h.writes,[]);
    h.mutations[0].resolve({ok:false,errorCode:'storage_unavailable'}); assert.equal(await select,false);
    assert.equal(h.store.settings.value.enabled,true);
    const retry = h.store.retryPending(); await waitFor(() => h.mutations.length === 2); h.mutations[1].resolve({ok:true});
    assert.equal(await retry,true);
    assert.deepEqual(h.writes,[]);
  } finally { h.store.stop(); }
});

test('D104 9f2c6ba5 bdb10f6c 61720f21 the import card reaches real storage only after validation and confirmation', async () => {
  for (const [input, notice] of [[new Error('file read'), 'settingsTransferReadFailed'], ['{', 'settingsTransferErrJson'],
    [importFile({enabled:false,providers:[]}), 'settingsTransferErrSecrets'], [importFile({enabled:false,aiContextCount:9}), 'settingsTransferErrInvalidValue']]) {
    const h = await importFixture();
    try {
      await h.stage(input);
      assert.ok(h.notice()?.startsWith(notice));
      assert.equal(h.dialog(), undefined);
      assert.deepEqual(h.writes, []);
      assert.deepEqual(h.messages, []);
      assert.deepEqual(h.read(['enabled','aiProviderId']),{enabled:true,aiProviderId:'a'});
    } finally { h.close(); }
  }
  for (const glyph of ['a','界','😀']) for (const delta of [-1,0,1]) {
    const text = importFile({enabled:false}).replace(/^{/, '{"exportedAt":"",');
    const remaining = 512*1024 - Buffer.byteLength(text) + delta;
    const unit = Buffer.byteLength(glyph);
    const filled = text.replace('"exportedAt":""', `"exportedAt":"${glyph.repeat(Math.floor(remaining / unit))}${'a'.repeat(remaining % unit)}"`);
    assert.equal(Buffer.byteLength(filled),512*1024+delta);
    const h = await importFixture();
    try {
      await h.stage(filled);
      assert.equal(Boolean(h.dialog()), delta <= 0);
      if (h.dialog()) await h.cancel();
      assert.deepEqual(h.writes, []);
      assert.deepEqual(h.messages, []);
    } finally { h.close(); }
  }
  for (const [selected, failure] of [['missing',null], ['b',null], ['b','provider'], [undefined,'provider']]) {
    const h = await importFixture(failure);
    try {
      await h.stage(importFile({enabled:false, ...(selected ? {aiProviderId:selected} : {})}));
      assert.ok(h.dialog());
      assert.deepEqual(h.writes, []);
      await h.confirm();
      if (failure) {
        assert.equal(h.dialog()?.props.error,'settingsTransferSaveFailed');
        assert.equal(h.store.settings.value.enabled,true);
        assert.deepEqual(h.read(['enabled','aiProviderId']),{enabled:true,aiProviderId:'a'});
        assert.deepEqual(h.writes.map(({stage,ok}) => [stage,ok]), [[failure,false]]);
        h.releaseFailure();
        await h.confirm();
      }
      assert.equal(h.dialog(),undefined);
      assert.equal(h.notice(), selected === 'missing' ? 'settingsTransferImportDoneSkippedProvider' : 'settingsTransferImportDone');
      assert.deepEqual(h.read(['enabled','aiProviderId']),{enabled:false,aiProviderId:selected === 'b' ? 'b' : 'a'});
      assert.deepEqual(h.writes.filter(({ok}) => ok), [{
        stage:'provider',
        patch: { enabled:false, ...(selected === 'b' ? { aiProviderId:'b' } : {}) },
        ok:true,
      }]);
      assert.deepEqual(h.messages.map(({operation}) => operation.kind), failure ? ['importSettings','importSettings'] : ['importSettings']);
      assert.deepEqual(h.read(['providers']).providers.map(({id}) => id),['a','b']);
    } finally { h.close(); }
  }
});
test('D104 a failed mixed import preserves both persistent fields and retries as a single worker write', async () => {
  assertAtomicImport(await replayImportFailure());
});

test('D105 70bdea8a 61720f21 service edits match a serial model through all operation orders and a failed first write', async () => {
  const operations = [{kind:'select',id:'b'},{kind:'remove',id:'b'},{kind:'patch',id:'a',patch:{name:'edited'}},{kind:'add',provider:{...provider(),id:'c'}}];
  for (const order of permutations(operations)) for (const fail of [false,true]) {
    let disk = {providers:[{...provider(),id:'a'},{...provider(),id:'b'}], aiProviderId:'a'};
    let reads = 0, writes = 0;
    const gate = deferred();
    const runtime = {runtime:{}, storage:{local:{get(_keys,reply) { reads++; reply(structuredClone(disk)); },
      set(patch,reply) { const n = ++writes; const finish = () => { if (n === 1 && fail) runtime.runtime.lastError = {message:'io'}; else disk = structuredClone(patch); reply(); delete runtime.runtime.lastError; }; if (n === 1) void gate.promise.then(finish); else finish(); },
    }}};
    const api = createProviderMutations({runtime,isAllowedSender:({id}) => id === 'fixture'});
    assert.equal((await api.handle({operation:order[0]},{id:'foreign'})).ok,false); assert.equal(reads,0);
    const pending = order.map((operation,id) => api.handle({operation},{id:'fixture',tab:{id}}).then(({ok}) => ok, () => 'io'));
    await waitFor(() => writes === 1); assert.equal(reads,1); gate.resolve();
    const ids = new Set(['a','b']); let selected = 'a', name = provider().name;
    const expected = order.map((op,index) => {
      if (index === 0 && fail) return 'io';
      if (op.kind === 'patch') name = 'edited';
      if (op.kind === 'add') ids.add('c');
      if (op.kind === 'remove') { ids.delete('b'); if (selected === 'b') selected = 'a'; }
      if (op.kind === 'select') { if (!ids.has('b')) return false; selected = 'b'; }
      return true;
    });
    assert.deepEqual(await Promise.all(pending),expected);
    assert.deepEqual(disk.providers.map(({id}) => id),[...ids]); assert.equal(disk.aiProviderId,selected);
    assert.equal(disk.providers.find(({id}) => id === 'a').name,name);
  }
});

function servicePort(kind = 'browser') {
  const grants = [], messages = [];
  const api = { permissions:{request(request) { const gate = deferred(); grants.push({...gate,request:plain(request)}); return gate.promise; }},
    runtime:{sendMessage(message,callback) { const gate = deferred(); if (kind === 'chrome') void gate.promise.then(callback); messages.push({...gate,message:plain(message)}); return kind === 'browser' ? gate.promise : undefined; }} };
  const {modules} = graph.run({[kind]:api});
  const editor = modules.dialog.useServiceDialog(() => 'other');
  editor.open({...provider(),modelParameters:{temperature:0.2,top_p:null,max_tokens:null}});
  return {editor,grants,messages,permission:modules.permission};
}

test('D106 065bb714 47aa1cf3 d798cb99 discovery is single flight and only the current draft can settle', async () => {
  for (const phase of ['permission','reply']) for (const oldFirst of [false,true]) for (const ok of [false,true]) {
    const {editor,grants,messages} = servicePort();
    const old = editor.discover(), oldDuplicate = editor.discover(); assert.equal(grants.length,1);
    if (phase === 'reply') { grants[0].resolve(true); await waitFor(() => messages.length === 1); }
    editor.update('endpoint','https://next.invalid/v1/chat/completions');
    const current = editor.discover(), currentDuplicate = editor.discover(); assert.equal(grants.length,2);
    grants[1].resolve(true); const index = Number(phase === 'reply'); await waitFor(() => messages.length === index + 1);
    const settleOld = () => phase === 'reply' ? messages[0].resolve({ok:true,models:['obsolete']}) : grants[0].resolve(true);
    const settleCurrent = () => messages[index].resolve(ok ? {ok:true,models:['new','new','other']} : {ok:false,errorCode:'unavailable'});
    if (oldFirst) { settleOld(); assert.equal(await old,false); assert.equal(editor.discovery.fetching.value,true); settleCurrent(); }
    else { settleCurrent(); assert.equal(await current,ok); settleOld(); }
    assert.deepEqual(await Promise.all([old,oldDuplicate,current,currentDuplicate]),[false,false,ok,ok]);
    assert.equal(editor.discovery.fetching.value,false); assert.equal(messages.length,index+1);
    editor.update('model','new-input'); assert.deepEqual([...editor.discovery.models.value],ok?['new','other']:[]);
    if (!ok) {
      const retry = editor.discover(); grants[2].resolve(true); await waitFor(() => messages.length === index+2);
      messages.at(-1).resolve({ok:true,models:['retried']}); assert.equal(await retry,true);
      assert.deepEqual([...editor.discovery.models.value],['retried']);
    }
    editor.close();
  }
});

test('D107 d18e18ef d798cb99 c028191e endpoint permission starts synchronously and gates Promise and callback runtimes', async () => {
  for (const kind of ['browser','chrome']) for (const allowed of [false,true]) for (const host of ['fixture.invalid','next.invalid:8443']) {
    const {editor,grants,messages,permission} = servicePort(kind);
    editor.update('endpoint',`https://${host}/v1/chat/completions`);
    const pending = editor.discover();
    const hostname = new URL(`https://${host}`).hostname;
    assert.equal(grants.length,1); assert.deepEqual(grants[0].request.origins,[`https://${hostname}/*`]); assert.equal(messages.length,0);
    grants[0].resolve(allowed);
    if (allowed) { await waitFor(() => messages.length === 1); assert.equal(messages[0].message.type,'BILAYER_LIST_MODELS'); messages[0].resolve({ok:true,models:['m']}); }
    assert.equal(await pending,allowed); assert.equal(messages.length,Number(allowed));
    const revoked = editor.discover(); grants[1].resolve(false); assert.equal(await revoked,false); assert.equal(messages.length,Number(allowed));
    assert.equal(await permission.requestEndpointPermission('not a URL'),'invalid');
    editor.update('endpoint','data:text/plain,no'); assert.equal(await editor.discover(),false);
    assert.equal(grants.length,2); editor.close();
  }
});
