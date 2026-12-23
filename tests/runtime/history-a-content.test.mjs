import assert from 'node:assert/strict';
import { afterEach, test } from 'vitest';
import { defer, disposeAll, english, french, japanese, spanish, flush, page, waitFor } from './helpers/contentHarness.mjs';
import { createDom } from './helpers/domFixture.mjs';
import { createOverlay } from './helpers/overlayHarness.mjs';
import { prepareModuleGraph } from './helpers/esm-test-loader.mjs';
import { createSubtitleStore } from '../../extension/src/content/subtitleStore';
import { parseSubtitle } from '../../extension/src/content/subtitleParser';
import { createDefaultSettings } from '../../extension/src/settingsDefaults';
import { createPlaybackSession, reducePlaybackSession } from '../../extension/src/content/playbackSession';
import { targetLanguages } from '../../ui/src/settings/ai/languages';

const graph = await prepareModuleGraph({ modules: { mount: new URL('../../extension/src/content/fullscreenMount.ts', import.meta.url) } });
afterEach(disposeAll);
const cue = (text) => [{ startMs: 0, endMs: 3000, text }];
const roles = (p) => [p.frame().primaryCues[0]?.text ?? '', p.frame().secondaryCues[0]?.text ?? ''];

test('D001 6b132349 full-screen event permutations keep a single host in the visible root', () => {
  for (const first of ['standard', 'webkit', 'video']) for (const second of ['standard', 'webkit', 'video', 'none']) {
    const { document } = createDom();
    const host = document.createElement('div');
    const player = document.createElement('div'), standard = document.createElement('div');
    const webkit = document.createElement('div'), video = document.createElement('video');
    for (const root of [player, standard, webkit, video]) document.body.append(root);
    document.dispatchEvent = ({ type }) => { for (const listener of document.listeners.get(type) ?? []) listener(); };
    player.append(host);
    const mount = graph.run({ document }).modules.mount;
    mount.installFullscreenHostManagement(host, () => player, (target) => target !== video);
    mount.installFullscreenHostManagement(host, () => player, (target) => target !== video);
    let switches = 0;
    const release = mount.bindFullscreenChange(document, () => { switches++; });
    const targets = { standard, webkit, video: player, none: player };
    let expectedSwitches = 0, previous = 'none';
    for (const phase of [first, first, second, 'none', 'none']) {
      document.fullscreenElement = phase === 'standard' ? standard : null;
      document.webkitFullscreenElement = phase === 'webkit' ? webkit : phase === 'video' ? video : null;
      if (phase !== previous) expectedSwitches++;
      previous = phase;
      for (const name of ['fullscreenchange', 'webkitfullscreenchange']) document.dispatchEvent({ type: name });
      assert.equal(host.parentNode, targets[phase]);
      assert.equal([player, standard, webkit, video].flatMap((root) => root.children).filter((node) => node === host).length, 1);
      assert.equal(switches, expectedSwitches);
    }
    release();
    host.remove();
    document.fullscreenElement = standard;
    document.dispatchEvent({ type: 'fullscreenchange' });
    assert.equal(host.parentNode, null);
    assert.equal(switches, expectedSwitches);
  }
});

test('D002 dade080c 46850d48 61720f21 provider changes never evaluate private payloads alongside public settings', async () => {
  const p = await page({ myLanguage: 'en', providers: [{ credential: 'history-secret', headers: [['authorization', 'history-header']] }] });
  p.report([english]);
  await flush();
  for (const [language, area] of [['fr', 'sync'], ['fr', 'local'], ['ja', 'local'], ['en', 'sync']]) {
    const previous = p.pageState().settings.myLanguage;
    const providers = Object.defineProperties({}, {
      oldValue: { get() { throw new Error('private previous provider read'); } },
      newValue: { get() { throw new Error('private next provider read'); } },
    });
    p.events.storage({ providers, myLanguage: { oldValue: previous, newValue: language } }, area);
    await flush();
    assert.equal(p.pageState().settings.myLanguage, area === 'local' ? language : previous);
    for (const snapshot of [p.state(), p.pageState()]) {
      assert.equal(Object.hasOwn(snapshot.settings, 'providers'), false);
      assert.doesNotMatch(JSON.stringify(snapshot), /history-secret|history-header/);
    }
  }
  assert.ok(p.storageReads.length > 0);
  for (const keys of p.storageReads) {
    assert.ok(Array.isArray(keys) && keys.length > 0);
    assert.ok(['providers', 'credential', 'headers'].every((key) => !keys.includes(key)));
  }
  assert.deepEqual(p.writes, []);
});

test('D003 dade080c either role publishes independently of failure or superseded loading', async () => {
  for (const lead of [0, 1]) for (const outcome of ['arrive', 'fail']) {
    const p = await page({ myLanguage: 'fr', secondSubtitle: { kind: 'native' } });
    const jobs = [defer(), defer()];
    p.queueLoad('en', jobs[0].promise);
    p.queueLoad('fr', jobs[1].promise);
    p.report([english, french, spanish]);
    await flush();
    jobs[lead].resolve(cue(`role-${lead}`));
    await flush();
    assert.deepEqual(roles(p), lead === 0 ? ['role-0', ''] : ['', 'role-1']);
    const lag = 1 - lead;
    if (outcome === 'fail') jobs[lag].reject(new Error('fixture read failed'));
    else jobs[lag].resolve(cue(`role-${lag}`));
    await flush();
    assert.deepEqual(roles(p), [0, 1].map((i) => i === lead || outcome === 'arrive' ? `role-${i}` : ''));
    if (outcome === 'fail') assert.equal(p.state().resolved[lag === 0 ? 'first' : 'second'].status, 'error');
    disposeAll();
  }
  for (const oldFirst of [true, false]) {
    const p = await page({ myLanguage: 'fr', secondSubtitle: { kind: 'native' } });
    const old = defer(), next = defer(), peer = defer();
    p.queueLoad('en', old.promise); p.queueLoad('es', next.promise); p.queueLoad('fr', peer.promise);
    p.report([english, french, spanish]);
    await flush();
    peer.resolve(cue('peer')); await flush();
    p.emit('es'); await flush();
    const settlements = [[old, 'stale'], [next, 'new']];
    if (!oldFirst) settlements.reverse();
    for (const [job, text] of settlements) {
      job.resolve(cue(text)); await flush();
      assert.equal(roles(p)[1], 'peer');
      assert.notEqual(roles(p)[0], 'stale');
    }
    assert.deepEqual(roles(p), ['new', 'peer']);
    disposeAll();
  }
});

test('D004 c28cea9e cleared generations cannot resurrect tracks across load settlement permutations', async () => {
  for (const earlier of ['old', 'new']) for (const fails of [false, true]) {
    const requests = [];
    const store = createSubtitleStore({ getSubtitleCues() { const request = defer(); requests.push(request); return request.promise; } });
    const old = [store.load(english), store.load(english)].map((promise) => promise.catch((error) => error.message));
    assert.equal(requests.length, 1);
    store.clear();
    const fresh = [store.load(english), store.load(english)];
    assert.equal(requests.length, 2);
    const actions = { old: () => fails ? requests[0].reject(new Error('retired')) : requests[0].resolve(cue('retired')),
      new: () => requests[1].resolve(cue('current')) };
    actions[earlier](); await Promise.resolve(); actions[earlier === 'old' ? 'new' : 'old']();
    const [current, joined] = await Promise.all(fresh);
    assert.equal(current, joined);
    assert.deepEqual(current, cue('current'));
    await Promise.all(old);
    assert.equal(await store.load(english), current);
    assert.equal(requests.length, 2);
    store.clear();
  }
});

test('D005 858ae8c7 rerender preserves exactly the unchanged visible row nodes', () => {
  for (const role of [0, 1]) for (const change of ['text', 'reading', 'hide']) {
    const { overlay, primary, secondary } = createOverlay();
    const rows = [primary, secondary];
    const make = (text, reading) => [{ text, annotations: [{ start: 0, end: 1, surface: text[0], reading }] }];
    const inputs = [make('今です', 'いま'), make('先です', 'さき')];
    const render = ([primaryCues, secondaryCues]) => overlay.render({ primaryCues, secondaryCues });
    render(inputs);
    const nodes = rows.map((row) => row.children[0]);
    for (let i = 0; i < 3; i++) render(structuredClone(inputs));
    assert.deepEqual(rows.map((row) => row.children[0]), nodes);
    const edited = structuredClone(inputs);
    if (change === 'hide') edited[role] = [];
    else if (change === 'text') edited[role][0].text += '。';
    else edited[role][0].annotations[0].reading = 'こん';
    render(edited);
    assert.equal(rows[1 - role].children[0], nodes[1 - role]);
    assert.notEqual(rows[role].children[0], nodes[role]);
    assert.equal(rows[role].hidden, change === 'hide');
    overlay.dispose?.();
  }
});

test('D008 f79cf09f inserting directional format marks preserves mixed-script cue text and timing', () => {
  const bodies = ['שלום Hello 42 — 字幕', 'نص 👋 Latin 3', 'A & B, 日本語'];
  const encoded = ['&lrm;', '&RLM;', '&#x200E;', '&#8207;', '\u200f', '\u200e', '\u200b', '\ufeff'];
  for (const [number, body] of bodies.entries()) for (const mark of encoded) for (const format of ['vtt', 'json']) {
    const chars = Array.from(body);
    const dirty = chars.map((char, index) => index % 2 ? char : mark + char).join('') + mark;
    const encode = (text) => format === 'vtt' ? `WEBVTT\n\n00:01.000 --> 00:02.000\n${text}` : JSON.stringify([{ startMs: 1000, endMs: 2000, text }]);
    const expected = [{ startMs: 1000, endMs: 2000, text: body }];
    const cleaned = parseSubtitle(encode(dirty));
    assert.deepEqual(cleaned, expected, `${number}/${format}/${mark}`);
    assert.deepEqual(parseSubtitle(encode(cleaned[0].text)), expected);
  }
});

test('D014 e2910ece failed independent annotation preserves cue text and never creates a translation row', async () => {
  for (const body of ['生物', '今日！']) for (const outcome of ['auth', 'unavailable', 'success']) {
    const p = await page({ secondSubtitle: { kind: 'off' }, aiJapaneseRuby: true, aiStyleGuide: '独立した翻訳専用文体' });
    try {
      p.holdAnnotations(); p.emit('ja'); p.setCues('ja', cue(body)); p.report([japanese]);
      const prepares = () => p.annotations.filter(({ message }) => message.type === 'BILAYER_PREPARE_JA_ANNOTATION');
      await waitFor(() => prepares().length > 0, 'annotation prepare did not arrive');
      const prepare = prepares().at(-1);
      const [{ id, bodyVersion, body: sent }] = prepare.message.items;
      assert.equal(sent, body);
      assert.doesNotMatch(JSON.stringify(prepare.message), /独立した翻訳専用文体|targetLanguage|sourceLanguage|"role"/);
      const reading = body === '生物' ? 'せいぶつ' : 'きょう';
      if (outcome === 'success') prepare.respond({ items: [{ id, bodyVersion, status: 'cached', selections:
        [{ start: 0, end: 2, surface: body.slice(0, 2), reading }] }] });
      else prepare.respond({ ok: false, errorCode: outcome });
      await flush();
      assert.deepEqual(roles(p), [body, '']);
      assert.equal(p.frame().primaryCues[0].annotations?.[0]?.reading, outcome === 'success' ? reading : undefined);
      assert.equal(p.translations.length, 0);
    } finally { disposeAll(); }
  }
});

test('D015 0e7389e4 fd3c2b5f e286df48 8fcbcfc8 A B A routes reject old readiness across query rewrites', async () => {
  const sites = [
    { siteId: 'netflix', first: 'https://www.netflix.com/watch/42', second: 'https://www.netflix.com/watch/43', away: 'https://www.netflix.com/browse', media: 'netflix:42' },
    { siteId: 'youtube', first: 'https://www.youtube.com/watch?v=historya01', second: 'https://www.youtube.com/watch?v=historyb02', away: 'https://www.youtube.com/', media: 'youtube:historya01' },
    { siteId: 'bilibili', first: 'https://www.bilibili.com/video/BV1TEST00001?p=1', second: 'https://www.bilibili.com/video/BV1TEST00001?p=2',
      away: 'https://www.bilibili.com/', media: 'bilibili:BV1TEST00001:99887766' },
  ];
  for (const { siteId, first, second, away, media } of sites) for (const completionOrder of [[0, 2, 1], [2, 1, 0], [1, 0, 2]]) {
    const p = await page({}, { siteId, href: first, deferReadiness: true });
    if (siteId === 'bilibili') { p.announceBilibili(99887766, [english]); await flush(); }
    const old = p.readiness.at(-1);
    const same = new URL(first); same.searchParams.set('ref', 'history'); same.hash = 'same';
    p.go(same.href); await p.advance(500); await flush();
    assert.equal(p.readiness.at(-1), old);
    p.go(second); await p.advance(500); await flush();
    if (siteId === 'bilibili') { p.announceBilibili(99887767, [french]); await flush(); }
    const other = p.readiness.at(-1);
    p.go(away); await p.advance(500); await flush();
    assert.equal(p.pageState().session.mediaId, '');
    p.go(first); await p.advance(500); await flush();
    if (siteId === 'bilibili') { p.announceBilibili(99887766, [english]); await flush(); }
    const current = p.readiness.at(-1);
    assert.equal(new Set([old, other, current]).size, 3);
    let configured = false;
    for (const index of completionOrder) {
      [old, other, current][index].respond({ configured: index === 2 });
      if (index === 2) configured = true;
      await flush();
      assert.equal(p.pageState().session.mediaId, media);
      assert.equal(p.pageState().providerReadiness.configured, configured);
    }
    disposeAll();
  }
});

test('D016 fd3c2b5f eae1dc7f retired video generations cannot trigger rendering or remounts', async () => {
  const p = await page();
  const videos = [p.video];
  for (const generation of [1, 2, 3]) {
    const active = p.replaceVideo();
    for (const video of videos) {
      const count = p.frames.length, mounts = p.stats.mounts;
      for (const event of ['timeupdate', 'seeking', 'seeked', 'fullscreenchange']) video.emit(event);
      assert.equal(p.frames.length, count, `retired generation ${generation}`);
      assert.equal(p.stats.mounts, mounts);
    }
    const before = p.frames.length;
    active.emit('timeupdate');
    assert.equal(p.frames.length, before + 1);
    videos.push(active);
  }
});

test('D017 fd3c2b5f 0c1eec35 BFCache holds ownership until the first final pagehide', async () => {
  for (const restores of [0, 1, 3]) {
    const p = await page({ secondSubtitle: { kind: 'off' } });
    const pending = defer();
    p.queueLoad('en', pending.promise); p.report([english]); await flush();
    for (let i = 0; i < restores; i++) {
      p.fireWindow('pagehide', { persisted: true });
      p.fireWindow('pageshow', { persisted: true });
      assert.equal(p.state().mediaId, 'netflix:42');
      const frames = p.frames.length;
      p.video.emit('timeupdate');
      assert.ok(p.frames.length > frames);
    }
    p.fireWindow('pagehide', { persisted: false }); await flush();
    const stats = { ...p.stats }, frames = p.frames.length;
    p.fireWindow('pagehide', { persisted: false });
    p.fireWindow('pageshow', { persisted: true });
    p.video.emit('timeupdate');
    pending.resolve(cue('late')); await flush();
    assert.equal(p.state(), undefined);
    assert.equal(p.frames.length, frames);
    assert.deepEqual(p.stats, stats);
    disposeAll();
  }
});

test('D024 30fc0619 current cue, native Off and display toggle update the live renderer together', async () => {
  const p = await page({ secondSubtitle: { kind: 'off' } }, { siteId: 'youtube', href: 'https://www.youtube.com/watch?v=historya01' });
  const pending = defer();
  p.setCues('en', pending.promise);
  p.report([english]);
  await flush();
  const actual = [];
  const snapshot = (phase) => {
    const { nativeSelection, session } = p.state();
    actual.push([phase, nativeSelection.state, session.subtitlesVisible, p.frame().primaryCues?.[0]?.text ?? '', p.hidden.at(-1)]);
  };
  const at = async (time) => {
    p.video.currentTime = time;
    p.video.emit('timeupdate');
    await flush();
  };
  const toggle = async () => { p.toggle(); await flush(); };
  snapshot('pending');
  pending.resolve([{ startMs: 4000, endMs: 6000, text: 'Current replacement' }]);
  await flush();
  snapshot('future');
  await at(5);
  snapshot('current');
  await at(7);
  snapshot('expired');
  await toggle();
  snapshot('hidden');
  p.emit(null); await flush();
  snapshot('off and hidden');
  await toggle();
  await at(5);
  snapshot('off at cue');
  p.emit('en'); await flush();
  snapshot('enabled again');
  assert.deepEqual(actual, [
    ['pending', 'selected', true, '', false],
    ['future', 'selected', true, '', false],
    ['current', 'selected', true, 'Current replacement', true],
    ['expired', 'selected', true, '', false],
    ['hidden', 'selected', false, '', true],
    ['off and hidden', 'off', false, '', false],
    ['off at cue', 'off', true, '', false],
    ['enabled again', 'selected', true, 'Current replacement', true],
  ]);
});

test('D025 c1ebf88d 53cf2aa3 stale selection revisions cannot displace the active menu choice', async () => {
  const initial = createPlaybackSession({ mediaId: 'netflix:42', contextKey: 'netflix:42' }, createDefaultSettings('en'));
  for (const olderFirst of [true, false]) for (const context of ['netflix:42', 'netflix:43']) {
    const event = (key, revision, contextKey) => ({ type: 'selection', observedAt: 1, event: { cause: 'external', snapshot: {
      ...initial.nativeSelection, contextKey, revision, state: 'selected', trackKey: key,
    } } });
    const fresh = event('es', 7, initial.contextKey);
    const stale = event('fr', context === initial.contextKey ? 6 : 80, context);
    const sequence = olderFirst ? [stale, fresh] : [fresh, stale];
    const final = [...sequence, fresh].reduce(reducePlaybackSession, initial);
    assert.deepEqual(final.nativeSelection, fresh.event.snapshot);
  }
  for (const actions of [['fr', 'es'], ['es', 'fr']]) {
    const p = await page({ secondSubtitle: { kind: 'off' } });
    p.report([english, french, spanish]); await flush();
    for (const key of actions) {
      assert.equal(await p.menuAction({ type: 'firstSubtitle', trackKey: key }), true);
      await flush();
      assert.equal(p.state().nativeSelection.trackKey, key);
    }
    assert.deepEqual(p.selects.slice(-2), actions);
    assert.deepEqual(p.writes, []);
    disposeAll();
  }
});

test('D023 30fc0619 saved target reaches the site adapter before its first snapshot subscription', async () => {
  for (const myLanguage of ['ja', 'fr', 'de']) {
    const p = await page({ myLanguage }, { siteId: 'youtube', href: 'https://www.youtube.com/watch?v=historya01',
      initialSnapshot: { revision: 1, state: 'selected', trackKey: 'en', recommendedTrackKey: 'en' } });
    const observed = p.order.indexOf('observePageData');
    assert.ok(observed > 0);
    assert.equal(p.order.slice(0, observed).filter((entry) => entry.startsWith('language:')).at(-1), `language:${myLanguage}`);
    disposeAll();
  }
});

test('D029 05f37add every settings language is accepted by the live menu, with no effect for obsolete codes', async () => {
  const p = await page({ myLanguage: 'en', secondSubtitle: { kind: 'off' } });
  p.report([english]); await flush();
  for (const language of targetLanguages()) {
    assert.equal(await p.menuAction({ type: 'targetLanguage', language }), true, language);
    assert.equal(p.languageCalls.at(-1), language);
  }
  const count = p.languageCalls.length;
  for (const language of ['pt', 'EN', 'invalid', '']) {
    assert.equal(await p.menuAction({ type: 'targetLanguage', language }), false, language);
    assert.equal(p.languageCalls.length, count);
  }
  assert.deepEqual(p.writes, []);
});
test('D036 d8005ddc a0c60e3b 4669feb3 content takeover follows effective permission across enable and intent changes', async () => {
  const p = await page({ secondSubtitle: { kind: 'off' } });
  p.report([english]); await flush();
  const state = { enabled: true, intent: true, authorized: true };
  for (const [axis, value] of [['authorized', false], ['intent', false], ['authorized', true], ['enabled', false],
    ['intent', true], ['authorized', false], ['enabled', true], ['authorized', true], ['intent', false], ['intent', true]]) {
    state[axis] = value;
    if (axis === 'authorized') p.notifyPermission(value);
    if (axis === 'intent') p.storageChange({ sites: { netflix: value, youtube: true, bilibili: true } });
    if (axis === 'enabled') p.storageChange({ enabled: value });
    await flush();
    const takeover = state.enabled && state.intent && state.authorized;
    assert.equal(p.hidden.at(-1), takeover, axis);
    assert.equal(p.frame()?.primaryCues?.[0]?.text ?? null, takeover ? 'Hello.' : null, axis);
    assert.deepEqual(p.writes, []);
  }
});

test('D033 25eccac4 complete snapshots retract missing tracks despite manifest arrival order', async () => {
  for (const current of [english, french, spanish]) {
    const p = await page({ secondSubtitle: { kind: 'off' } });
    const obsolete = [english, french, spanish].filter(({ key }) => key !== current.key);
    p.report(obsolete); await flush();
    p.emit(current.key); p.report([current]); await flush();
    for (const report of [obsolete, [current, ...obsolete], []]) {
      p.reportManifest(report); await flush();
      assert.deepEqual(Array.from(p.state().tracks, ({ key }) => key), [current.key]);
    }
    p.go('https://www.netflix.com/watch/43'); await p.advance(500); await flush();
    assert.equal(p.pageState().session.mediaId, 'netflix:43');
    assert.deepEqual(Array.from(p.state().tracks), []);
    p.emit(obsolete[0].key); p.report([obsolete[0]]); await flush();
    assert.deepEqual(Array.from(p.state().tracks, ({ key }) => key), [obsolete[0].key]);
    p.go('https://www.netflix.com/watch/42'); await p.advance(500); await flush();
    assert.deepEqual(Array.from(p.state().tracks), []);
    disposeAll();
  }
});
