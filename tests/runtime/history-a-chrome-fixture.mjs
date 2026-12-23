// [INPUT]: Read-only Chrome build, local site fixtures and a disposable browser profile.
// [OUTPUT]: Real web pages, extension message senders and the browser worker.
// [POS]: Shared host setup for the explicit A-group Chrome probe.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright';

export const youtube = 'https://www.youtube.com';
export const netflix = 'https://www.netflix.com';
export const bilibili = 'https://www.bilibili.com';
export const unrelated = 'https://bilayer-fixture.test';
export const watchA = 'historya01';
export const watchB = 'historyb02';
export const bvid = 'BV1TEST00001';
export const playerButton = '[data-bilayer-player-settings-button]';
export const playerMenu = '#bilayer-player-quick-menu-portal';
export const captionHost = '#bilayer-host';

// A 320×180, two-second VP8 clip containing four solid-color frames.
export const videoBody = Buffer.from([
  'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwH/////////EU2bdKtNu4tT',
  'q4QVSalmU6yBoU27i1OrhBZUrmtTrIHLTbuMU6uEElTDZ1OsggEZ7AEAAAAAAABoAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmpSrXsYMPQkBNgIxMYXZm',
  'NjMuMS4xMDJXQYxMYXZmNjMuMS4xMDIWVK5rya4BAAAAAAAAQNeBAXPFiKE5/uOfB2y/nIEAIrWc',
  'g3VuZIiBAIaFVl9WUDiDgQEj44OEHc1lAOCRsIIBQLqBtJqBAlWwhFW5gQESVMNn1nNzn2PAgGfI',
  'mUWjh0VOQ09ERVJEh4xMYXZmNjMuMS4xMDJzc7FjwItjxYihOf7jnwdsv2fIoEWjh0VOQ09ERVJE',
  'h5NMYXZjNjMuMS4xMDIgbGlidnB4H0O2dUDk54EAo0CggQAAgFAPAJ0BKkABtAAARwiFhYiFhIgC',
  'AgJ1qgIGZmVpfa9ubJzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh',
  '7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7JzeAP7/',
  'jeT//bQP/20D/9tA/+2gf43m81qxAKOdgQH0ALECAAEQEAAYABhYL/QACIAEM1+tck+VgACjnYED',
  '6ACxAgABEBAAGAAYWC/0AAiABDNfrXJPlYAAH0O2daPnggXco52BAAAAsQIAARAQABgAGFgv9AAI',
  'gAQzX61yT5WAAA==',
].join(''), 'base64');

export async function openChrome(t, defaultRoute) {
  process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = '1';
  const profile = await mkdtemp(join(tmpdir(), 'bilayer-history-a-chrome-'));
  let context;
  t.after(async () => {
    try { await context?.close(); } finally { await rm(profile, { recursive: true, force: true }); }
  });
  const extension = resolve(process.env.BILAYER_HISTORY_A_CHROME_BUILD ?? '.output/chrome-mv3');
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chrome', headless: true, acceptDownloads: true, locale: 'en-US',
    viewport: { width: 1360, height: 850 }, reducedMotion: 'reduce', ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--enable-unsafe-extension-debugging', '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost'],
  });
  context.setDefaultTimeout(5000);
  context.setDefaultNavigationTimeout(7000);
  const control = await context.browser().newBrowserCDPSession();
  const { id } = await control.send('Extensions.loadUnpacked', { path: extension });
  await control.detach();
  const origin = `chrome-extension://${id}`;
  await context.route(/^https?:/, (route) => defaultRoute(route, origin));
  const extensionPage = context.pages()[0];
  await extensionPage.goto(`${origin}/popup.html`);
  const access = await extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: 'BILAYER_GET_SITE_ACCESS' }));
  assert.equal(access.ok, true, 'extension popup must reach the installed worker');
  const worker = context.serviceWorkers().find((item) => item.url() === `${origin}/background.js`)
    ?? await context.waitForEvent('serviceworker', { predicate: (item) => item.url() === `${origin}/background.js`, timeout: 5000 });
  return { context, extensionPage, origin, worker };
}

export async function stateIn(worker, page) {
  return worker.evaluate(async (url) => {
    const tab = (await chrome.tabs.query({})).find((tab) => tab.url === url);
    if (!tab) return null;
    return chrome.tabs.sendMessage(tab.id, { type: 'BILAYER_GET_STATE' }, { frameId: 0 }).catch(() => null);
  }, page.url());
}

export async function sendFromFrames(worker, page, message, allFrames = false) {
  return worker.evaluate(async ({ url, message, allFrames }) => {
    const tab = (await chrome.tabs.query({})).find((tab) => tab.url === url);
    if (!tab) throw new Error(`Fixture tab is missing: ${url}`);
    return chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames },
      func: async (message) => ({ url: location.href, reply: await chrome.runtime.sendMessage(message) }),
      args: [message],
    });
  }, { url: page.url(), message, allFrames });
}

export const layout = `
  body {margin:0; color:white; background:black}
  .player {display:block; position:relative; margin:64px 0 0 110px; width:900px; height:510px; background:#282828}
  video {display:block; width:100%; height:100%}
  .controls {position:absolute; display:flex; bottom:15px; right:20px; gap:4px; align-items:center; height:36px}
  .renderer {position:absolute; bottom:90px; left:25%;}
  #full-shell {position:relative}
  #full-shell:fullscreen .player {margin:0;width:100%;height:100%}
  #full {position:absolute; left:20px; top:10px; z-index:1}
`;

export function documentFor(body, { policy, script, lang = 'en' } = {}) {
  return { contentType: 'text/html', headers: policy ? { 'content-security-policy': policy } : {},
    body: `<!doctype html><html lang="${lang}"><meta charset="UTF-8"><style>${layout}</style><body>${body}${script ? `<script src="${script}"></script>` : ''}</body></html>` };
}

export async function closedMenuBox(cdp) {
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: playerMenu });
  const { node } = await cdp.send('DOM.describeNode', { nodeId, depth: 2, pierce: true });
  const stage = node.shadowRoots[0].children.find(({ attributes }) => attributes?.includes('stage'));
  assert.ok(stage, 'the real menu must mount a stage in the closed shadow root');
  const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: stage.backendNodeId });
  try {
    const { result } = await cdp.send('Runtime.callFunctionOn', {
      objectId: object.objectId, functionDeclaration: 'function () { return this.getBoundingClientRect().toJSON(); }',
      returnByValue: true,
    });
    return result.value;
  } finally { await cdp.send('Runtime.releaseObject', { objectId: object.objectId }); }
}

export function youtubeMarkup() {
  return `<main id="full-shell"><button id="full">Fullscreen</button><ytd-player class="player" id="movie_player">
    <video class="html5-main-video" src="/history-a.webm" preload="auto" muted></video><div class="ytp-caption-segment renderer">Native caption</div>
    <div class="ytp-chrome-bottom controls"><div class="ytp-right-controls"><button class="ytp-subtitles-button" aria-pressed="true">CC</button><button class="ytp-settings-button">Settings</button></div></div>
    </ytd-player></main>`;
}

export function netflixMarkup() {
  return `<div class="player watch-video" id="netflix-player"><video src="/history-a.webm" preload="auto" muted></video><div class="player-timedtext renderer">Native caption</div>
    <div data-uia="controls-standard" class="controls"><div><button data-uia="control-audio-subtitle">Audio &amp; Subtitles</button></div></div>
    <div data-uia="selector-audio-subtitle" id="native-panel" hidden style="position:absolute;right:10px;bottom:56px;padding:12px;background:#333">
      <div style="display:flex;gap:12px"><div style="width:140px"><h3>Audio</h3><ul><li>Japanese</li></ul></div>
      <div style="width:146px"><h3>Subtitles</h3><ul><li data-uia="subtitle-item-Off">Off</li>
      <li data-uia="subtitle-item-selected-English"><svg width="10" height="10"><path d="M1 4l3 3 5-5"/></svg>English</li></ul></div></div></div></div>`;
}

export function bilibiliMarkup() {
  return `<div class="player bpx-player-container" id="bili-root"><div class="bpx-player-video-wrap" style="height:100%"><video></video></div>
    <div class="controls bpx-player-control-bottom"><div class="bpx-player-control-bottom-right"><button class="bpx-player-ctrl-subtitle">CC</button><button class="bpx-player-ctrl-setting">Settings</button></div></div></div>`;
}
