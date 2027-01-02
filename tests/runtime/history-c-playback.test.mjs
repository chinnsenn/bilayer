// [INPUT]: Real content controller, subtitle policy, Netflix track/menu and message port.
// [OUTPUT]: D073–D075, D082–D084 and D095 playback properties.
// [POS]: Generated source transitions and browser event ordering.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test, afterEach } from 'vitest';
import assert from 'node:assert/strict';
import { createDefaultSettings } from '../../extension/src/settingsDefaults';
import { createPlaybackSession, reducePlaybackSession } from '../../extension/src/content/playbackSession';
import { resolveSubtitles } from '../../extension/src/subtitleSourcePolicy';
import { siteForUrl } from '../../extension/src/siteRegistry';
import { mediaIdOf } from '../../ui/src/lib/pageState';
import { buildPopupModel } from '../../ui/src/popup/model';
import { TRANSLATION_BLOCK_WATCHDOG_MS } from '../../extension/src/translationBlockContract';
import { isNativeOffTrack, normalizeTracks } from '../../extension/src/content/netflixTracks';
import { prepareModuleGraph } from './helpers/esm-test-loader.mjs';
import { page, track, english, french, disposeAll, waitFor as waitContent } from './helpers/contentHarness.mjs';
import { createDom, DomElement } from './helpers/domFixture.mjs';
import { clock, flush, plain, permutations } from './history-c-harness.mjs';
afterEach(disposeAll);

test('D073 084a07f8 011c8b58 e9fdd790 repeated source/error/recovery cycles clear stale prompts but allow a new failure', async () => {
  for (const errorCode of ['auth','quota','permission_denied']) {
    const p = await page({ secondSubtitle: { kind: 'ai' }, guidance: { entrySeen: true, aiCostAcknowledged: true } }); p.hold(); p.report([english,french]);
    for (let cycle = 0; cycle < 3; cycle++) {
      await waitContent(() => p.translations.length === cycle + 1, 'generated AI block');
      p.translations.at(-1).respond({ ok: false, errorCode });
      await waitContent(() => p.prompt() !== null, 'fresh user-action prompt');
      await p.menuAction({ type: 'secondSubtitle', value: { kind: 'track', trackKey: 'fr' } });
      assert.equal(p.prompt(), null); assert.equal(p.frame().secondaryCues[0].text, 'Hello.');
      if (cycle < 2) await p.menuAction({ type: 'secondSubtitle', value: { kind: 'ai' } });
    }
    p.dispose();
  }
});

test('D073 D084 media and provider changes withdraw user-action failures before the next block settles', async () => {
  const oldIdentity = { providerId:'old', model:'one', modelParametersKey:'{}' };
  const newIdentity = { providerId:'new', model:'two', modelParametersKey:'{}' };
  for (const errorCode of ['auth', 'quota', 'permission_denied']) {
    for (const change of ['media', 'provider']) {
      const p = await page({ secondSubtitle:{kind:'ai'}, guidance:{entrySeen:true, aiCostAcknowledged:true} }, { deferReadiness:true });
      try {
        p.hold(); p.report([english]);
        p.answerReadiness({configured:true, cacheIdentity:oldIdentity});
        await waitContent(() => p.translations.length === 1, 'original block');
        p.translations[0].respond({ok:false, errorCode});
        await waitContent(() => p.prompt() !== null, 'original failure');
        p.video.emit('seeked');
        await p.advance(120000);
        assert.equal(p.translations.length, 1, `${errorCode} needs a configuration or media change`);
        if (change === 'media') {
          p.next(); await p.advance(500); p.report([english]);
        } else {
          p.storageChange({aiProviderId:'new', providers:[{id:'new', model:'two'}]});
        }
        p.answerReadiness({configured:true, cacheIdentity:change === 'provider' ? newIdentity : oldIdentity});
        await waitContent(() => p.translations.length === 2, 'changed context block');
        const fresh = p.translations[1];
        assert.equal(p.prompt(), null);
        assert.equal(p.state().translationStatus.failure, null);
        assert.equal(fresh.message.mediaId, change === 'media' ? 'netflix:43' : 'netflix:42');
        assert.deepEqual(plain(fresh.message.identity), change === 'provider' ? newIdentity : oldIdentity);
        fresh.respond({ok:false, errorCode});
        await waitContent(() => p.prompt() !== null, 'same error from the new block');
      } finally { p.dispose(); }
    }
  }
});

test('D074 49fd1914 the registry and Popup distinguish episodes from authorized uploads and ordinary browsing', () => {
  const videoId = 'BV1TEST00001';
  const mediaId = `bilibili:${videoId}:123`;
  const pageState = { siteId:'bilibili', mediaId, contextKey:`bilibili:${videoId}:p:2`, subtitleAvailability:'available',
    resolved:{ first:{status:'ready'}, second:{status:'waiting'} } };
  for (const route of ['ep1','ep123456','ss98765','ep0']) for (const query of ['', '?p=1','?p=2&cid=123','?v=abcdefgh']) for (const hash of ['', '#player']) {
    const url = `https://www.bilibili.com/bangumi/play/${route}${query}${hash}`;
    const fact = siteForUrl(url);
    assert.deepEqual([fact.siteId,fact.active,fact.episodePage,fact.isPlaybackPage,fact.mediaId,fact.watchId,fact.contextKey],
      ['bilibili',true,true,false,'','','']);
    assert.equal(mediaIdOf({...pageState,url}), '');
    for (const enabled of [false,true]) for (const siteEnabled of [false,true]) for (const authorized of [false,true]) for (const response of [null,pageState]) {
      const model = buildPopupModel(url,{enabled,sites:{bilibili:siteEnabled}},authorized,response);
      assert.deepEqual([model.siteId,model.status,model.canAuthorize,model.waitingForAi,model.canToggleSite,model.siteEnabled],
        ['bilibili','unsupportedEpisode',false,false,enabled,siteEnabled]);
    }
  }
  const settings = {enabled:true,sites:{bilibili:true}};
  for (const page of [1,2,99]) {
    const url = `https://www.bilibili.com/video/${videoId}?p=${page}`;
    const fact = siteForUrl(url);
    const response = {...pageState,url,contextKey:`bilibili:${videoId}:p:${page}`};
    assert.deepEqual([fact.episodePage,fact.isPlaybackPage,fact.mediaId], [undefined,true,'']);
    assert.equal(mediaIdOf(response,url),mediaId);
    const denied = buildPopupModel(url,settings,false,response);
    const ready = buildPopupModel(url,settings,true,response);
    assert.deepEqual([denied.status,denied.canAuthorize,ready.status,ready.waitingForAi], ['unauthorized',true,'ready',true]);
    const missingUrl = {...pageState,contextKey:response.contextKey};
    const mismatchedUrl = {...response,url:`https://www.bilibili.com/video/${videoId}?p=${page + 1}`,
      contextKey:`bilibili:${videoId}:p:${page + 1}`};
    assert.equal(mediaIdOf(mismatchedUrl),mediaId);
    for (const rejected of [missingUrl,mismatchedUrl]) {
      assert.equal(mediaIdOf(rejected,url),'');
      const disconnected = buildPopupModel(url,settings,true,rejected);
      assert.deepEqual([disconnected.status,disconnected.canAuthorize,disconnected.waitingForAi], ['disconnected',false,false]);
    }
  }
  const home = buildPopupModel('https://www.bilibili.com/',settings,false,pageState);
  assert.deepEqual([home.siteId,home.status,home.canAuthorize],['bilibili','notVideo',false]);
});

test('D075 aebc6583 ff7ca292 source loss/return permutations preserve exact per-media pin and global defaults', () => {
  const source = track('chosen','es'), alternatives = [english,french,track('replacement','es')];
  for (const order of permutations(alternatives)) {
    const settings = createDefaultSettings('zh-CN'); settings.secondSubtitle = { kind: 'ai' };
    const defaults = structuredClone(settings), session = createPlaybackSession({ mediaId: 'netflix:42', contextKey: 'netflix:42' }, settings); session.aiSourceOverride = { kind: 'track', trackKey: source.key };
    session.nativeSelection = { ...session.nativeSelection, state: 'selected', trackKey: 'en' };
    for (const present of [true,false,false,true,false,true]) {
      const result = resolveSubtitles(settings, session, present ? [...order,source] : order, true);
      assert.equal(result.aiSource?.key ?? null, present ? 'chosen' : null);
      assert.equal(result.second.reason, present ? null : 'sourceUnavailable'); assert.equal(result.aiSourceFallsBackToFirst, false);
      assert.deepEqual(settings, defaults);
    }
    const next = reducePlaybackSession(session, { type: 'enter', identity: { mediaId: 'netflix:43', contextKey: 'netflix:43' }, defaults: settings });
    assert.equal(next.aiSourceOverride, null);
  }
});

const nativeGraph = await prepareModuleGraph({ modules: { menu: new URL('../../extension/src/content/netflixNativeMenu.ts', import.meta.url) }, stubs: [{ specifier: '../i18n', code: 'export const translator={nativeCopyT:()=>key=>key};' }] });
function nativeFixture(width) {
  const { document: doc, window: win } = createDom();
  function node(tag, attrs = {}, children = []) { const n = doc.createElement(tag); for (const [key,value] of Object.entries(attrs)) n.setAttribute(key,value); n.append(...children);
    n.rect = { left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200 };
    n.cloneNode = deep => { const x = node(tag, Object.fromEntries(n.attributes)); x.className = n.className; if (deep) x.append(...n.children.filter(x=>x.nodeType===1).map(x=>x.cloneNode(true))); return x; }; return n; }
  const item = selected => node('li', { 'data-uia': `subtitle-item-${selected?'selected-':''}${selected?'Off':'Japanese'}`, class: selected?'selected':'plain' }, [node('div',{},selected?[node('svg'),node('div')]:[node('div')])]);
  const audio = node('div', { class:'native-column' }, [node('h3'),node('ul',{},[node('li')])]);
  const subtitles = node('div', { class:'native-column' }, [node('h3'),node('ul',{},[item(true),item(false)])]);
  const panel = node('div', {}, [audio,subtitles]); doc.body.append(panel);
  win.getComputedStyle = n => ({ visibility:'visible', display:n.style.display || 'block', opacity:'1', font:'16px sans-serif', color:'white', boxSizing:'border-box' });
  const geometry = { playerBounds: { left:0,top:0,width,height:800 }, controlsBounds:{ left:0,top:750,width,height:40 } };
  let notify = () => {}; const dom = { panel:()=>panel, snapshot:()=>geometry, observe(fn) { notify=fn; fn(); return ()=>{notify=()=>{};}; } };
  const { modules } = nativeGraph.run(); const menu = modules.menu.createNetflixMenu(win,doc,dom,()=>[{isNoneTrack:true,displayName:'Off'},{isNoneTrack:false,displayName:'Japanese'}]);
  let summary = 0; const actions=[];
  const model = () => ({ title:'Second', summary:summary++, items:['off','ai','native'].map(id=>({id,label:id,selected:id==='ai',disabled:false,hint:''})) });
  const controller = menu.observe({ render:model, onAction:x=>actions.push(plain(x)), onUnsupported:()=>assert.fail('native fixture is structurally supported'), onMore(){} });
  return { doc, panel, audio, subtitles, geometry, actions, controller, notify:()=>notify() };
}
test('D082 df3de33d 6e2f549d a049bdaf geometry/summary permutations keep native widths and pointer target identity', () => {
  for (const width of [640,1200,1920]) for (const order of permutations(['geometry','summary','repeat'])) {
    const h = nativeFixture(width), column = h.panel.querySelector('[data-bilayer-native-column]');
    assert.ok(column); const target = column.querySelector('[data-bilayer-item="native"]'); const list = column.querySelector('ul'); list.scrollTop=37; target.focus();
    target.dispatchEvent('pointerdown');
    for (const action of order) { if (action==='geometry') h.geometry.playerBounds.width+=17; h.notify(); }
    target.dispatchEvent('pointerup'); target.dispatchEvent('click');
    assert.equal(h.panel.querySelector('[data-bilayer-native-column]'), column); assert.equal(column.querySelector('[data-bilayer-item="native"]'),target);
    assert.equal(h.doc.activeElement,target); assert.equal(list.scrollTop,37); assert.equal(h.audio.style.flex,'0 0 200px'); assert.equal(h.subtitles.style.flex,'0 0 200px');
    assert.deepEqual(h.actions,[{type:'secondSubtitle',value:{kind:'native'}}]); h.controller.dispose(); assert.equal(h.panel.querySelector('[data-bilayer-native-column]'),null);
  }
});

test('D083 6347e1b8 explicit Off flags dominate id/language/label variations; empty id alone is not Off', () => {
  for (const flag of ['isNoneTrack','isForcedNarrative','isForced']) for (const id of ['', 'off','T:2:ko','ja']) for (const label of ['關閉','Off','日本語']) {
    const input={trackId:id,bcp47:'ja',displayName:label,source:'player-api',[flag]:true};
    assert.equal(isNativeOffTrack(input),true); assert.deepEqual(normalizeTracks([input]),[]);
    const ordinary={...input,[flag]:false}; assert.equal(isNativeOffTrack(ordinary),false);
    assert.equal(normalizeTracks([ordinary]).length,id ? 1 : 0);
  }
});

test('D084 e9fdd790 0c1eec35 b0cee721 transient cooldown and retry budget survive repeated ticks; rate limits stop only until expiry', async () => {
  for (const reason of ['network_error','unavailable']) {
    const p=await page({secondSubtitle:{kind:'ai'},guidance:{entrySeen:true,aiCostAcknowledged:true}}); p.hold(); p.report([english]); await waitContent(()=>p.translations.length===1,'first block');
    p.translations[0].respond({ok:false,errorCode:reason}); await flush();
    for (const step of [1,9998,10000,10000]) { await p.advance(step); assert.equal(p.translations.length,1); }
    await p.advance(1); await waitContent(()=>p.translations.length===2,'retry');
    p.translations[1].respond({ok:false,errorCode:reason}); await p.advance(90000); assert.equal(p.translations.length,2); assert.equal(p.frame().secondaryCues.length,0); p.dispose();
  }
  for (const [reason, gap] of [['network_error',180],['unavailable',300]]) {
    const p = await page({secondSubtitle:{kind:'ai'},guidance:{entrySeen:true,aiCostAcknowledged:true}},'youtube');
    p.setCues('en', [4,gap+4,2*gap+4].map((s) => ({startMs:s*1000,endMs:s*1000+3000,text:`line ${s}`})));
    p.video.currentTime = 5; p.hold(); p.report([english]);
    await waitContent(() => p.translations.length === 1,'first failed block');
    p.translations[0].respond({ok:false,errorCode:reason}); await flush(); assert.equal(p.prompt(),null);
    await p.advance(30000);
    await waitContent(() => p.translations.length === 2,'retry after cooldown');
    p.translations[1].respond({ok:false,errorCode:reason}); await flush(); assert.equal(p.prompt(),null);
    p.video.currentTime = gap+5; p.video.emit('seeked');
    await waitContent(() => p.translations.length === 3,'seeked window dispatch');
    p.translations[2].respond({ok:false,errorCode:reason});
    await waitContent(() => p.prompt()?.title === 'playbackTranslationTemporarilyUnavailable','third consecutive failure');
    for (let tick = 0; tick < 3; tick++) p.video.emit('timeupdate');
    await flush(); assert.equal(p.translations.length,3);
    p.video.currentTime = 2*gap+5; p.video.emit('seeked');
    await waitContent(() => p.translations.length === 4,'next window dispatch');
    p.translations[3].respond({items:[{id:'2',text:'恢复'}]});
    await waitContent(() => p.prompt() === null,'later success must withdraw the failure notice');
    assert.equal(p.state().translationStatus.consecutiveFailures,0);
    p.dispose();
  }
  for (const deadline of [1,7000,120000]) {
    const p=await page({secondSubtitle:{kind:'ai'},guidance:{entrySeen:true,aiCostAcknowledged:true}}); p.hold();p.report([english]);await waitContent(()=>p.translations.length===1,'rate block');
    p.translations[0].respond({ok:false,errorCode:'rate_limit',retryAfterMs:deadline});await flush();await p.advance(deadline-1);assert.equal(p.translations.length,1);
    await p.advance(1);await waitContent(()=>p.translations.length===2,'rate recovery');p.translations[1].respond({items:[{id:'0',text:'恢复'}]});await waitContent(()=>p.prompt()===null,'recovered prompt');p.dispose();
  }
});

test('D084 a rate-limited tab opens no new lane through a seek and resumes at the exact deadline', async () => {
  for (const limitedLane of [0,1]) {
    const p = await page({secondSubtitle:{kind:'ai'}, guidance:{entrySeen:true,aiCostAcknowledged:true}});
    try {
      p.setCues('en',Array.from({length:100},(_,i) => ({startMs:i*1000,endMs:i*1000+900,text:`cue ${i}`})));
      p.hold(); p.report([english]);
      await waitContent(() => p.translations.length === 2, 'two initial lanes');
      p.translations[limitedLane].respond({ok:false,errorCode:'rate_limit',retryAfterMs:8000});
      p.translations[1-limitedLane].respond();
      p.video.currentTime=85.2;
      p.video.emit('seeked');
      await p.advance(7999);
      assert.equal(p.translations.length,2);
      await p.advance(1);
      await waitContent(() => p.translations.slice(2).some(({message}) => message.expectedIds.includes('85')),
        'resume the new seek window at the Retry-After deadline');
    } finally { p.dispose(); }
  }
});

test('D087 production playback opens a whitelisted envelope with whole Unicode cues', async () => {
  const p = await page({secondSubtitle:{kind:'ai'}, guidance:{entrySeen:true,aiCostAcknowledged:true}});
  try {
    p.setCues('en',[{startMs:4000,endMs:7000,text:'whole cue 😀',debug:'must stay local'},
      {startMs:8000,endMs:11000,text:'日本語の一行',debug:'must stay local'}]);
    p.video.currentTime=5;
    p.hold(); p.report([english]);
    await waitContent(() => p.translations.length === 1, 'production open envelope');
    const message = plain(p.translations[0].message);
    assert.deepEqual(Object.keys(message).sort(), ['blockId','contextBefore','contextKey','expectedIds','generation','identity','items',
      'mediaId','planRevision','sourceLanguage','sourceTrackKey','sourceVersion','subtitleRange','targetLanguage','type']);
    assert.deepEqual(message.expectedIds,['0','1']);
    assert.deepEqual(message.items,[
      {id:'0',text:'whole cue 😀',occurrenceIndex:0,approxStartMs:4000},
      {id:'1',text:'日本語の一行',occurrenceIndex:0,approxStartMs:8000},
    ]);
    assert.deepEqual(message.subtitleRange,{firstIndex:0,lastIndex:1,startMs:4000,endMs:11000});
    assert.deepEqual([message.sourceLanguage,message.targetLanguage],['en','zh-Hans']);
    assert.match(message.sourceVersion,/^[0-9a-f]{64}$/);
  } finally { p.dispose(); }
});

const messagesGraph=await prepareModuleGraph({modules:{messages:new URL('../../extension/src/content/translationBlockMessages.ts',import.meta.url)}});
test('D095 accepted rows survive silence and a renewed watchdog resumes only missing rows', async () => {
  for (const heartbeat of [false,true]) {
    const p = await page({secondSubtitle:{kind:'ai'}, guidance:{entrySeen:true,aiCostAcknowledged:true}});
    try {
      p.setCues('en',[{startMs:4000,endMs:7000,text:'first'}, {startMs:8000,endMs:11000,text:'second'}]);
      p.video.currentTime=5;
      p.hold(); p.report([english]);
      await waitContent(() => p.translations.length === 1, 'open two-cue block');
      const first = p.translations[0];
      assert.deepEqual(plain(first.message.expectedIds),['0','1']);
      first.accept('0','已收到');
      await waitContent(() => p.frame().secondaryCues[0]?.text === '已收到', 'first cue displayed');
      await p.advance(44999);
      assert.equal(p.translations.length,1);
      if (heartbeat) {
        first.emit('block.activity',{stage:'repair_dispatch'});
        await p.advance(44999);
        assert.equal(p.translations.length,1);
      }
      await p.advance(1);
      await waitContent(() => p.translations.length === 2, 'watchdog reopens gap');
      const gap = p.translations[1];
      assert.deepEqual(plain(gap.message.expectedIds),['1']);
      assert.deepEqual(plain(gap.message.contextBefore),[{source:'first',translation:'已收到'}]);
      assert.equal(p.frame().secondaryCues[0]?.text,'已收到');
      gap.respond({items:[{id:'1',text:'已补齐'}]});
      p.video.currentTime=9;
      p.video.emit('timeupdate');
      await waitContent(() => p.frame().secondaryCues[0]?.text === '已补齐', 'gap filled');
      await p.advance(45000);
      assert.equal(p.translations.length,2);
    } finally { p.dispose(); }
  }
});

test('D095 dea76820 3c3d1e3b event identities and terminal ordering bound silent worker watchdogs', async () => {
  for(const terminal of ['block.completed','block.failed','block.interrupted']) for(const sequence of permutations(['foreign','activity','terminal'])) {
    const time=clock(), inbound=new Set(), received=[], sends=[];let disconnects=0;
    const {modules:{messages}}=messagesGraph.run();const port=messages.createBlockMessagePort({send:async x=>{sends.push(x);return {ok:true};},onMessage:{addListener:x=>inbound.add(x),removeListener:x=>inbound.delete(x)},clock:time});
    port.onMessage.addListener(x=>received.push(x));port.onDisconnect.addListener(()=>disconnects++);
    const fence={contextKey:'netflix:42',generation:2,planRevision:1,blockId:'b'};port.postMessage({...fence,type:'block.open'});await flush();
    for(const action of sequence) { const event={...fence,type:action==='terminal'?terminal:'block.activity',stage:'repair_dispatch',...(action==='foreign'?{blockId:'foreign'}:{})};for(const fn of [...inbound])fn({type:'BILAYER_TRANSLATION_BLOCK_EVENT',message:event},{id:'self'},()=>{});await time.tick(1000); }
    await time.tick(90000);assert.equal(disconnects,0);assert.equal(received.filter(x=>x.type===terminal).length,1);assert.equal(received.some(x=>x.blockId==='foreign'),false);assert.equal(time.timers.size,0);assert.equal(inbound.size,0);port.disconnect();
  }
  for (const traffic of ['none', 'foreign', 'activity']) {
    const time = clock(), sent = [], inbound = new Set();
    const { modules: { messages } } = messagesGraph.run();
    const pendingAck = new Promise(() => {});
    const port = messages.createBlockMessagePort({ clock: time, send: ({ message }) => {
      sent.push(message.type);
      return message.type === 'block.open' ? pendingAck : Promise.resolve({ ok: true });
    }, onMessage: { addListener: listener => inbound.add(listener), removeListener: listener => inbound.delete(listener) } });
    let lost = 0; port.onDisconnect.addListener(() => lost++);
    port.postMessage({ type:'block.open', blockId:'active' });
    assert.deepEqual(sent, ['block.open']);
    const deadline = TRANSLATION_BLOCK_WATCHDOG_MS;
    await time.tick(deadline - 1);
    if (traffic !== 'none') for (const fn of inbound) fn({type:'BILAYER_TRANSLATION_BLOCK_EVENT', message:{type:'block.activity', stage:'repair_dispatch', blockId:traffic === 'foreign' ? 'elsewhere' : 'active'}});
    await time.tick(traffic === 'activity' ? deadline - 1 : 0);
    assert.equal(lost, 0);
    await time.tick(1);
    assert.equal(lost, 1);
    assert.deepEqual(sent, ['block.open','block.abandon']);
    assert.equal(inbound.size, 0);
    await time.tick(deadline);
    assert.equal(lost, 1);
  }
  for(const failure of [async()=>({ok:false}),async()=>{throw Error('transport');},()=>{throw Error('context');}]){
    const time=clock();let lost=0,failed=0;const {modules:{messages}}=messagesGraph.run();const port=messages.createBlockMessagePort({send:failure,onMessage:{addListener(){},removeListener(){}},clock:time});port.onDisconnect.addListener(()=>lost++);port.onTransportFailure.addListener(()=>failed++);port.postMessage({type:'block.open',blockId:'b'});await flush();await time.tick(90000);assert.equal(failed,1);assert.equal(lost,0);assert.equal(time.timers.size,0);
  }
});
