import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import { createDom } from './helpers/domFixture.mjs';
import { prepareModuleGraph } from './helpers/esm-test-loader.mjs';
import { createWorker, createBilibiliFetcher, bilibiliSender, BILIBILI_CONTEXT_P1, BILIBILI_CONTEXT_P2,
  BILIBILI_MEDIA_P1, BILIBILI_MEDIA_P2 } from './helpers/translationWorkerHarness.mjs';
import { createService } from '../../extension/src/background/bilibili_context';
import { createInstaller } from '../../extension/src/background/youtube_bridge';
import { createNetflixMenu } from '../../extension/src/content/netflixNativeMenu';
import { createNetflixDom } from '../../extension/src/content/netflixDom';
import { createSiteAccess } from '../../extension/src/background/site_access';
import { createBilibiliPlayer } from '../../extension/src/content/bilibiliPlayer';
import { createYouTubeAdapter } from '../../extension/src/content/youtubeAdapter';
import { waitForCondition } from './helpers/test-wait.mjs';

const fixture = (name) => JSON.parse(readFileSync(new URL(`../../cases/bilibili/${name}.json`, import.meta.url), 'utf8'));
const playerFixture = fixture('player');
const parts = fixture('pagelist');
const subtitle = fixture('subtitle-available');
const youtubeFixture = JSON.parse(readFileSync(new URL('../../cases/youtube/captions.json', import.meta.url), 'utf8'));
const bodyUrl = 'https://www.youtube.com/api/timedtext';
const pageUrl = (id) => `https://www.youtube.com/watch?v=${id}`;
const watch = 'historya01';
const other = 'historyb02';
const plain = structuredClone;
const modules = {
  pageBridge: new URL('../../extension/src/page/bilibili-page-bridge.ts', import.meta.url),
  contentBridge: new URL('../../extension/src/content/bilibiliPageBridge.ts', import.meta.url),
};
const graph = await prepareModuleGraph({ modules, stubs: [{ specifier: 'wxt/utils/inject-script', code: `
export async function injectScript(path, { modifyScript }) { const script = { async: true }; modifyScript(script); await globalThis.mountScript(path, script); }
` }] });

test('D016 eae1dc7f Bilibili root replacement disconnects retired player observers and emits one new video', () => {
  const { document, window } = createDom({ href: 'https://www.bilibili.com/video/BV1TEST00001?p=1' });
  document.dispatchEvent = ({ type }) => { for (const fn of document.listeners.get(type) ?? []) fn(); };
  const observers = [];
  window.MutationObserver = class {
    constructor(fn) { this.notify = fn; this.connected = false; observers.push(this); }
    observe(target) { this.target = target; this.connected = true; }
    disconnect() { this.connected = false; }
  };
  window.getComputedStyle = () => ({ position: 'relative' });
  const rootFor = () => {
    const root = document.createElement('div'), wrap = document.createElement('div'), video = document.createElement('video');
    root.className = 'bpx-player-container'; wrap.className = 'bpx-player-video-wrap';
    root.getBoundingClientRect = () => ({ width: 800, height: 450 });
    wrap.append(video); root.append(wrap); document.body.append(root);
    return { root, video };
  };
  let active = rootFor();
  const player = createBilibiliPlayer({ pageWindow: window, pageDocument: document, routeContext: () => ({ contextKey: 'part:1' }), getTracks: () => [] });
  const videos = [];
  const unsubscribe = player.observeVideos((video) => videos.push(video));
  const discovery = observers.find(({ target }) => target === document.documentElement);
  assert.ok(discovery);
  assert.deepEqual(videos, [active.video]);
  for (const count of [2, 3, 4]) {
    const previous = active.root;
    previous.remove(); active = rootFor();
    discovery.notify([]); discovery.notify([]);
    assert.equal(videos.length, count);
    assert.equal(videos.at(-1), active.video);
    assert.ok(observers.filter(({ target }) => target === previous).every(({ connected }) => !connected));
    assert.ok(observers.some(({ target, connected }) => target === active.root && connected));
  }
  unsubscribe(); player.dispose();
  assert.ok(observers.every(({ connected }) => !connected));
});

test('D001 6b132349 D016 fd3c2b5f eae1dc7f real adapter moves fullscreen and playback notifications to the replacement video', () => {
  const { window, document } = createDom({ href: pageUrl(watch) });
  const adapter = createYouTubeAdapter({ pageWindow: window, pageDocument: document, runtime: {} });
  const video = () => document.createElement('video');
  const targets = Array.from({ length: 4 }, video);
  const history = [];
  const fireFullscreen = () => {
    for (const name of ['webkitfullscreenchange', 'fullscreenchange']) {
      for (const listener of document.listeners.get(name) ?? []) listener();
    }
  };
  for (const [index, current] of targets.entries()) {
    const stop = adapter.bindPlayback(current, {
      timeupdate: () => history.push([index, 'time']), seeked: () => history.push([index, 'seek']),
      fullscreenchange: () => history.push([index, 'fullscreen']),
    });
    for (const target of targets) { target.dispatchEvent('timeupdate'); target.dispatchEvent('seeked'); }
    document.webkitFullscreenElement = current; fireFullscreen(); fireFullscreen();
    assert.deepEqual(history.splice(0), [[index, 'time'], [index, 'seek'], [index, 'fullscreen']]);
    stop(); stop();
    document.webkitFullscreenElement = null; fireFullscreen();
    assert.deepEqual(history, []);
    assert.equal(document.listeners.get('webkitfullscreenchange')?.size ?? 0, 0);
    assert.equal(document.listeners.get('fullscreenchange')?.size ?? 0, 0);
  }
  adapter.dispose();
});

test('D018 cd6fc1b6 body dispatch requires the current site and track identity before opening the CDN port', async () => {
  const calls = [];
  const worker = createWorker(async (url, options) => {
    calls.push({ url: String(url), redirect: options.redirect });
    assert.equal(options.credentials, 'omit');
    if (new URL(url).searchParams.has('redirect')) throw new Error('browser redirect rejected');
    return new Response('fixture body');
  });
  for (const eventId of [watch, other]) for (const videoId of [watch, other]) for (const path of ['timedtext', 'different']) {
    const source = { id: 'extension-id', tab: { url: pageUrl(eventId) } };
    const url = `${bodyUrl.replace('timedtext', path)}?v=${videoId}&lang=en`;
    const count = calls.length;
    const result = await worker({ type: 'BILAYER_FETCH_SUBTITLE', url }, source);
    const allowed = path === 'timedtext' && eventId === videoId;
    assert.equal(result.ok, allowed);
    assert.equal(calls.length, count + Number(allowed));
    if (allowed) assert.deepEqual(calls.at(-1), { url, redirect: 'error' });
  }
  const result = await worker({ type: 'BILAYER_FETCH_SUBTITLE', url: `${bodyUrl}?v=${watch}&redirect=1` }, { id: 'extension-id', tab: { url: pageUrl(watch) } });
  assert.equal(result.ok, false);
  assert.equal(calls.at(-1).redirect, 'error');

  const bili = createBilibiliFetcher({ subtitle: 'subtitle-available.json' });
  const lookup = createWorker(bili.fetcher);
  const source = bilibiliSender(1);
  for (const mediaId of [BILIBILI_MEDIA_P1, 'bilibili:BV1TEST00001:99887767']) {
    for (const trackKey of ['bilibili:101:en:u-u', 'bilibili:999:en:u-u']) {
      const before = bili.calls.filter(({ url }) => String(url).includes('hdslb.com')).length;
      const response = await lookup({ type: 'BILAYER_FETCH_BILIBILI_SUBTITLE', mediaId, contextKey: BILIBILI_CONTEXT_P1, trackKey }, source);
      const valid = trackKey.includes(':101:') && mediaId === BILIBILI_MEDIA_P1;
      assert.equal(response.ok, valid);
      assert.equal(bili.calls.filter(({ url }) => String(url).includes('hdslb.com')).length - before, Number(valid));
    }
  }
});

test('D019 901c39dd subtitle presence is projected only from the verified part and complete player response', async () => {
  for (const part of [1, 2]) for (const state of ['tracks', 'empty', 'truncated', 'absent', 'wrong-cid']) {
    const cid = parts.data[part - 1].cid;
    const calls = [];
    const service = createService({ async fetchImpl(input) {
      const url = new URL(input);
      calls.push(url.pathname);
      return Response.json(parts);
    } });
    const trackRows = subtitle.data.subtitle.subtitles;
    const actual = await service.resolve(`https://www.bilibili.com/video/BV1TEST00001?p=${part}`, `bilibili:BV1TEST00001:p:${part}`, async (request) => {
      assert.equal(request.cid, cid);
      return { ok: true, status: 200, apiCode: 0, player: { bvid: 'BV1TEST00001',
        aid: playerFixture.data.aid ?? playerFixture.data.view?.aid, cid: state === 'wrong-cid' ? cid + 100 : cid,
        needLogin: false, subtitles: state === 'absent' ? null : state === 'empty' ? [] : trackRows,
        reportedTrackCount: state === 'empty' ? 0 : trackRows.length,
        trackListComplete: state === 'tracks' || state === 'empty' } };
    });
    assert.deepEqual(calls, ['/x/player/pagelist']);
    if (state === 'wrong-cid') {
      assert.equal(actual.ok, false);
      assert.equal(actual.readDiagnostic.reason, 'identity_mismatch');
    } else {
      assert.equal(actual.mediaId, `bilibili:BV1TEST00001:${cid}`);
      assert.equal(actual.availability, state === 'tracks' ? 'available' : state === 'empty' ? 'none' : 'unread', state);
      assert.equal(actual.tracks.length, state === 'tracks' ? trackRows.length : 0, state);
    }
  }
});

function nativeWorld() {
  const outputs = [], listeners = new Map(), timers = new Set();
  class Xhr {
    responseType = '';
    callbacks = [];
    open() {}
    send() {}
    addEventListener(type, fn) { if (type === 'load') this.callbacks.push(fn); }
    complete(value) {
      this.status = 200;
      this.responseText = JSON.stringify(value);
      for (const fn of this.callbacks) fn.call(this);
    }
  }
  const window = { location: null, XMLHttpRequest: Xhr, async fetch() { throw new Error('bridge started an active request'); },
    addEventListener(type, callback) { listeners.set(type, callback); }, postMessage(data) { outputs.push(plain(data)); } };
  window.top = window;
  const move = (part, video = 'BV1TEST00001') => { window.location = new URL(`https://www.bilibili.com/video/${video}?p=${part}`); };
  move(1);
  graph.run({ window, setTimeout: (fn) => { timers.add(fn); return fn; }, clearTimeout: (fn) => timers.delete(fn) }).modules.pageBridge.installBilibiliPageBridge();
  const send = (data) => listeners.get('message')({ source: window, origin: window.location.origin, data: { source: 'bilayer-bridge', ...data } });
  const key = (part) => `bilibili:BV1TEST00001:p:${part}`;
  return { move, read(part, requestId) {
    send({ type: 'read-bilibili-player-v2', requestId, contextKey: key(part), cid: 99887765 + part });
    return () => outputs.find((message) => message.requestId === requestId);
  }, clear(part) { send({ type: 'clear-bilibili-player-observations', routeTransition: true, preserveContextKey: key(part) }); }, native(part) {
    const xhr = new window.XMLHttpRequest();
    const cid = 99887765 + part;
    xhr.open('GET', `https://api.bilibili.com/x/player/wbi/v2?aid=123&cid=${cid}&w_rid=fixture&wts=10`);
    xhr.send();
    return (id, bvid = 'BV1TEST00001') => xhr.complete({ code: 0, data: { bvid, aid: 123, cid,
      need_login_subtitle: false, subtitle: { subtitles: [{ id_str: id, lan: 'en', lan_doc: 'English', subtitle_url: subtitle.data.subtitle.subtitles[0].subtitle_url }] } } });
  } };
}

test('D020 cd6fc1b6 43067560 bff8ac21 native part prefetch crosses the route tick without crossing video identity', () => {
  for (const completion of ['before', 'after']) for (const stale of [true, false]) {
    const w = nativeWorld();
    w.native(1)('101');
    const next = w.native(2);
    if (completion === 'before') next('202');
    w.move(2); w.clear(2);
    const read = w.read(2, 'part-two-history');
    if (completion === 'after') next('202');
    if (stale) w.native(2)('303', 'BV1NEXT00002');
    assert.equal(read()?.ok, true);
    assert.equal(read().player.subtitles[0].id_str, '202');
    w.move(1); w.clear(1);
    const back = w.read(1, 'part-one-history');
    assert.equal(back()?.player?.subtitles[0]?.id_str, '101');
  }
  for (const staleFirst of [false, true]) {
    const w = nativeWorld();
    const old = w.native(1);
    w.move(1, 'BV1NEXT00002'); w.clear(1);
    w.move(1); w.clear(1);
    const current = w.native(1);
    const result = w.read(1, 'new-generation');
    if (staleFirst) { old('101'); assert.equal(result(), undefined); }
    current('202');
    if (!staleFirst) old('101');
    assert.equal(result()?.player?.subtitles[0]?.id_str, '202');
    assert.equal(w.read(1, 'later-generation')()?.player?.subtitles[0]?.id_str, '202');
  }
});

test('D020 cd6fc1b6 43067560 bff8ac21 background verifies bridged part observations before publishing each context', async () => {
  for (const prefetchPart of [1, 2]) {
    const bridge = nativeWorld();
    const { fetcher } = createBilibiliFetcher();
    fetcher.readBilibiliPage = (request, page) => {
      const part = Number(new URL(page).searchParams.get('p'));
      return bridge.read(part, request.requestId)();
    };
    const worker = createWorker(fetcher);
    const contextKeys = [BILIBILI_CONTEXT_P1, BILIBILI_CONTEXT_P2];
    const mediaIds = [BILIBILI_MEDIA_P1, BILIBILI_MEDIA_P2];
    const read = (part, contextKey = contextKeys[part - 1]) => worker({ type: 'BILAYER_GET_BILIBILI_CONTEXT', contextKey }, bilibiliSender(part));
    bridge.move(prefetchPart); bridge.clear(prefetchPart);
    bridge.native(prefetchPart)(`10${prefetchPart}`);
    const next = 3 - prefetchPart;
    bridge.native(next)(`10${next}`);
    for (const part of [prefetchPart, next, prefetchPart]) {
      bridge.move(part); bridge.clear(part);
      const verified = await read(part);
      assert.equal(verified.ok, true, `verified part ${part}`);
      assert.equal(verified.contextKey, contextKeys[part - 1]);
      assert.equal(verified.mediaId, mediaIds[part - 1]);
      assert.match(verified.tracks[0]?.key, new RegExp(`^bilibili:10${part}:`));
      const stale = await read(part, contextKeys[2 - part]);
      assert.equal(stale.ok, false);
      assert.equal(stale.errorCode, 'configuration');
    }
  }
});

test('D021 cd6fc1b6 5fb1c5e6 Bilibili injection shares the in-flight gate and reopens after host failure', async () => {
  for (const delayedRoot of [false, true]) for (const fault of ['none', 'sync', 'rejected']) {
    const fail = fault !== 'none';
    const listeners = new Map(), observers = [], attempts = [];
    const document = { documentElement: delayedRoot ? null : {}, head: null,
      addEventListener(type, fn) { listeners.set(type, fn); }, removeEventListener(type) { listeners.delete(type); } };
    const window = { location: new URL('https://www.bilibili.com/video/BV1TEST00001?p=1'), addEventListener() {}, removeEventListener() {} };
    window.top = window;
    const { modules: { contentBridge } } = graph.run({ document, window,
      MutationObserver: class { constructor(fn) { observers.push(fn); } observe() {} disconnect() {} },
      mountScript(path, script) {
        const gate = Promise.withResolvers(); attempts.push({ path, script, ...gate });
        if (fault === 'sync' && attempts.length === 1) throw new Error('fixture synchronous platform failure');
        return gate.promise;
      },
    });
    const bridge = contentBridge.createBilibiliPageBridge({ pageDocument: document, pageWindow: window,
      isDisabled: () => false, routeContext: () => null, getVerifiedContext: () => null, onPlayerObserved() {}, onNativeSubtitleChange() {} });
    const users = [bridge.injectBridge(), bridge.injectBridge()];
    if (delayedRoot) {
      assert.equal(attempts.length, 0);
      const callbacks = [...observers, ...listeners.values()];
      assert.ok(callbacks.length > 0);
      document.documentElement = {};
      for (const notify of [...callbacks, ...callbacks]) notify();
    }
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].path, '/bilibili-page-bridge.js');
    assert.equal(attempts[0].script.async, false);
    if (fault === 'rejected') attempts[0].reject(new Error('fixture load failed'));
    if (!fail) attempts[0].resolve();
    assert.deepEqual(await Promise.all(users), [!fail, !fail]);
    const retry = bridge.injectBridge();
    if (fail) { assert.equal(attempts.length, 2); attempts[1].resolve(); }
    else assert.equal(attempts.length, 1);
    assert.equal(await retry, true);
    bridge.dispose();
    assert.equal(listeners.size, 0);
  }
});

test('D021 cd6fc1b6 5fb1c5e6 a timed-out root observer cannot mount after a successful retry', async () => {
  for (const putRoot of ['head', 'documentElement']) {
    const observers = [], timers = new Map(), injected = [];
    const document = { documentElement: null, head: null, addEventListener() {}, removeEventListener() {} };
    const window = { location: new URL('https://www.bilibili.com/video/BV1TEST00001?p=1'), addEventListener() {}, removeEventListener() {} };
    window.top = window;
    const { modules: { contentBridge } } = graph.run({ document, window,
      MutationObserver: class {
        constructor(notify) { this.notify = notify; observers.push(this); }
        observe() { this.connected = true; }
        disconnect() { this.connected = false; }
      },
      setTimeout(fn) { const id = timers.size + 1; timers.set(id, fn); return id; },
      clearTimeout(id) { timers.delete(id); },
      async mountScript(path) { injected.push(path); },
    });
    const bridge = contentBridge.createBilibiliPageBridge({ pageDocument: document, pageWindow: window,
      isDisabled: () => false, routeContext: () => null, getVerifiedContext: () => null, onPlayerObserved() {}, onNativeSubtitleChange() {} });
    try {
      const timedOut = bridge.injectBridge(), joined = bridge.injectBridge();
      assert.equal(observers.length, 1);
      assert.equal(timers.size, 1);
      [...timers.values()][0]();
      assert.deepEqual(await Promise.all([timedOut, joined]), [false, false]);
      assert.equal(observers[0].connected, false);
      assert.deepEqual(injected, []);
      document[putRoot] = {};
      observers[0].notify();
      assert.equal(await bridge.injectBridge(), true);
      observers[0].notify();
      assert.deepEqual(injected, ['/bilibili-page-bridge.js']);
      assert.equal(timers.size, 0);
    } finally { bridge.dispose(); }
  }
});

test('D022 ffa28d5d a76a3b6f 34dec4f6 485728df MAIN injection gates frames and rejects stale navigation acknowledgements', async () => {
  for (const frameId of [0, 1]) for (const ending of ['same', 'navigation', 'failure']) {
    let current = pageUrl(watch);
    const installed = [], started = Promise.withResolvers(), release = Promise.withResolvers();
    const runtime = { runtime: { id: 'fixture' }, tabs: { async get() { return { url: current }; } },
      scripting: { async executeScript(options) { installed.push(plain(options)); started.resolve(); await release.promise; } } };
    const { install } = createInstaller({ runtime });
    const sender = { id: 'fixture', frameId, url: current, tab: { id: 4, url: current } };
    const message = { type: 'BILAYER_INSTALL_YOUTUBE_BRIDGE', videoId: watch };
    const requests = [install(message, sender), install(message, sender)];
    if (frameId === 0) {
      await started.promise;
      if (ending === 'navigation') current = pageUrl(other);
      if (ending === 'failure') release.reject(new Error('host failure')); else release.resolve();
    }
    const expected = frameId !== 0 ? { ok: false, errorCode: 'configuration' }
      : ending === 'same' ? { ok: true, videoId: watch }
        : { ok: false, errorCode: ending === 'navigation' ? 'context_changed' : 'unavailable' };
    assert.deepEqual(plain(await Promise.all(requests)), [expected, expected]);
    assert.deepEqual(installed, frameId === 0 ? [{ target: { tabId: 4 }, world: 'MAIN', files: ['/youtube-page-bridge.js'] }] : []);
    if (frameId === 0 && ending === 'failure') {
      runtime.scripting.executeScript = async (options) => { installed.push(plain(options)); };
      assert.deepEqual(plain(await install(message, sender)), { ok: true, videoId: watch });
      assert.equal(installed.length, 2);
    }
  }
});

test('D022 ffa28d5d a76a3b6f 34dec4f6 485728df content waits for the current caption handshake after MAIN acknowledgement', async () => {
  for (const bad of ['video', 'request', 'origin']) {
    const { window, document } = createDom({ href: pageUrl(watch) });
    const queries = [], reports = [], installs = [];
    window.postMessage = (value) => { queries.push(value); };
    const adapter = createYouTubeAdapter({ pageWindow: window, pageDocument: document,
      runtime: { runtime: { async sendMessage(message) { installs.push(message); return { ok: true, videoId: watch }; } } } });
    const off = adapter.observePageData((report) => reports.push(report));
    try {
      let settled = false;
      const handshake = adapter.injectBridge().then((ok) => { settled = true; return ok; });
      const joinedHandshake = adapter.injectBridge();
      await waitForCondition(() => queries.some(({ type }) => type === 'query-youtube-caption-tracks'), 'no handshake query');
      const query = queries.find(({ type }) => type === 'query-youtube-caption-tracks');
      assert.equal(installs.length, 1);
      assert.equal(settled, false);
      const packet = { source: 'youtube-player', videoId: watch, requestId: query.requestId,
        captionTracks: youtubeFixture.captionTracks, reportedTrackCount: youtubeFixture.captionTracks.length, translationLanguages: [] };
      const message = (payload, origin = window.location.origin) => {
        for (const listener of window.listeners.get('message') ?? []) listener({ source: window, origin,
          data: { source: 'bilayer-bridge', type: 'youtube-caption-tracks', payload } });
      };
      message({ ...packet, ...(bad === 'video' && { videoId: other }), ...(bad === 'request' && { requestId: 'previous' }) },
        bad === 'origin' ? 'https://not-the-page.invalid' : window.location.origin);
      await Promise.resolve();
      assert.equal(settled, false);
      assert.equal(reports.length, 0);
      message(packet);
      assert.deepEqual(await Promise.all([handshake, joinedHandshake]), [true, true]);
      assert.equal(installs.length, 1);
      assert.equal(queries.filter(({ type }) => type === 'query-youtube-caption-tracks').length, 1);
      assert.equal(reports.length, 1);
    } finally { off(); adapter.dispose(); }
  }
});
test('D024 260ee4ec runtime Netflix hide style targets renderers and leaves the subtitle toggle operable', () => {
  for (const rendererClass of ['player-timedtext', 'player-timedtext-text-container', 'image-based-subtitles']) {
    const { window, document } = createDom();
    const player = document.createElement('div'), renderer = document.createElement('div'), toggle = document.createElement('button');
    player.setAttribute('data-uia', 'player');
    renderer.setAttribute('class', rendererClass);
    toggle.setAttribute('data-uia', 'control-audio-subtitle');
    player.append(renderer, toggle); document.body.append(player);
    const dom = createNetflixDom(window, document, () => true);
    let clicked = 0;
    toggle.addEventListener('click', () => clicked++);
    for (const state of [false, true, true, false, true]) {
      dom.setHidden(state);
      const styles = document.querySelectorAll('#bilayer-native-hide-style');
      assert.equal(styles.length, Number(state));
      if (state) {
        const affected = Array.from(styles[0].textContent.matchAll(/([^{}]+)\{[^}]*hidden[^}]*\}/g), ([, rule]) => rule)
          .flatMap((rule) => rule.split(',').flatMap((selector) => Array.from(document.querySelectorAll(selector.trim()))));
        assert.ok(affected.includes(renderer));
        assert.ok(!affected.includes(toggle));
      }
      assert.equal(toggle.hidden, false);
      toggle.dispatchEvent('click');
    }
    assert.equal(clicked, 5);
    dom.dispose();
    assert.equal(document.querySelectorAll('#bilayer-native-hide-style').length, 0);
  }
});

test('D034 3ae49b37 0b9d0fbb d2178faa replacement panes synchronize one entry and defer More until after native close', () => {
  for (const ordering of ['normal', 'dispose-before-frame']) for (const width of [390, 920]) {
    const { window, document } = createDom();
    const frames = new Map(), events = [];
    let token = 0, panel = null, mutation;
    window.KeyboardEvent = class { constructor(type, options) { Object.assign(this, { type }, options); } };
    window.requestAnimationFrame = (fn) => { frames.set(++token, fn); return token; };
    window.cancelAnimationFrame = (id) => frames.delete(id);
    const menu = createNetflixMenu(window, document, { panel: () => panel, observe(fn) { mutation = fn; return () => { mutation = null; }; },
      snapshot: () => ({ playerBounds: { top: 10, width, height: 600 }, controlsBounds: { top: 555 } }) }, () => []);
    const controller = menu.observe({ render: () => ({ title: 'fixture', items: [{ id: 'more', title: 'More' }] }),
      onUnsupported: () => events.push('unsupported'), onMore: () => events.push('more'), onAction() {} });
    const fixturePanel = (supported) => {
      const box = document.createElement('section');
      box.rect = { width: 288, height: 160 };
      const columns = document.createElement('div');
      const audio = document.createElement('div'), subtitles = document.createElement('div');
      audio.rect = subtitles.rect = { width: 140, height: 120 };
      const list = document.createElement('ul');
      const selected = document.createElement('li'), plainItem = document.createElement('li');
      selected.setAttribute('data-uia', 'subtitle-item-selected-English');
      plainItem.setAttribute('data-uia', 'subtitle-item-French');
      if (supported) selected.append(document.createElement('svg'));
      list.append(selected, plainItem); subtitles.append(document.createElement('h3'), list);
      columns.append(audio, subtitles); box.append(columns); document.body.append(box);
      box.addEventListener('keydown', ({ key }) => { if (key === 'Escape') events.push('escape'); });
      return box;
    };
    panel = fixturePanel(false);
    for (let i = 0; i < 3; i++) mutation();
    assert.deepEqual(events, ['unsupported']);
    panel.remove(); panel = fixturePanel(true);
    for (let i = 0; i < 3; i++) mutation();
    assert.equal(controller.status, 'mounted');
    assert.equal(panel.querySelectorAll('[data-bilayer-entry]').length, 1);
    assert.equal(panel.querySelectorAll('[data-bilayer-native-column]').length, 1);
    if (width < 450) panel.querySelector('[data-bilayer-entry]').dispatchEvent('click');
    panel.querySelector('[data-bilayer-item="more"]').dispatchEvent('click');
    assert.deepEqual(events, ['unsupported', 'escape']);
    if (ordering === 'dispose-before-frame') controller.dispose();
    for (const fn of frames.values()) fn();
    assert.deepEqual(events, ordering === 'normal' ? ['unsupported', 'escape', 'more'] : ['unsupported', 'escape']);
    controller.dispose();
    assert.equal(panel.querySelectorAll('[data-bilayer-entry]').length, 0);
    assert.equal(panel.querySelectorAll('.bilayer-netflix-subtitle-dock').length, 0);
    assert.equal(panel.querySelectorAll('ul').length, 1);
    assert.equal(panel.querySelectorAll('li').length, 2);
    assert.equal(panel.querySelectorAll('[data-bilayer-native-column]').length, 0);
    assert.equal(mutation, null);
  }
});

test('D036 d8005ddc a0c60e3b 4669feb3 permission reads cannot authorize an origin that changed during the browser check', async () => {
  for (const website of ['https://www.netflix.com/watch/42', pageUrl(watch)]) {
    for (const result of ['granted', 'denied', 'moved', 'error', 'child']) {
      const href = new URL(website);
      let current = website, complete;
      const runtime = { runtime: { id: 'fixture' }, permissions: { contains(request, cb) {
        assert.deepEqual(request.origins, [`${href.origin}/*`]);
        complete = cb;
      } } };
      const access = createSiteAccess({ runtime, isAllowedSender: () => true, currentTabUrl: async () => current });
      const check = access.handle({ type: 'BILAYER_GET_CONTENT_SITE_ACCESS' },
        { frameId: result === 'child' ? 2 : 0, id: 'fixture', url: website, tab: { id: 9, url: website } });
      if (result === 'child') {
        assert.deepEqual(await check, { ok: false, errorCode: 'configuration' });
        assert.equal(complete, undefined);
        continue;
      }
      await waitForCondition(() => Boolean(complete), 'permission API did not receive request');
      if (result === 'moved') current = href.hostname === 'www.netflix.com' ? pageUrl(watch) : 'https://www.netflix.com/watch/42';
      if (result === 'error') runtime.runtime.lastError = { message: 'fixture permission read rejected' };
      complete(result !== 'denied');
      const wanted = result === 'moved' ? { ok: false, errorCode: 'configuration' }
        : result === 'error' ? { ok: false, errorCode: 'permission_unavailable' } : { ok: true, granted: result === 'granted' };
      assert.deepEqual(await check, wanted);
    }
  }
});
test('D034 3ae49b37 0b9d0fbb d2178faa native menu dismissal is scoped to the live visible panel', () => {
  for (const hide of ['hidden', 'aria-hidden', 'display']) {
    const { window, document } = createDom();
    window.KeyboardEvent = class { constructor(type, fields) { Object.assign(this, { type }, fields); } };
    let panel = null;
    const menu = createNetflixMenu(window, document, { panel: () => panel }, () => []);
    const hits = [];
    const mount = (id) => {
      const element = document.createElement('div');
      element.getBoundingClientRect = () => ({ width: 400, height: 200 });
      element.addEventListener('keydown', (event) => hits.push([id, event.key]));
      document.body.append(element);
      return element;
    };
    menu.close();
    panel = mount('first');
    menu.close(); menu.close();
    assert.deepEqual(hits, [['first', 'Escape']]);
    if (hide === 'hidden') panel.hidden = true;
    if (hide === 'aria-hidden') panel.setAttribute('aria-hidden', 'true');
    if (hide === 'display') panel.style.display = 'none';
    menu.close();
    assert.equal(hits.length, 1);
    panel = mount('second');
    menu.close(); menu.close();
    assert.deepEqual(hits, [['first', 'Escape'], ['second', 'Escape']]);
  }
});
