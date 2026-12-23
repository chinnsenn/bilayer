// [INPUT]: Bilibili/YouTube worker ports, content runtime and the YouTube native renderer.
// [OUTPUT]: D018 and D024 expected and observed outcomes, with a violated verdict as JSON lines.
// [POS]: Explicit CLI probes for baseline counterexamples.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { createServer } from 'vite';
import { createDom } from './helpers/domFixture.mjs';
import { prepareModuleGraph } from './helpers/esm-test-loader.mjs';

const href = 'https://www.youtube.com/watch?v=historya01';
const root = fileURLToPath(new URL('../../', import.meta.url));
const contentHarness = fileURLToPath(new URL('./helpers/contentHarness.mjs', import.meta.url));
const workerHarness = fileURLToPath(new URL('./helpers/translationWorkerHarness.mjs', import.meta.url));
const clockPort = '\0history-a-replay-clock';

// Reuse the content harness outside Vitest. Only its clock is substituted.
const server = await createServer({
  root, configFile: false, logLevel: 'silent', envFile: false, publicDir: false,
  server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  ssr: { noExternal: ['vitest'] },
  plugins: [{
    name: 'history-a-replay-clock',
    enforce: 'pre',
    resolveId(id, importer) {
      return id === 'vitest' && importer === contentHarness ? clockPort : null;
    },
    load(id) {
      if (id !== clockPort) return null;
      return `import { mock } from 'node:test';
        export const vi = {
          useFakeTimers() { mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] }); },
          useRealTimers() { mock.timers.reset(); },
          async advanceTimersByTimeAsync(ms) { mock.timers.tick(ms); },
        };`;
    },
  }],
});

async function observeTopFrame({ createWorker, createBilibiliFetcher, bilibiliSender, BILIBILI_CONTEXT_P1, BILIBILI_MEDIA_P1 }) {
  const calls = [];
  const bodyUrl = 'https://www.youtube.com/api/timedtext?v=historya01&lang=en';
  const youtube = createWorker(async (url) => { calls.push(String(url)); return new Response('fixture body'); });
  const bili = createBilibiliFetcher({ subtitle: 'subtitle-available.json' });
  const lookup = createWorker(bili.fetcher);
  const gates = [
    ['youtube', youtube, { type: 'BILAYER_FETCH_SUBTITLE', url: bodyUrl },
      { id: 'extension-id', url: href, tab: { id: 1, url: href } }, () => calls.length],
    ['bilibili', lookup, { type: 'BILAYER_FETCH_BILIBILI_SUBTITLE', contextKey: BILIBILI_CONTEXT_P1,
      mediaId: BILIBILI_MEDIA_P1, trackKey: 'bilibili:101:en:u-u' }, bilibiliSender(1),
      () => bili.calls.filter(({ url }) => String(url).includes('hdslb.com')).length],
  ];
  const cases = [];
  for (const [site, send, request, sender, fetchCount] of gates) {
    for (const frameId of [0, 1, 7]) {
      const before = fetchCount();
      const result = await send(request, { ...sender, frameId });
      assert.equal(typeof result?.ok, 'boolean', `${site}:${frameId} must return a worker verdict`);
      const expected = { ok: frameId === 0, bodyFetches: Number(frameId === 0) };
      const observed = { ok: result.ok, bodyFetches: fetchCount() - before };
      if (frameId === 0) assert.deepEqual(observed, expected, `${site}: good top-frame control`);
      cases.push({ site, frameId, expected, observed });
    }
  }
  return { id: 'D018', predicate: 'child frame requests are rejected before fetching a subtitle body', cases,
    violated: cases.some(({ expected, observed }) => !isDeepStrictEqual(expected, observed)) };
}

async function observeNativeVisibility({ defer, disposeAll, english, flush, page }, { createYouTubeAdapter }) {
  const cases = [];
  for (const outcome of ['cue', 'empty', 'rejected', 'future']) {
    const { window, document } = createDom({ href });
    const adapter = createYouTubeAdapter({ pageWindow: window, pageDocument: document, runtime: {} });
    try {
      const p = await page({ secondSubtitle: { kind: 'off' } }, { siteId: 'youtube', href });
      const renderer = document.createElement('div');
      renderer.className = 'ytp-caption-segment';
      renderer.textContent = 'native fixture';
      document.body.append(renderer);
      const hidden = () => {
        const style = document.querySelector('#bilayer-youtube-native-hide-style');
        if (!style) return false;
        const [selectors, rule] = style.textContent.split('{');
        return /visibility:hidden|display:none/.test(rule) && selectors.split(',').some((selector) =>
          Array.from(document.querySelectorAll(selector.trim())).includes(renderer));
      };
      adapter.setNativeSubtitlesHidden(true);
      assert.equal(hidden(), true, 'adapter positive control must hide the real fixture renderer');
      adapter.setNativeSubtitlesHidden(false);
      assert.equal(hidden(), false, 'adapter negative control must restore the fixture renderer');
      const stub = p.result.context.adapter;
      const record = stub.setNativeSubtitlesHidden;
      stub.setNativeSubtitlesHidden = (value) => { record(value); adapter.setNativeSubtitlesHidden(value); };
      adapter.setNativeSubtitlesHidden(p.hidden.at(-1) === true);
      const capture = (phase, expectedPrimary, nativeHidden) => {
        const { primaryCues, secondaryCues } = p.frame();
        const observed = { primary: primaryCues[0]?.text ?? '', secondary: secondaryCues[0]?.text ?? '', nativeHidden: hidden() };
        assert.equal(observed.primary, expectedPrimary, `${outcome}:${phase} overlay control`);
        assert.equal(observed.secondary, '', `${outcome}:${phase} overlay secondary control`);
        cases.push({ outcome, phase, expected: { primary: expectedPrimary, secondary: '', nativeHidden }, observed });
      };
      const pending = defer();
      p.setCues('en', pending.promise);
      p.report([english]);
      await flush();
      assert.ok(p.loads.includes('en'), `${outcome}: content must request the English track`);
      capture('pending', '', false);
      if (outcome === 'rejected') pending.reject(new Error('fixture caption load failed'));
      else pending.resolve(outcome === 'cue' ? [{ startMs: 0, endMs: 3000, text: 'replacement' }] : outcome === 'empty' ? []
        : [{ startMs: 8000, endMs: 9000, text: 'future replacement' }]);
      await flush();
      capture('settled', outcome === 'cue' ? 'replacement' : '', outcome === 'cue');
      if (outcome === 'future') {
        p.video.currentTime = 8.5;
        p.video.emit('timeupdate');
        capture('active', 'future replacement', true);
      }
    } finally {
      disposeAll();
      adapter.dispose();
    }
  }
  return { id: 'D024', predicate: 'native captions remain visible until an active overlay cue replaces them', cases,
    violated: cases.some(({ expected, observed }) => !isDeepStrictEqual(expected, observed)) };
}

let reports;
try {
  const worker = await server.ssrLoadModule(workerHarness);
  const content = await server.ssrLoadModule(contentHarness);
  const graph = await prepareModuleGraph({ modules: { youtube: new URL('../../extension/src/content/youtubeAdapter.ts', import.meta.url) } });
  reports = [await observeTopFrame(worker), await observeNativeVisibility(content, graph.run().modules.youtube)];
} finally {
  await server.close();
}
for (const report of reports) console.log(JSON.stringify(report));
