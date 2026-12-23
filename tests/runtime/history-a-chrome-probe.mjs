// [INPUT]: A read-only Chrome extension build and deterministic local site responses.
// [OUTPUT]: Browser assertions for CSP, MAIN, WAR, messaging, navigation, layout and host permissions.
// [POS]: Explicit probe. Run with node --test tests/runtime/history-a-chrome-probe.mjs.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { expect } from '@playwright/test';
import {
  openChrome, stateIn, sendFromFrames, documentFor, youtubeMarkup, netflixMarkup, bilibiliMarkup, closedMenuBox,
  youtube, netflix, bilibili, unrelated, watchA, watchB, bvid, playerButton, playerMenu, captionHost, videoBody,
} from './history-a-chrome-fixture.mjs';

const strict = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-src 'self'; media-src 'self'";
const fixture = (name) => JSON.parse(readFileSync(new URL(`../../cases/bilibili/${name}.json`, import.meta.url), 'utf8'));
const youtubeUrl = (videoId = watchA) => `${youtube}/watch?v=${videoId}`;
const bilibiliUrl = (part = 1, id = bvid) => `${bilibili}/video/${id}?p=${part}`;

function youtubeFixtureScript() {
  const fixture = window.youtubeFixture = { marker: 'page-main', events: [], requests: [], responseId: '', language: 'en' };
  const player = document.querySelector('#movie_player');
  const cc = document.querySelector('.ytp-subtitles-button');
  const watchId = () => new URL(location.href).searchParams.get('v');
  const currentTrack = () => ({ languageCode: fixture.language, displayName: fixture.language === 'ja' ? 'Japanese' : 'English', vss_id: `.${fixture.language}`, id: `.${fixture.language}` });
  let current = currentTrack();
  player.getPlayerResponse = () => {
    const id = fixture.responseId || watchId();
    const language = currentTrack().languageCode;
    return { videoDetails: { videoId: id }, playabilityStatus: { status: 'OK' }, captions: { playerCaptionsTracklistRenderer: { captionTracks: [{
      languageCode: language, name: { simpleText: currentTrack().displayName }, vssId: `.${language}`,
      baseUrl: `${location.origin}/api/timedtext?v=${id}&lang=${language}&fmt=json3&fixture=not-projected`,
    }] } } };
  };
  player.getOption = (_module, key) => key === 'tracklist' ? [currentTrack()] : key === 'track' ? current : [];
  player.setOption = (_module, key, value) => {
    if (key !== 'track') return;
    current = value;
    if (!value.languageCode) return;
    const xhr = new XMLHttpRequest();
    xhr.open('GET', `/api/timedtext?v=${watchId()}&lang=${value.languageCode}&fmt=json3`);
    xhr.send();
  };
  player.loadModule = () => {};
  cc.addEventListener('click', () => { fixture.events.push('cc-click'); });
  document.querySelector('#full').addEventListener('click', () => { void document.querySelector('#full-shell').requestFullscreen(); });
  window.addEventListener('message', ({ source, origin, data }) => {
    if (source === window && origin === location.origin && data?.source === 'bilayer-bridge') fixture.requests.push(data);
  });
  fixture.navigate = (pathname) => {
    dispatchEvent(new Event('yt-navigate-start'));
    history.pushState({}, '', pathname);
    dispatchEvent(new Event('yt-navigate-finish'));
  };
}

function netflixFixtureScript() {
  const fixture = window.netflixFixture = { messages: [], writes: [], events: [], repository: {}, movie: '42', pendingSet: null };
  const off = { trackId: 'off', displayName: 'Off', isNoneTrack: true };
  const en = { trackId: 'en', displayName: 'English', bcp47: 'en', url: 'https://assets.nflxvideo.net/en.vtt' };
  const ja = { trackId: 'ja', displayName: 'Japanese', bcp47: 'ja' };
  const fr = { trackId: 'fr', displayName: 'French', bcp47: 'fr' };
  fixture.tracks = [off, en, ja];
  fixture.current = en;
  const player = new EventTarget();
  Object.assign(player, {
    getMovieId: () => fixture.movie,
    getAudioTrack: () => ({ bcp47: 'en' }),
    getTimedTextTrackList: () => fixture.tracks,
    getTimedTextTrack: () => fixture.current,
    setTimedTextTrack(next) {
      fixture.writes.push(next.trackId);
      fixture.current = next;
      player.dispatchEvent(new Event('timedtexttrackchanged'));
      if (next.trackId === 'ja') {
        return new Promise((resolve) => { fixture.pendingSet = () => {
          fixture.repository.ja = { type: 'timedtext', trackId: 'ja', urls: [{ url: 'https://assets.nflxvideo.net/ja.vtt' }] };
          fixture.pendingSet = null;
          resolve();
        }; });
      }
    },
  });
  window.netflix = { appContext: { state: { playerApp: {
    getAPI: () => ({ videoPlayer: { getAllPlayerSessionIds: () => ['fixture'], getVideoPlayerBySessionId: () => player } }),
    getState: () => ({ videoPlayer: { cadmiumPlayerRepository: { playersById: { fixture: fixture.repository } } } }),
  } } } };
  fixture.chooseOff = () => { fixture.current = off; player.dispatchEvent(new Event('timedtexttrackchanged')); };
  fixture.replace = () => { fixture.tracks = [off, en]; player.dispatchEvent(new Event('timedtexttrackchanged')); };
  fixture.move = () => {
    fixture.movie = '43'; fixture.tracks = [off, fr]; fixture.current = fr;
    history.pushState({}, '', '/watch/43'); dispatchEvent(new PopStateEvent('popstate'));
  };
  window.addEventListener('message', ({ source, origin, data }) => {
    if (source === window && origin === location.origin && data?.source === 'bilayer-bridge') fixture.messages.push(data);
  });
  const panel = document.querySelector('#native-panel');
  document.querySelector('[data-uia="control-audio-subtitle"]').addEventListener('click', () => { panel.hidden = !panel.hidden; });
  panel.addEventListener('keydown', (event) => { if (event.key === 'Escape') { fixture.events.push('native-close'); panel.hidden = true; } });
  new MutationObserver(() => {
    if (document.querySelector('#bilayer-player-quick-menu-portal')) fixture.events.push('extension-open');
  }).observe(document.documentElement, { subtree: true, childList: true });
}

const asScript = (factory) => ({ contentType: 'application/javascript', body: `(${factory.toString()})();` });
const state = (worker, page) => expect.poll(() => stateIn(worker, page), { timeout: 8500 });
const media = (worker, page, mediaId) => state(worker, page).toMatchObject({ mediaId });
const trackKeys = (worker, page) => expect.poll(async () => (await stateIn(worker, page))?.tracks?.map(({ key }) => key), { timeout: 8500 });
const screenText = (page) => page.locator('.renderer').evaluate((element) => ({
  display: getComputedStyle(element).display, visibility: getComputedStyle(element).visibility,
}));
const nextPaint = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function siteRoute(route, origin) {
  const url = new URL(route.request().url());
  if (url.origin === youtube && url.pathname === '/fixture-youtube.js') return route.fulfill(asScript(youtubeFixtureScript));
  if ([youtube, netflix].includes(url.origin) && url.pathname === '/history-a.webm') {
    return route.fulfill({ contentType: 'video/webm', body: videoBody });
  }
  if (url.origin === netflix && url.pathname === '/fixture-netflix.js') return route.fulfill(asScript(netflixFixtureScript));
  if (route.request().resourceType() !== 'document') return route.abort('blockedbyclient');
  if (url.origin === youtube) {
    const iframe = url.searchParams.has('frames') ? '<iframe src="/watch?v=historya01&child=1"></iframe>' : '';
    return route.fulfill(documentFor(`${youtubeMarkup()}${iframe}`, { policy: strict, script: '/fixture-youtube.js', lang: 'fr' }));
  }
  if (url.origin === netflix) return route.fulfill(documentFor(netflixMarkup(), { script: '/fixture-netflix.js' }));
  if (url.origin === bilibili) return route.fulfill(documentFor(bilibiliMarkup()));
  if (url.origin === unrelated) return route.fulfill(documentFor(`<script src="${origin}/bilibili-page-bridge.js"></script>`));
  return route.abort('blockedbyclient');
}

async function preferences(worker, settings) {
  await worker.evaluate((values) => chrome.storage.local.set(values), settings);
}

const noSecond = { secondSubtitle: { kind: 'off' }, aiJapaneseRuby: false };

test('D011 D022 production MAIN crosses site CSP and YouTube bridge is not a web-accessible resource', { timeout: 24_000 }, async (t) => {
  const { context, worker, origin } = await openChrome(t, siteRoute);
  await preferences(worker, { ...noSecond, uiLanguage: 'zh_CN' });
  const page = await context.newPage();
  const observed = [];
  page.on('request', (request) => observed.push(request.url()));
  const response = await page.goto(youtubeUrl());
  assert.equal(response.headers()['content-security-policy'], strict);
  await media(worker, page, `youtube:${watchA}`);
  await expect.poll(() => page.evaluate(() => window.__BilayerYouTubeBridgeInstalled)).toBe(true);
  await state(worker, page).toMatchObject({ tracks: [expect.objectContaining({ language: 'en' })] });
  const main = await page.evaluate(() => ({ marker: window.youtubeFixture.marker, isolated: chrome?.runtime?.id ?? null,
    report: window.youtubeFixture.requests.find(({ type }) => type === 'youtube-caption-tracks')?.payload }));
  assert.equal(main.marker, 'page-main');
  assert.equal(main.isolated, null);
  assert.equal(main.report.videoId, watchA);
  assert.equal(main.report.captionTracks[0].baseUrl, undefined);
  await expect(page.locator(playerButton)).toHaveAttribute('aria-label', '打开 Bilayer 字幕设置');
  await preferences(worker, { uiLanguage: 'en' });
  await expect(page.locator(playerButton)).toHaveAttribute('aria-label', 'Open Bilayer subtitle settings');
  assert.ok(!observed.some((url) => url.includes('/locales/')), JSON.stringify(observed));
  const probe = await context.newPage();
  await probe.goto(`${unrelated}/`);
  assert.equal(await probe.evaluate(() => window.__BilayerBilibiliBridgeInstalled ?? false), false);
  const result = await probe.evaluate(async (origin) => {
    const load = (file) => new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = `${origin}/${file}`;
      script.onload = () => resolve(true);
      script.onerror = () => resolve(false);
      document.head.append(script);
    });
    return Promise.all([load('youtube-page-bridge.js'), load('bilibili-page-bridge.js')]);
  }, origin);
  assert.deepEqual(result, [false, false]);
  const granted = await context.newPage();
  await granted.goto(bilibiliUrl());
  await expect.poll(() => granted.evaluate(() => window.__BilayerBilibiliBridgeInstalled)).toBe(true);
  const isolated = await sendFromFrames(worker, page, { type: 'BILAYER_INSTALL_YOUTUBE_BRIDGE', videoId: watchB });
  assert.equal(isolated[0].result.reply.ok, false);
});

test('D001 D015 D016 D035 container fullscreen, navigation and CSS fit use real Chrome layout', { timeout: 35_000 }, async (t) => {
  const { context, worker } = await openChrome(t, siteRoute);
  await preferences(worker, noSecond);
  const page = await context.newPage();
  await page.route('**/api/timedtext?*', (route) => route.fulfill({ json: { events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'Current cue' }] }] } }));
  await page.goto(youtubeUrl());
  await media(worker, page, `youtube:${watchA}`);
  await expect.poll(() => page.locator('video').evaluate((video) => ({ width: video.videoWidth, height: video.videoHeight })))
    .toEqual({ width: 320, height: 180 });
  await state(worker, page).toMatchObject({ loadStatus: { primary: { cueCount: 1 } } });
  await expect(page.locator(`#movie_player > ${captionHost}`)).toHaveCount(1);
  await page.evaluate(() => { window.oldHost = document.querySelector('#bilayer-host'); window.oldButton = document.querySelector('[data-bilayer-player-settings-button]'); });
  await page.evaluate(() => window.youtubeFixture.navigate('/watch?v=historya01&ref=tracking#chapter'));
  await state(worker, page).toMatchObject({ url: page.url(), mediaId: `youtube:${watchA}`, loadStatus: { primary: { cueCount: 1 } } });
  assert.equal(await page.evaluate(() => window.oldHost === document.querySelector('#bilayer-host')), true);
  assert.equal(await page.evaluate(() => window.oldButton === document.querySelector('[data-bilayer-player-settings-button]')), true);
  for (let count = 0; count < 2; count++) {
    await page.locator('#full').click();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id)).toBe('full-shell');
    await expect(page.locator(`#full-shell > ${captionHost}`)).toHaveCount(1);
    await page.evaluate(() => document.exitFullscreen());
    await expect(page.locator(`#movie_player > ${captionHost}`)).toHaveCount(1);
    await expect(page.locator(captionHost)).toHaveCount(1);
  }
  await page.evaluate(() => {
    const old = document.querySelector('video');
    const replacement = old.cloneNode();
    old.replaceWith(replacement);
    window.retiredVideo = old;
    document.querySelector('#movie_player').style.width = '805px';
  });
  await expect.poll(() => page.locator('video').evaluate((video) => video.videoWidth)).toBe(320);
  await expect(page.locator(playerButton)).toHaveCount(1);
  await page.locator(playerButton).click();
  await expect(page.locator(playerMenu)).toHaveCSS('visibility', 'visible');
  const cdp = await context.newCDPSession(page);
  t.after(() => cdp.detach().catch(() => {}));
  const measure = async () => ({ ...await page.evaluate((button) => {
    const rect = (selector) => document.querySelector(selector).getBoundingClientRect().toJSON();
    return { anchor: rect(button), player: rect('#movie_player') };
  }, playerButton), menu: await closedMenuBox(cdp) });
  const assertFit = ({ menu, anchor, player }) => {
    assert.ok(menu.width > 0 && menu.height > 0, JSON.stringify(menu));
    assert.ok(menu.left >= player.left - 1 && menu.right <= player.right + 1, JSON.stringify({ menu, player }));
    assert.ok(menu.top >= player.top - 1 && menu.bottom <= anchor.top, JSON.stringify({ menu, anchor, player }));
  };
  const original = await measure();
  assertFit(original);
  await page.locator('video').evaluate((video) => video.play());
  await expect.poll(async () => (await stateIn(worker, page))?.playbackDiagnostics?.playbackHeadMs).toBeGreaterThan(1000);
  const playhead = await page.locator('video').evaluate((video) => { video.pause(); return Math.round(video.currentTime * 1000); });
  await nextPaint(page);
  assert.deepEqual(await measure(), original, 'removing the active subtitle leaves the panel anchored to its control');
  await page.evaluate(() => {
    const player = document.querySelector('#movie_player');
    player.style.transformOrigin = '0 0'; player.style.transform = 'translate(34px, 28px) scale(.85, .90)';
    window.dispatchEvent(new Event('resize'));
  });
  await nextPaint(page);
  await expect.poll(async () => Math.round((await measure()).player.left - original.player.left)).toBe(34);
  const moved = await measure();
  assertFit(moved);
  const anchors = [original, moved].map(({ menu, anchor }) => anchor.top - menu.bottom);
  assert.ok(Math.abs(anchors[1] - anchors[0]) < 3, JSON.stringify(anchors));
  await page.evaluate(() => { window.retiredVideo.currentTime = 0.5; window.retiredVideo.dispatchEvent(new Event('timeupdate')); });
  await nextPaint(page);
  assert.equal((await stateIn(worker, page)).playbackDiagnostics.playbackHeadMs, playhead);
  assert.deepEqual(await measure(), moved);
  for (const id of [watchB, '', watchA]) {
    await page.evaluate((id) => window.youtubeFixture.navigate(id ? `/watch?v=${id}` : '/'), id);
    await media(worker, page, id ? `youtube:${id}` : '');
  }
});

test('D035 Chrome does not show an out-of-player menu when the real anchor has negative space above it', { timeout: 16_000 }, async (t) => {
  const { context, worker } = await openChrome(t, siteRoute);
  await preferences(worker, noSecond);
  const page = await context.newPage();
  await page.goto(youtubeUrl());
  await media(worker, page, `youtube:${watchA}`);
  await page.locator('.ytp-chrome-bottom').evaluate((controls) => {
    controls.style.top = '0px';
    controls.style.bottom = 'auto';
  });
  const anchor = await page.locator(playerButton).boundingBox();
  const player = await page.locator('#movie_player').boundingBox();
  assert.ok(anchor && player && anchor.y - player.y < 8, JSON.stringify({ anchor, player }));
  await page.locator(playerButton).click();
  await nextPaint(page);
  const portal = page.locator(playerMenu);
  const shown = await portal.count() && await portal.evaluate((element) => getComputedStyle(element).visibility === 'visible');
  if (!shown) {
    await expect(page.locator(playerButton)).toHaveAttribute('aria-expanded', 'false');
    t.diagnostic(`No panel shown with anchor y=${anchor.y} and player y=${player.y}.`);
    return;
  }
  const cdp = await context.newCDPSession(page);
  try {
    const menu = await closedMenuBox(cdp);
    assert.ok(menu.width > 0 && menu.height > 0, JSON.stringify(menu));
    assert.ok(menu.top >= player.y - 1 && menu.bottom <= player.y + player.height + 1,
      JSON.stringify({ menu, anchor, player }));
    t.diagnostic(`Panel bounds ${menu.top}–${menu.bottom} are inside the player at ${player.y}–${player.y + player.height}.`);
  } finally { await cdp.detach(); }
});

async function visiblePrimaryText(cdp) {
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: captionHost });
  const { node } = await cdp.send('DOM.describeNode', { nodeId, pierce: true });
  const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: node.shadowRoots[0].backendNodeId });
  try {
    const { result } = await cdp.send('Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration: `function () {
        const primary = this.querySelector('[data-role="primary"]');
        return primary.getClientRects().length && getComputedStyle(primary).visibility === 'visible' ? primary.innerText.trim() : '';
      }`,
      returnByValue: true,
    });
    return result.value;
  } finally { await cdp.send('Runtime.releaseObject', { objectId: object.objectId }); }
}

test('D024 Chrome hands off the caption renderer and restores the native CC control after takeover', { timeout: 23_000 }, async (t) => {
  const { context, worker } = await openChrome(t, siteRoute);
  await preferences(worker, noSecond);
  const page = await context.newPage();
  const pending = Promise.withResolvers();
  const bilayerCC = page.locator(playerButton);
  const nativeCC = page.locator('.ytp-subtitles-button');
  const nativeClicks = () => page.evaluate(() => window.youtubeFixture.events);
  const video = page.locator('video');
  const cdp = await context.newCDPSession(page);
  t.after(() => cdp.detach().catch(() => {}));
  const rendered = () => expect.poll(async () => ({ native: await screenText(page), bilayer: await visiblePrimaryText(cdp) }));
  const nativeVisible = { display: 'block', visibility: 'visible' };
  const nativeHidden = { display: 'none', visibility: 'hidden' };
  let bodyCount = 0;
  await page.route('**/api/timedtext?*', async (route) => {
    bodyCount++;
    await pending.promise;
    await route.fulfill({ json: { events: [
      { tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'Overlay cue' }] },
      { tStartMs: 3000, dDurationMs: 1000, segs: [{ utf8: 'Later overlay cue' }] },
    ] } });
  });
  try {
    await page.goto(youtubeUrl());
    await expect.poll(() => bodyCount).toBeGreaterThan(0);
    await media(worker, page, `youtube:${watchA}`);
    await expect(page.locator(captionHost)).toHaveCount(1);
    await rendered().toEqual({ native: nativeVisible, bilayer: '' });
    await expect(bilayerCC).toHaveCount(1);
    await expect(bilayerCC).toBeVisible();
    await expect(nativeCC).toHaveCount(1);
    await expect(nativeCC).toHaveCSS('display', 'none');
    // This player omits a native gear submenu, so clicking the CC replacement opens the fallback menu.
    await bilayerCC.click();
    await expect(page.locator(playerMenu)).toHaveCSS('visibility', 'visible');
    await expect(bilayerCC).toHaveAttribute('aria-expanded', 'true');
    assert.deepEqual(await nativeClicks(), []);
    await bilayerCC.click();
    await expect(bilayerCC).toHaveAttribute('aria-expanded', 'false');

    pending.resolve();
    await state(worker, page).toMatchObject({ loadStatus: { primary: { cueCount: 2 } } });
    await rendered().toEqual({ native: nativeHidden, bilayer: 'Overlay cue' });
    await video.evaluate((element) => element.play());
    await expect.poll(async () => (await stateIn(worker, page))?.playbackDiagnostics?.playbackHeadMs).toBeGreaterThan(1000);
    await video.evaluate((element) => element.pause());
    await rendered().toEqual({ native: nativeVisible, bilayer: '' });
    await expect(bilayerCC).toHaveCount(1);
    await expect(bilayerCC).toBeVisible();
    await expect(nativeCC).toHaveCSS('display', 'none');
    assert.deepEqual(await nativeClicks(), []);

    await preferences(worker, { enabled: false });
    await state(worker, page).toMatchObject({ settings: { enabled: false } });
    await expect(bilayerCC).toHaveCount(0);
    await expect(nativeCC).toBeVisible();
    await nativeCC.click();
    assert.deepEqual(await nativeClicks(), ['cc-click']);
  } finally { pending.resolve(); }
});

test('D018 real Chrome top frame, child frame and redirect use independent body IO', { timeout: 18_000 }, async (t) => {
  const bodyIO = [];
  const { context, worker } = await openChrome(t, (route, origin) => {
    const url = new URL(route.request().url());
    const scenario = url.searchParams.get('fixture');
    if (url.origin === youtube && url.pathname === '/api/timedtext' && ['worker', 'redirect', 'redirect-target'].includes(scenario)) {
      bodyIO.push(scenario);
      if (scenario === 'redirect') return route.fulfill({ status: 302, headers: { location: `${youtube}/api/timedtext?v=${watchA}&fixture=redirect-target` } });
      return route.fulfill({ body: 'fixture body', contentType: 'text/plain' });
    }
    return siteRoute(route, origin);
  });
  const page = await context.newPage();
  await page.goto(`${youtubeUrl()}&frames=1`);
  await media(worker, page, `youtube:${watchA}`);
  const download = (scenario, id = watchA) => ({ type: 'BILAYER_FETCH_SUBTITLE', url: `${youtube}/api/timedtext?v=${id}&lang=en&fixture=${scenario}` });
  const frames = await sendFromFrames(worker, page, download('worker'), true);
  const observed = frames.map(({ frameId, result }) => ({ top: frameId === 0, ok: result.reply.ok, text: result.reply.text ?? null }))
    .sort((a, b) => Number(b.top) - Number(a.top));
  const [wrong] = await sendFromFrames(worker, page, download('worker', watchB));
  const [redirect] = await sendFromFrames(worker, page, download('redirect'));
  assert.deepEqual({ observed, wrong: wrong.result.reply.ok, redirect: redirect.result.reply.ok, bodyIO }, {
    observed: [{ top: true, ok: true, text: 'fixture body' }, { top: false, ok: false, text: null }],
    wrong: false, redirect: false, bodyIO: ['worker', 'redirect'],
  });
});

test('D012 settings exports a real Chrome download after an incomplete database fails and unlocks retry', { timeout: 18_000 }, async (t) => {
  const { extensionPage, worker, origin } = await openChrome(t, siteRoute);
  await preferences(worker, { uiLanguage: 'en', onboardingCompleted: true });
  await extensionPage.goto(`${origin}/settings.html?tab=data`);
  const exportButton = extensionPage.getByRole('button', { name: 'Export report', exact: true });
  await expect(exportButton).toBeDisabled();
  const empty = await extensionPage.evaluate(() => chrome.runtime.sendMessage({
    type: 'BILAYER_EXPORT_RAW_DIAGNOSTICS', clientId: 'history-a-empty', filter: 'all', search: '', mode: 'shareable',
  }));
  assert.deepEqual(empty, { ok: false, errorCode: 'no_records' });
  async function seed(complete) {
    await worker.evaluate((complete) => new Promise((resolve, reject) => {
      const open = indexedDB.open('bilayer-background');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction(['diagnosticSummaries', 'diagnosticPayloads', 'meta'], 'readwrite');
        tx.onerror = () => { db.close(); reject(tx.error); };
        tx.oncomplete = () => { db.close(); resolve(); };
        const at = Date.now();
        for (const id of [41, 42]) {
          if (!complete) tx.objectStore('diagnosticSummaries').put({ id, generation: 0, at: at + id, completedAt: at + id,
            state: 'normal', task: 'translation', siteId: 'youtube', model: 'offline-fixture' });
          if (id === 41 || complete) tx.objectStore('diagnosticPayloads').put({ id, generation: 0, request: null, response: null });
        }
        if (!complete) tx.objectStore('meta').put({ key: 'diagnostics.version', value: 1 });
      };
    }), complete);
  }
  await seed(false);
  await extensionPage.reload();
  await expect(exportButton).toBeEnabled();
  const downloads = [];
  extensionPage.on('download', (download) => downloads.push(download));
  await exportButton.click();
  await expect(extensionPage.getByText('Could not export all diagnostic records.')).toBeVisible();
  assert.equal(downloads.length, 0);
  await expect(exportButton).toBeEnabled();
  await seed(true);
  const received = extensionPage.waitForEvent('download', { timeout: 5000 });
  await exportButton.click();
  const download = await received;
  assert.match(download.suggestedFilename(), /^bilayer-diagnostics-shareable-[\d-]+\.json$/);
  assert.equal(await download.failure(), null);
  const bundle = JSON.parse(readFileSync(await download.path(), 'utf8'));
  assert.deepEqual(bundle.scope, { filter: 'all', count: 2, hasSearch: false });
  assert.deepEqual(bundle.records.map(({ id, model }) => [id, model]), [[42, 'offline-fixture'], [41, 'offline-fixture']]);
  await expect(extensionPage.getByText('Diagnostic report exported.')).toBeVisible();
  assert.equal(downloads.length, 1);
});

test('D014 D029 D036 real runtime separates annotation, installed defaults and permission from intent', { timeout: 26_000 }, async (t) => {
  const { worker, extensionPage, context } = await openChrome(t, siteRoute);
  await expect.poll(() => worker.evaluate(() => chrome.storage.local.get(['enabled', 'aiStyleGuide', 'sites']))).toEqual(
    { enabled: true, aiStyleGuide: '', sites: { netflix: true, youtube: true, bilibili: true } });
  const page = await context.newPage();
  await page.goto(youtubeUrl());
  await media(worker, page, `youtube:${watchA}`);
  const { contextKey } = await stateIn(worker, page);
  const req = { type: 'BILAYER_PREPARE_JA_ANNOTATION', contextKey, contextCount: 1, contextBefore: ['前'], contextAfter: ['後'],
    items: [{ id: 'fixture-line', bodyVersion: '1', body: '生物' }] };
  const send = async (request) => (await sendFromFrames(worker, page, request))[0].result.reply;
  assert.deepEqual(await send(req), { ok: true, requestCount: 0, dispatches: [], items: [expectationForDisabled()] });
  for (const extra of [{ role: 'secondary' }, { targetLanguage: 'en' }, { styleGuide: 'translation-only' }]) {
    assert.deepEqual(await send({ ...req, ...extra }), { ok: false, errorCode: 'configuration' });
  }
  const allowed = await send({ type: 'BILAYER_GET_CONTENT_SITE_ACCESS' });
  assert.deepEqual(allowed, { ok: true, granted: true });
  const permission = await extensionPage.evaluate(async () => ({
    shipped: await chrome.permissions.contains({ origins: ['https://www.youtube.com/*'] }),
    optional: await chrome.permissions.contains({ origins: ['https://bilayer-fixture.test/*'] }),
    reply: await chrome.runtime.sendMessage({ type: 'BILAYER_GET_SITE_ACCESS' }),
  }));
  assert.deepEqual(permission, { shipped: true, optional: false, reply: { ok: true, sites: [
    { siteId: 'netflix', granted: true, registration: 'static' }, { siteId: 'youtube', granted: true, registration: 'static' },
    { siteId: 'bilibili', granted: true, registration: 'static' },
  ] } });
  await preferences(worker, { enabled: false, sites: { netflix: true, youtube: true, bilibili: false } });
  await state(worker, page).toMatchObject({ settings: { enabled: false } });
  assert.deepEqual(await send({ type: 'BILAYER_GET_CONTENT_SITE_ACCESS' }), allowed);
  await preferences(worker, { enabled: true, sites: { netflix: true, youtube: false, bilibili: false } });
  await state(worker, page).toMatchObject({ settings: { enabled: true } });
  assert.deepEqual(await send({ type: 'BILAYER_GET_CONTENT_SITE_ACCESS' }), allowed);
});

function expectationForDisabled() {
  return { id: 'fixture-line', bodyVersion: '1', status: 'abstain', reason: 'annotation_disabled', selections: [] };
}

test('D018 D020 D021 Bilibili production XHR follows P1 P2 P1 and restricts CDNs to current top frame tracks', { timeout: 32_000 }, async (t) => {
  const requests = [];
  const bodyIO = [];
  const { context, worker } = await openChrome(t, async (route, origin) => {
    const url = new URL(route.request().url());
    if (url.origin === 'https://api.bilibili.com') {
      requests.push([url.pathname, url.searchParams.get('cid')]);
      const options = { headers: { 'access-control-allow-origin': bilibili } };
      if (url.pathname === '/x/player/pagelist') return route.fulfill({ ...options, json: fixture('pagelist') });
      if (url.pathname === '/x/web-interface/view') return route.fulfill({ ...options, json: fixture('player') });
      if (url.pathname === '/x/player/wbi/v2') {
        const cid = Number(url.searchParams.get('cid'));
        const json = fixture('subtitle-available');
        Object.assign(json.data, { cid, aid: 11223344, bvid });
        json.data.subtitle.subtitles[0].id = cid === 99887766 ? 101 : 202;
        json.data.subtitle.subtitles[0].id_str = String(json.data.subtitle.subtitles[0].id);
        return route.fulfill({ ...options, json });
      }
    }
    if (url.hostname === 'aisubtitle.hdslb.com') {
      bodyIO.push(url.href);
      return route.fulfill({ json: fixture('subtitle-body') });
    }
    return siteRoute(route, origin);
  });
  await preferences(worker, noSecond);
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.bridgeInsertions = [];
    new MutationObserver((records) => {
      for (const record of records) for (const node of record.addedNodes) {
        if (node.tagName === 'SCRIPT' && node.src.endsWith('/bilibili-page-bridge.js')) window.bridgeInsertions.push(node.src);
      }
    }).observe(document, { subtree: true, childList: true });
  });
  await page.goto(bilibiliUrl());
  await expect.poll(() => page.evaluate(() => window.__BilayerBilibiliBridgeInstalled)).toBe(true);
  const native = (cid) => page.evaluate(({ cid, bvid }) => new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', `https://api.bilibili.com/x/player/wbi/v2?bvid=${bvid}&aid=11223344&cid=${cid}`);
    xhr.onload = () => xhr.status === 200 ? resolve(JSON.parse(xhr.responseText).data.cid) : reject(new Error(String(xhr.status)));
    xhr.onerror = () => reject(new Error('Fixture XHR was blocked'));
    xhr.send();
  }), { cid, bvid });
  assert.equal(await native(99887766), 99887766);
  assert.equal(await native(99887767), 99887767);
  for (const [part, cid, id] of [[1, 99887766, 101], [2, 99887767, 202], [1, 99887766, 101]]) {
    if (page.url() !== bilibiliUrl(part)) await page.evaluate((url) => history.pushState({}, '', url), bilibiliUrl(part));
    await state(worker, page).toMatchObject({ mediaId: `bilibili:${bvid}:${cid}`, contextKey: `bilibili:${bvid}:p:${part}`,
      tracks: expect.arrayContaining([expect.objectContaining({ key: `bilibili:${id}:en:u-u` })]) });
  }
  assert.equal(await page.evaluate(() => window.bridgeInsertions.length), 1);
  assert.deepEqual(requests.filter(([path]) => path === '/x/player/wbi/v2').map(([, cid]) => cid), ['99887766', '99887767']);
  await page.evaluate(() => {
    const child = document.createElement('iframe');
    child.src = `${location.pathname}?p=1&child=1`;
    document.body.append(child);
  });
  await expect.poll(() => page.frames().some((frame) => frame.url() === `${bilibiliUrl()}&child=1`)).toBe(true);
  const before = bodyIO.length;
  const request = { type: 'BILAYER_FETCH_BILIBILI_SUBTITLE', contextKey: `bilibili:${bvid}:p:1`,
    mediaId: `bilibili:${bvid}:99887766`, trackKey: 'bilibili:101:en:u-u' };
  const frames = await sendFromFrames(worker, page, request, true);
  const outcomes = frames.map(({ frameId, result }) => ({ top: frameId === 0, ok: result.reply.ok,
    text: result.reply.ok ? JSON.parse(result.reply.text).body.map(({ content }) => content) : null }))
    .sort((a, b) => Number(b.top) - Number(a.top));
  const [forged] = await sendFromFrames(worker, page, { ...request, trackKey: 'bilibili:202:en:u-u' });
  assert.deepEqual({ outcomes, forged: forged.result.reply.ok, bodyFetches: bodyIO.length - before }, {
    outcomes: [{ top: true, ok: true, text: ['Synthetic line one', 'Synthetic line two'] }, { top: false, ok: false, text: null }],
    forged: false, bodyFetches: 1,
  });
});

test('D033 D034 Netflix native transaction fences Off and menu dismisses before the quick panel opens', { timeout: 33_000 }, async (t) => {
  const { context, worker } = await openChrome(t, (route, origin) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'assets.nflxvideo.net') return route.fulfill({ contentType: 'text/vtt', body: 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nNetflix fixture' });
    return siteRoute(route, origin);
  });
  await preferences(worker, noSecond);
  const page = await context.newPage();
  await page.goto(`${netflix}/watch/42`);
  await expect.poll(() => page.evaluate(() => window.__BilayerBridgeInstalled)).toBe(true);
  await trackKeys(worker, page).toEqual(['netflix:en', 'netflix:ja']);
  await state(worker, page).toMatchObject({ loadStatus: { primary: { cueCount: 1 } } });
  await expect(page.locator('.player-timedtext')).toHaveCSS('visibility', 'hidden');
  await expect(page.locator('.player-timedtext')).toHaveCSS('opacity', '0');
  await expect(page.locator('[data-uia="control-audio-subtitle"]')).toBeVisible();
  const resolveTrack = (requestId) => page.evaluate((requestId) => {
    window.postMessage({ source: 'bilayer-bridge', type: 'resolve-track-url', requestId, movieId: '42', path: '/watch/42', trackId: 'ja' }, location.origin);
  }, requestId);
  const reply = (requestId) => expect.poll(() => page.evaluate((requestId) => window.netflixFixture.messages
    .find((message) => message.type === 'resolve-track-url-result' && message.requestId === requestId), requestId));
  await resolveTrack('restore-user-off');
  await expect.poll(() => page.evaluate(() => ({
    pending: Boolean(window.netflixFixture.pendingSet),
    reply: window.netflixFixture.messages.find((m) => m.type === 'resolve-track-url-result' && m.requestId === 'restore-user-off')?.reason,
  }))).toMatchObject({ pending: true });
  await page.evaluate(() => { window.netflixFixture.chooseOff(); window.netflixFixture.pendingSet(); });
  await reply('restore-user-off').toMatchObject({ ok: false, reason: 'superseded' });
  const native = () => page.evaluate(() => ({ current: window.netflixFixture.current.trackId, writes: window.netflixFixture.writes }));
  assert.deepEqual(await native(), { current: 'off', writes: ['ja'] });
  await page.evaluate(() => { delete window.netflixFixture.repository.ja; });
  await resolveTrack('successful-off-restore');
  await expect.poll(() => page.evaluate(() => Boolean(window.netflixFixture.pendingSet))).toBe(true);
  await page.evaluate(() => window.netflixFixture.pendingSet());
  await reply('successful-off-restore').toMatchObject({ ok: true, url: 'https://assets.nflxvideo.net/ja.vtt' });
  assert.deepEqual(await native(), { current: 'off', writes: ['ja', 'ja', 'off'] });
  await page.evaluate(() => window.netflixFixture.replace());
  await trackKeys(worker, page).toEqual(['netflix:en']);
  const toggle = page.locator('[data-uia="control-audio-subtitle"]');
  await toggle.click();
  const nativePanel = page.locator('#native-panel');
  await expect(nativePanel.locator('[data-bilayer-entry]')).toHaveCount(1);
  const entry = nativePanel.locator('[data-bilayer-entry]');
  if (await entry.isVisible()) await entry.click();
  await nativePanel.locator('[data-bilayer-item="more"]').click();
  await expect(nativePanel).toBeHidden();
  await expect(page.locator(playerMenu)).toHaveCSS('visibility', 'visible');
  const events = await page.evaluate(() => window.netflixFixture.events);
  assert.ok(events.indexOf('native-close') >= 0 && events.indexOf('extension-open') > events.indexOf('native-close'), JSON.stringify(events));
  await page.evaluate(() => {
    const oldReport = window.netflixFixture.messages.find((message) => message.payload?.movieId === '42');
    window.netflixFixture.move();
    window.postMessage(oldReport, location.origin);
  });
  await state(worker, page).toMatchObject({ mediaId: 'netflix:43', tracks: [expect.objectContaining({ key: 'netflix:fr' })] });
  await expect(page.locator(playerMenu)).toHaveCount(0);
});
