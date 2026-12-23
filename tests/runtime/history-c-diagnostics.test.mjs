// [INPUT]: Real diagnostics store, export service and IndexedDB fixture.
// [OUTPUT]: D081, D086 and D099–D102 persistence/order/secret-boundary properties.
// [POS]: Generated transaction order and frozen-export tests.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { prepareModuleGraph } from './helpers/esm-test-loader.mjs';
import { createIndexedDBHarness, IDBKeyRange } from './helpers/indexeddb-harness.mjs';
import { permutations, plain, clock, provider } from './history-c-harness.mjs';
const graph = await prepareModuleGraph({ modules: {
  store: new URL('../../extension/src/background/diagnostics_store.ts', import.meta.url),
  service: new URL('../../extension/src/background/diagnostics_service.ts', import.meta.url),
  record: new URL('../../extension/src/background/translation_block_record.ts', import.meta.url),
  cache: new URL('../../extension/src/background/translation_cache_commit.ts', import.meta.url),
  cacheStore: new URL('../../extension/src/background/translation_cache_store.ts', import.meta.url),
  usage: new URL('../../extension/src/background/daily_usage_store.ts', import.meta.url),
} });
function fixture(rawEnabled = true) {
  const time=clock(), idb=createIndexedDBHarness(); class TestDate extends Date { static now(){return time.now();} }
  const {modules}=graph.run({indexedDB:idb.indexedDB,IDBKeyRange,Date:TestDate,setTimeout:time.setTimeout,clearTimeout:time.clearTimeout});
  const runtime={storage:{local:{get:(_keys,cb)=>cb({__raw_capture_enabled__:rawEnabled}),set:(_patch,cb)=>cb()}},runtime:{sendMessage:(_msg,cb)=>cb?.()}};
  return {...modules,time,idb,api:modules.service.createDiagnosticsService({runtime,store:modules.store})};
}

test('D081 15d96d7f pagination is an ordered snapshot and any intervening commit invalidates its cursor', async () => {
  for(const order of permutations([0,1,2])) for(const limit of [1,2,3]) {
    const h=fixture();await h.store.initialize();const rows=[];
    for(const index of order) { const handle=await h.store.captureStart({at:h.time.now()+(index%2),model:`m${index}`},true);rows.push({id:handle.id,at:h.time.now()+(index%2)}); }
    const expected=rows.sort((a,b)=>b.at-a.at||b.id-a.id).map(x=>x.id);const observed=[];let cursor=null,version,generation;
    do {const page=await h.store.query({limit,filter:'all',cursor});assert.equal(page.ok,true);version??=page.version;generation??=page.generation;assert.equal(page.version,version);assert.equal(page.generation,generation);observed.push(...page.records.map(x=>x.id));cursor=page.nextCursor;}while(cursor);
    assert.deepEqual(observed,expected);
    const first=await h.store.query({limit:1});await h.store.captureStart({at:h.time.now()+2},true);
    assert.equal((await h.store.query({limit:1,cursor:first.nextCursor})).errorCode,'stale_cursor');
  }
});

test('D086 b0e9ec2d db6a5797 2ad22015 f02150d6 raw preserves synthetic secrets while shareable projects only safe fields',async()=>{
  for(const secret of ['private-key-ABC','中文秘密😀','header "quoted" \\ value']){
    const h=fixture();await h.api.prepareCapture();const at=h.time.now();const handle=await h.api.captureStart({at,task:'translation',model:'m',providerId:'p',mediaId:'netflix:42',batchId:'b',attempt:1,
      request:{url:'https://api.invalid/v1/chat/completions',method:'POST',headers:{Authorization:secret,'X-Private':secret},body:JSON.stringify({private:secret})}});
    await h.api.captureFinish({...handle,at,completedAt:at+12,validated:true,response:{status:200,headers:{'X-Echo':secret},body:secret}});
    for(const mode of ['raw','shareable']){
      const reply=await h.api.handleDiagnosticsMessage({type:'BILAYER_EXPORT_RAW_DIAGNOSTICS',clientId:mode,filter:'all',search:'',mode});assert.equal(reply.ok,true);const bundle=JSON.parse(reply.chunk);assert.equal(bundle.records.length,1);
      if(mode==='raw'){assert.equal(bundle.records[0].request.headers.Authorization,secret);assert.equal(bundle.records[0].response.body,secret);}
      else {
        assert.equal(reply.chunk.includes(secret),false);
        assert.deepEqual(Object.keys(bundle).sort(), ['exportMode','exportedAt','generation','records','schemaVersion','scope','version']);
        assert.deepEqual(Object.keys(bundle.records[0]).sort(), [
          'attempt','batchKey','durationMs','endpointOrigin','errorCode','failureCategory','finishedAt','httpStatus','id','model',
          'protocol','providerKind','reason','retryReason','siteId','sourceLanguage','split','stage','startedAt','stats','status',
          'targetLanguage','task','validated',
        ]);
        assert.deepEqual(bundle.scope,{filter:'all',hasSearch:false,count:1});
        assert.equal(bundle.records[0].status,'normal');
        assert.equal(bundle.records[0].durationMs,12);
      }
    }
  }
  const h=fixture(false);await h.api.prepareCapture();assert.equal((await h.api.handleDiagnosticsMessage({type:'BILAYER_EXPORT_RAW_DIAGNOSTICS',clientId:'raw',filter:'all',search:'',mode:'raw'})).errorCode,'raw_capture_disabled');
});

function writerFor(h) {
  return h.record.createTranslationBlockRecord({
    captureStart: (input) => h.api.captureStart(input),
    captureFinish: (input) => h.api.captureFinish(input),
  });
}

test('D090 54cfb8be persisted diagnostics honor the exact byte budget and maximal Unicode prefix', async () => {
  const limit = 2 * 1024 * 1024;
  for (const glyph of ['a', '😀', '"\\\n尾']) for (const delta of [-1, 0, 1]) {
    const h = fixture(); await h.api.prepareCapture();
    const input = { at:h.time.now(), completedAt:h.time.now()+20, blockId:'b', outcome:'completed', body:'' };
    const overhead = Buffer.byteLength(JSON.stringify({...input, truncated:false}));
    const width = Buffer.byteLength(JSON.stringify(glyph)) - 2;
    const budget = limit - overhead + delta;
    input.body = glyph.repeat(Math.floor(budget / width)) + 'a'.repeat(budget % width);
    const writer = writerFor(h), handle = await writer.start(input);
    assert.ok(handle);
    await writer.finish(handle,input);
    const { record } = await h.store.detail(handle.id,handle.generation);
    const block = record.response.block;
    assert.equal(block.truncated, delta > 0);
    assert.ok(Buffer.byteLength(JSON.stringify(block)) <= limit);
    assert.ok(input.body.startsWith(block.body) && block.body.isWellFormed());
    assert.equal(record.batchId, 'b');
    assert.equal((await h.store.query({})).counts.all, 1);
    const next = input.body.slice(block.body.length).match(/^./su)?.[0];
    if (next) assert.ok(Buffer.byteLength(JSON.stringify({...block, body:block.body+next})) > limit);
    if (delta <= 0) assert.equal(block.body,input.body);
  }
});

test('D094 c0549bd9 persisted first-line timing uses actual dispatch instead of time spent preparing', async () => {
  for (const delay of [0, 999, 9000]) for (const latency of [0, 17, 4000]) {
    const h = fixture(); await h.api.prepareCapture();
    const at = h.time.now();
    const input = {at, completedAt:at+delay+latency+1, blockId:`block-${delay}`, outcome:'completed', providerId:'fixture', model:'m',
      timing:{dispatchedAt:at+delay, firstAcceptedAt:at+delay+latency}, expectedIds:['0'], accepted:[{id:'0',text:'译文'}]};
    const writer = writerFor(h), handle = await writer.start(input);
    await writer.finish(handle,input);
    const {record} = await h.store.detail(handle.id,handle.generation);
    assert.equal(record.firstLineMs,latency);
    assert.equal(record.durationMs,delay+latency+1);
    assert.equal(record.response.block.timing.dispatchedAt,at+delay);
    assert.equal(record.batchId,input.blockId);
  }
});
test('D098 contract 9bbec9dd eb693c55 diagnostics cache and usage clear only their own rows in every order', async () => {
  for (const order of permutations(['diagnostic', 'cache', 'usage'])) {
    const h = fixture(), at = h.time.now();
    const handle = await h.store.captureStart({ at, model:'fixture' }, true);
    assert.ok(handle);
    const service = h.cache.createTranslationCacheCommit();
    const identity = await h.cache.completeTranslationIdentity({ mediaId:'netflix:42', sourceTrackKey:'en', sourceVersion:'a'.repeat(64),
      sourceLanguage:'en', targetLanguage:'zh-Hans', styleGuide:'' }, provider());
    const prepared = await service.prepare(identity);
    assert.equal((await prepared.commit({ identity, id:'0', text:'甲', blockId:'fixture', generation:1, planRevision:1 })).ok, true);
    await h.usage.recordDispatch({ providerId:'fixture', providerName:'Fixture', model:'m', at });
    const clear = { diagnostic: () => h.store.clear(), cache: () => h.cacheStore.clear(), usage: () => h.usage.clearDailyUsage(at) };
    const seen = new Set();
    for (const action of [null, ...order]) {
      if (action) { await clear[action](); seen.add(action); }
      assert.equal((await h.store.detail(handle.id, handle.generation)).ok, !seen.has('diagnostic'));
      assert.deepEqual(plain(await service.read(identity)), seen.has('cache') ? [] : [{id:'0',text:'甲'}]);
      assert.deepEqual(Array.from(await h.usage.queryDailyUsage(at), ({upstreamCalls}) => upstreamCalls), seen.has('usage') ? [] : [1]);
    }
  }
});
test('D099 e30ab772 40c1d699 f02150d6 clear/terminal permutations never resurrect a generation and cutoff is inclusive',async()=>{
  for(const order of permutations(['finish','fail','clear'])){
    const h=fixture();await h.store.initialize();const handle=await h.store.captureStart({at:h.time.now(),request:{body:'before-clear'}},true);let cleared=false,finished=false;
    for(const action of order){if(action==='clear'){await h.store.clear();cleared=true;}else{const result=await h.store.captureFinish(handle,{completedAt:h.time.now()+10,validated:action==='finish',...(action==='fail'?{errorCode:'unavailable'}:{})});assert.equal(result,!cleared&&!finished,order.join(','));finished=true;}}
    assert.equal((await h.store.query({})).counts.all,0);assert.equal(await h.store.captureFinish(handle,{validated:true}),false);
  }
  for(const delta of [-1,0,1]){
    const h=fixture();await h.store.initialize();const handle=await h.store.captureStart({at:h.time.now()+delta},true);await h.time.tick(7*86400000);
    const detail=await h.store.detail(handle.id,handle.generation);assert.equal(detail.ok,delta===1,`week cutoff ${delta}`);
    if(delta<=0)assert.equal(await h.store.captureFinish(handle,{validated:true}),false);
  }
});

test('D099 e30ab772 startup keeps elapsed duration for pending diagnostics and leaves completed rows intact', async () => {
  for (const elapsed of [0, 1, 30000]) for (const completeFirst of [false,true]) {
    const h = fixture(), at = h.time.now();
    await h.store.initialize();
    const pending = await h.store.captureStart({at, model:'pending'}, true);
    const normal = await h.store.captureStart({at:at-10, model:'normal'}, true);
    if (completeFirst) await h.store.captureFinish(normal,{completedAt:at-2,validated:true});
    await h.time.tick(elapsed);
    const before = await h.store.query({});
    await h.store.initialize();
    const after = await h.store.query({});
    assert.equal(after.version,before.version+1);
    assert.deepEqual([after.counts.pending,after.counts.normal,after.counts.abnormal],[0,Number(completeFirst),completeFirst ? 1 : 2]);
    const pendingDetail = (await h.store.detail(pending.id,pending.generation)).record;
    assert.deepEqual([pendingDetail.error,pendingDetail.durationMs,pendingDetail.completedAt],['worker_interrupted',elapsed,at+elapsed]);
    const other = (await h.store.detail(normal.id,normal.generation)).record;
    assert.equal(other.durationMs,completeFirst ? 8 : elapsed+10);
    await h.store.initialize();
    assert.equal((await h.store.query({})).version,after.version);
  }
});
test('D099 e30ab772 pending cap B-1/B/B+1 evicts stable oldest id in a single seeded transaction',async()=>{
  for(const count of [999,1000,1001]){
    const h=fixture();await h.store.initialize();const sample=await h.store.captureStart({at:h.time.now(),model:'seed'},true);
    const row=h.idb.snapshot('bilayer-background').diagnosticSummaries[0],payload=h.idb.snapshot('bilayer-background').diagnosticPayloads[0];
    const db=await h.store.open(),tx=db.transaction(['diagnosticSummaries','diagnosticPayloads'],'readwrite');
    const done=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
    for(let id=2;id<=count;id++){tx.objectStore('diagnosticSummaries').put({...row,id});tx.objectStore('diagnosticPayloads').put({...payload,id});}await done;
    const ids = [];
    let cursor = null;
    do {
      const page = await h.store.query({ limit: 100, cursor });
      assert.equal(page.ok, true);
      assert.equal(page.counts.pending, Math.min(count, 1000));
      ids.push(...page.records.map(({ id }) => id));
      assert.ok(ids.length <= 1000);
      cursor = page.nextCursor;
    } while (cursor);
    assert.deepEqual(ids, Array.from({ length: Math.min(count, 1000) }, (_, i) => count - i));
    if(count===1001)assert.equal((await h.store.detail(sample.id,sample.generation)).errorCode,'not_found');
  }
});

test('D100 6e2f549d immutable batch/media/attempt metadata survives all terminal overwrites',async()=>{
  for(const order of permutations(['normal','abnormal']))for(const attempt of [1,2,3]){
    const h=fixture();await h.store.initialize();const at=h.time.now();const input={at,task:'translation',batchId:`batch-${attempt}`,mediaId:'netflix:42',attempt,providerId:'p',model:'m'};
    const handle=await h.store.captureStart(input,true);
    for(const outcome of order)await h.store.captureFinish(handle,{at:at+99,completedAt:at+20,validated:outcome==='normal',attempt:99,batchId:'wrong',mediaId:'netflix:other',providerId:'wrong'});
    const record=(await h.store.detail(handle.id,handle.generation)).record;for(const key of ['batchId','mediaId','attempt','providerId','model','at'])assert.equal(record[key],input[key],key);
    assert.equal((await h.store.findByBatch(input.batchId,'netflix:42','translation')).records.length,1);assert.equal((await h.store.findByBatch(input.batchId,'netflix:other','translation')).records.length,0);
  }
});

test('D101 contract b25a22da frozen export remains byte-identical across live finish/add/clear orders and TTL never reopens live data',async()=>{
  for(const order of permutations(['finish','add','clear'])){
    const h=fixture();await h.api.prepareCapture();const handle=await h.store.captureStart({at:h.time.now(),request:{body:'😀中文'.repeat(70000)}},true);
    const head=await h.api.handleDiagnosticsMessage({type:'BILAYER_EXPORT_RAW_DIAGNOSTICS',clientId:'frozen',filter:'all',search:'',mode:'raw'});assert.ok(head.nextCursor);let text=head.chunk,part=head;
    for(const action of order){if(action==='clear')await h.store.clear();else if(action==='add')await h.store.captureStart({at:h.time.now()+1,request:{body:'new'}},true);else await h.store.captureFinish(handle,{completedAt:h.time.now()+2,validated:true,response:{body:'late'}});}
    while(part.nextCursor){part=await h.api.handleDiagnosticsMessage({type:'BILAYER_EXPORT_RAW_DIAGNOSTICS',clientId:'frozen',cursor:part.nextCursor});assert.equal(part.ok,true);assert.equal(part.snapshotId,head.snapshotId);assert.equal(part.version,head.version);assert.equal(part.generation,head.generation);assert.equal(part.offset,text.length);text+=part.chunk;}
    const bundle=JSON.parse(text);assert.equal(text.length,head.totalChars);assert.equal(bundle.records.length,1);assert.equal(bundle.records[0].request.body,'😀中文'.repeat(70000));assert.equal(bundle.records[0].state,'pending');assert.equal(bundle.records[0].response,null);
  }
  for (const beforeRestart of ['new-record','clear']) {
    const h=fixture(); await h.api.prepareCapture();
    await h.store.captureStart({at:h.time.now(),request:{body:'😀'.repeat(150000)}},true);
    const head=await h.api.handleDiagnosticsMessage({type:'BILAYER_EXPORT_RAW_DIAGNOSTICS',clientId:'before-restart',filter:'all',search:'',mode:'raw'});
    assert.ok(head.nextCursor);
    if (beforeRestart === 'clear') await h.store.clear();
    else await h.store.captureStart({at:h.time.now()+1,request:{body:'new'}},true);
    const afterRestart=h.service.createDiagnosticsService({runtime:{},store:h.store});
    const resume=await afterRestart.handleDiagnosticsMessage({type:'BILAYER_EXPORT_RAW_DIAGNOSTICS',clientId:'before-restart',cursor:head.nextCursor});
    assert.equal(resume.ok,false); assert.equal(resume.errorCode,'export_expired');
    assert.equal('chunk' in resume,false);
  }
  for(const delay of [59999,60000,60001]){
    const h=fixture();await h.api.prepareCapture();await h.store.captureStart({at:h.time.now(),request:{body:'a'.repeat(300000)}},true);
    const head=await h.api.handleDiagnosticsMessage({type:'BILAYER_EXPORT_RAW_DIAGNOSTICS',clientId:'ttl',filter:'all',search:'',mode:'raw'});await h.time.tick(delay);
    const next=await h.api.handleDiagnosticsMessage({type:'BILAYER_EXPORT_RAW_DIAGNOSTICS',clientId:'ttl',cursor:head.nextCursor});assert.equal(next.ok,delay<60000);if(delay>=60000)assert.equal(next.errorCode,'export_expired');
  }
});

test('D102 40c1d699 committed notifications expose monotone versions and queries/late finish produce no phantom updates',async()=>{
  for(const order of permutations(['start','finish','clear'])){
    const h=fixture();await h.store.initialize();const events=[];h.store.onCommitted(x=>events.push(plain(x)));let handle;
    for(const action of order){if(action==='start')handle=await h.store.captureStart({at:h.time.now()},true);else if(action==='clear')await h.store.clear();else if(handle)await h.store.captureFinish(handle,{completedAt:h.time.now()+1,validated:true});}
    const versions=events.map(x=>x.version);assert.deepEqual(versions,[...versions].sort((a,b)=>a-b));assert.equal(new Set(versions).size,versions.length);
    const before=events.length;await h.store.query({});await h.store.query({view:'status'});assert.equal(events.length,before);
  }
});
