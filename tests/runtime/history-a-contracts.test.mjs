// [INPUT]: 依赖翻译实例、设置默认值与播放会话。
// [OUTPUT]: 验证A 组跨模块合同。
// [POS]: 运行时回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, vi } from 'vitest';
import { createTranslator } from '../../extension/src/i18n';
import { createDefaultSettings, createContentSettings, DEFAULT_SETTINGS, INSTALL_SEED, DEFAULT_TRANSLATION_PROMPT, resolveTranslationStyleGuide, withDefaults } from '../../extension/src/settingsDefaults';
import { createPlaybackSession, reducePlaybackSession } from '../../extension/src/content/playbackSession';
import { resolveSubtitles } from '../../extension/src/subtitleSourcePolicy';
import { centerFromRect, rectFromCenter } from '../../extension/src/subtitlePosition';
import { normalizeYouTubeTrackList, selectionTrackKeyFor, trackIdentityForRecord } from '../../extension/src/content/youtubeTracks';
import { targetLanguages, languageLabelKey } from '../../ui/src/settings/ai/languages';
import { nativeSubtitleShouldHide } from '../../extension/src/content/nativeSubtitleVisibility';
import { createSenderContext } from '../../extension/src/background/sender_context';
import { readPageCache } from '../../ui/src/settings/cache/cacheModel';
import { collectSnapshot } from '../../ui/src/settings/usage/exportAll';
import { centerFromPointer, planPositionCommit } from '../../ui/src/settings/appearance/position';
import { availableHeights, bottomLineOf, pickDensity, placePanel } from '../../ui/src/player-menu/fit';
import { buildPopupModel, siteToggleUpdate } from '../../ui/src/popup/model';
import { waitForCondition } from './helpers/test-wait.mjs';
import { geometryEnvironment, geometryGraph } from './helpers/playerGeometryHarness.mjs';
import { menuState } from './helpers/playerMenuFixture';

const defaults = (updates = {}) => ({ ...createContentSettings({}, 'en'), ...updates });
const native = (key, language, origin = 'human', extra = {}) => ({ key, label: key, language, origin, format: 'text', ...extra });
function selected(settings, target = 'primary') {
  const session = createPlaybackSession({ mediaId: 'netflix:42', contextKey: 'netflix:42' }, settings);
  return reducePlaybackSession(session, { type: 'selection', observedAt: 1, event: {
    cause: 'external', snapshot: { ...session.nativeSelection, revision: 1, state: 'selected', trackKey: target },
  } });
}

test('D011 4ee78af1 b684ff6c 53cf2aa3 a214ce78 0e805e96 252d95e8 96c767c4 locale resources interpolate hostile-looking literals once and survive resource failure', async () => {
  for (const locale of ['en', 'zh_CN']) for (const fails of [false, true]) {
    const t = createTranslator();
    const prefix = fails ? 'English fallback' : locale === 'en' ? 'English' : '中文';
    const template = (text) => ({ history: `${text} {{p1}} / {{ p2 }} / {{p3}}` });
    t.setFallback(template('English fallback'));
    await t.initialize({ runtime: { getURL() { throw new Error('must only use bundled resources'); } } }, {
      preference: locale, resources() { if (fails) throw new Error('bundle unavailable'); return template(prefix); },
    });
    for (const first of ['{{p2}}', '$2', '<em>文字</em>', '𠮷']) for (const second of ['{{p3}}', 'A & B', '']) {
      assert.equal(t.t('history', { p1: first, p2: second, p3: 3 }), `${prefix} ${first} / ${second} / 3`);
    }
    t.dispose();
  }
});

test('D011 4ee78af1 b684ff6c 53cf2aa3 a214ce78 0e805e96 252d95e8 96c767c4 bundled locales win initialization races without making resource requests', async () => {
  const locales = Object.fromEntries(['en', 'zh_CN'].map((locale) => [locale,
    JSON.parse(readFileSync(new URL(`../../extension/locales/${locale}.json`, import.meta.url), 'utf8'))]));
  const key = 'playbackTranslateToLanguage';
  assert.ok(locales.en[key]?.includes('{{p1}}') && locales.zh_CN[key]?.includes('{{p1}}'));
  for (const stored of ['en', 'zh_CN']) {
    const selected = stored === 'en' ? 'zh_CN' : 'en';
    let reply, onChange;
    const requested = [];
    const t = createTranslator();
    const initial = t.initialize({ runtime: { getURL(path) { requested.push(path); throw new Error('content external resource request'); } },
      storage: { local: { get(_keys, done) { reply = done; } }, onChanged: {
        addListener(fn) { onChange = fn; }, removeListener(fn) { assert.equal(onChange, fn); onChange = undefined; },
      } } }, { resources: (locale) => locales[locale] });
    onChange({ uiLanguage: { newValue: selected } }, 'local');
    reply({ uiLanguage: stored }); await initial;
    for (const name of ['日本語', '$1', '𠮷 & {{p1}}']) {
      assert.equal(t.t(key, { p1: name }), locales[selected][key].replace('{{p1}}', () => name));
    }
    assert.deepEqual(requested, []);
    t.dispose(); assert.equal(onChange, undefined);
  }
});

const scope = { filter: 'all', search: '  Demo  ' };
function exportChunks(records, cut, fault = '') {
  const payload = { schemaVersion: 2, generation: 3, version: 9, exportMode: 'shareable', exportedAt: '2026-01-01',
    scope: { filter: 'all', hasSearch: true, count: records.length }, records };
  const text = JSON.stringify(payload);
  const fragments = [text.slice(0, cut), text.slice(cut)].filter(Boolean);
  let offset = 0;
  return fragments.map((chunk, i) => {
    const part = { ok: true, schemaVersion: 2, snapshotId: 'fixture-snapshot', generation: 3,
      version: 9, scope: payload.scope, offset, totalChars: text.length, chunk,
      nextCursor: i === fragments.length - 1 ? null : 'page-1' };
    offset += chunk.length;
    if (i === 1 && fault === 'generation') part.generation++;
    if (i === 1 && fault === 'offset') part.offset--;
    if (i === 1 && fault === 'scope') part.scope = { ...part.scope, count: part.scope.count + 1 };
    if (i === 1 && fault === 'cursor') part.nextCursor = 'page-1';
    if (i === 1 && fault === 'expired') return { ok: false, errorCode: 'export_expired' };
    return part;
  });
}

test('D012 4ee78af1 b684ff6c export commits only nonempty coherent snapshot pages across split points', async () => {
  const records = [{ id: 3, summary: '漢字👋' }, { id: 1, summary: 'Quotes: " / \\' }];
  for (const cut of [1, 13, 85, 147, 2000]) {
    const chunks = exportChunks(records, cut);
    const requests = [];
    const result = await collectSnapshot(async (request) => { requests.push(request); return chunks.shift(); }, scope, 'fixture-client');
    assert.deepEqual(JSON.parse(result).records, records);
    assert.deepEqual(requests[0], { clientId: 'fixture-client', filter: 'all', search: 'demo', mode: 'shareable' });
    if (requests.length > 1) assert.deepEqual(requests[1], { clientId: 'fixture-client', cursor: 'page-1' });
  }
  for (const fault of ['empty', 'generation', 'offset', 'scope', 'cursor', 'expired', 'transport']) {
    const chunks = exportChunks(fault === 'empty' ? [] : records, 50, fault);
    await assert.rejects(collectSnapshot(async (request) => {
      if (fault === 'transport' && request.cursor) throw new Error('transport failed');
      return chunks.shift();
    }, scope, 'fixture-client'), (error) => error.message === (fault === 'transport' ? 'transport failed' : fault === 'expired' ? 'expired' : 'export'));
  }
});

test('D012 4ee78af1 b684ff6c Safari reports delivery only after every acknowledged host step', async () => {
  vi.stubEnv('BROWSER', 'safari');
  vi.resetModules();
  try {
    const { downloadJson } = await import('../../ui/src/settings/usage/exportAll');
    for (const failedStep of [null, 'begin', 'append', 'commit']) {
      const submitted = [];
      let complete;
      vi.stubGlobal('browser', { runtime: { sendNativeMessage(_host, message, respond) {
        submitted.push(message);
        if (message.op === failedStep) respond({ ok: false, errorCode: 'host_unavailable' });
        else if (message.op === 'commit') complete = respond;
        else respond({ ok: true, status: message.op === 'begin' ? 'ready' : 'appended' });
      } } });
      const text = 'x'.repeat(256 * 1024 - 1) + '👋最後';
      const save = downloadJson('history.json', text);
      if (failedStep) {
        await assert.rejects(save, ({ reason }) => reason === 'host');
        assert.equal(submitted.at(-1).op, failedStep);
      } else {
        let settled = false;
        void save.then(() => { settled = true; });
        await waitForCondition(() => typeof complete === 'function', 'host never received the commit');
        assert.equal(settled, false);
        assert.deepEqual(submitted.map(({ op }) => op), ['begin', 'append', 'append', 'commit']);
        const chunks = submitted.filter(({ op }) => op === 'append').map(({ chunk }) => chunk);
        assert.equal(chunks.join(''), text);
        assert.equal(chunks[0].endsWith('👋'), true);
        assert.equal(submitted.at(-1).totalBytes, Buffer.byteLength(text));
        complete({ ok: true, status: 'handed_off' });
        assert.equal(await save, 'handed_off');
      }
    }
  } finally {
    vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules();
  }
});
test('D012 4ee78af1 b684ff6c browser delivery clicks a complete Blob and cleans up the ephemeral URL', async () => {
  vi.stubEnv('BROWSER', 'chrome');
  vi.resetModules(); vi.useFakeTimers();
  const originalUrl = globalThis.URL;
  try {
    const { downloadJson } = await import('../../ui/src/settings/usage/exportAll');
    for (const text of ['{}', '{"records":["𠮷👋","\\n"]}']) {
      let blob;
      const events = [];
      vi.stubGlobal('URL', class extends originalUrl {
        static createObjectURL(value) { events.push('url'); blob = value; return 'blob:offline/diagnostics'; }
        static revokeObjectURL(url) { events.push(`revoke:${url}`); }
      });
      const link = { click() { events.push(`click:${this.href}`); }, remove() { events.push('remove'); } };
      vi.stubGlobal('document', { createElement(tag) { assert.equal(tag, 'a'); return link; }, body: { append(node) { assert.equal(node, link); events.push('append'); } } });
      assert.equal(await downloadJson('history.json', text), 'downloaded');
      assert.equal(link.download, 'history.json');
      assert.equal(blob.type, 'application/json');
      assert.equal(await blob.text(), text);
      assert.deepEqual(events, ['url', 'append', 'click:blob:offline/diagnostics', 'remove']);
      await vi.runOnlyPendingTimersAsync();
      assert.equal(events.at(-1), 'revoke:blob:offline/diagnostics');
    }
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules(); }
});

test('D013 e2910ece cache miss never projects as a storage failure across mixed role states', () => {
  for (const hits of [0, 1, 91]) for (const storageError of ['', 'cache_miss', 'storage_unavailable']) for (const role of ['first', 'second']) {
    const translationStatus = { first: { phase: 'ready' }, second: { phase: 'ready' } };
    translationStatus[role] = { phase: 'error', error: 'cache_miss' };
    const cache = { hits, storageError };
    const stat = readPageCache({ translationCache: cache, translationStatus });
    assert.deepEqual(stat, { hits, missed: true, storageError: storageError === 'storage_unavailable' ? storageError : '' });
    translationStatus[role].phase = 'ready';
    assert.equal(readPageCache({ translationCache: cache, translationStatus }).missed, false);
    assert.deepEqual(cache, { hits, storageError });
  }
});

test('D023 30fc0619 virtual YouTube identity cannot fall back to an equal-language native or previous target', () => {
  const caption = { languageCode: 'en', name: { simpleText: 'English' }, vssId: '.en', isTranslatable: true };
  const translations = ['ja', 'fr', 'de'].map((languageCode) => ({ languageCode, languageName: { simpleText: languageCode } }));
  const videoId = 'abcdefghi01';
  const normalize = (target, tracks) => normalizeYouTubeTrackList({ videoId, captionTracks: tracks, translationLanguages: translations },
    { videoId, translationTarget: target });
  for (const original of ['ja', 'fr', 'de']) for (const target of ['ja', 'fr', 'de', 'invalid']) {
    const list = normalize(original, [caption]);
    const old = list.tracks.find(({ origin }) => origin === 'site-translation');
    const identity = trackIdentityForRecord(list.records.get(old.key));
    const distractor = { ...caption, languageCode: original, name: { simpleText: original }, vssId: `.${original}` };
    for (const sequence of [[distractor, caption], [caption, distractor]]) {
      const next = normalize(target, sequence);
      assert.equal(selectionTrackKeyFor(next, identity), target === original ? old.key : null);
    }
    assert.equal(selectionTrackKeyFor(normalize(target, [distractor]), identity), null);
  }
});

test('D024 30fc0619 260ee4ec native renderer follows takeover, explicit hide and native Off independently', () => {
  const captionStates = [
    { subtitlesVisible: true, hasActiveCue: false },
    { subtitlesVisible: true, hasActiveCue: true },
    { subtitlesVisible: false, hasActiveCue: false },
    { subtitlesVisible: false, hasActiveCue: true },
  ];
  const expected = [
    { active: false, nativeOff: false, hide: [false, false, false, false] },
    { active: false, nativeOff: true, hide: [false, false, false, false] },
    { active: true, nativeOff: false, hide: [false, true, true, true] },
    { active: true, nativeOff: true, hide: [false, false, false, false] },
  ];
  for (const { active, nativeOff, hide } of expected) {
    assert.deepEqual(captionStates.map((caption) => nativeSubtitleShouldHide({ active, nativeOff, ...caption })), hide,
      JSON.stringify({ active, nativeOff }));
  }
});

test('D026 53cf2aa3 b4aff1c9 f93684e9 missing explicit tracks fail closed and source language filters virtual tracks', () => {
  const first = native('primary', 'en');
  const virtual = native('virtual', 'ja', 'site-translation', { baseTrackKey: first.key });
  const human = native('japanese', 'ja');
  for (const found of [true, false]) for (const configured of [true, false]) for (const reverse of [true, false]) {
    const tracks = [first, virtual, ...(found ? [human] : [])];
    if (reverse) tracks.reverse();
    const explicit = defaults({ secondSubtitle: { kind: 'track', trackKey: human.key }, aiSource: { kind: 'track', trackKey: human.key } });
    const a = resolveSubtitles(explicit, selected(explicit), tracks, configured);
    assert.equal(a.secondTrack?.key ?? null, found ? human.key : null);
    assert.equal(a.aiSource?.key ?? null, found ? human.key : null);
    assert.equal(a.aiSourceFallsBackToFirst, false);
    const language = defaults({ secondSubtitle: { kind: 'ai' }, aiSource: { kind: 'language', language: 'ja' } });
    const b = resolveSubtitles(language, selected(language), tracks, configured);
    assert.equal(b.aiSource?.key, found ? human.key : first.key);
    assert.equal(b.aiSourceFallsBackToFirst, !found);
    assert.equal(b.second.status, configured ? 'waiting' : 'unavailable');
  }
});

test('D027 38a29094 current presentation swap is an involution that preserves logical subtitle choices', () => {
  for (const primaryOnTop of [true, false]) for (const secondSubtitle of [{ kind: 'off' }, { kind: 'ai' }, { kind: 'track', trackKey: 'secondary' }]) {
    const settings = defaults({ firstSubtitleOnTop: primaryOnTop, secondSubtitle, primarySize: 27, secondarySize: 14 });
    const settingsBefore = structuredClone(settings);
    const current = selected(settings);
    const tracks = [native('primary', 'en'), native('secondary', 'ja')];
    const switched = reducePlaybackSession(current, { type: 'swap' });
    assert.deepEqual(switched, { ...current, firstSubtitleOnTop: !primaryOnTop });
    assert.deepEqual(resolveSubtitles(settings, switched, tracks, true), resolveSubtitles(settings, current, tracks, true));
    assert.deepEqual(reducePlaybackSession(switched, { type: 'swap' }), current);
    assert.deepEqual(settings, settingsBefore);
  }
});

test('D029 05f37add 00920166 c27e5207 default trees stay independent and empty style guides follow the live prompt', () => {
  for (const locale of ['en-US', 'fr-FR', 'zh-Hans', 'ja']) {
    const a = createDefaultSettings(locale), b = createDefaultSettings(locale);
    assert.equal(a.aiStyleGuide, '');
    a.sites.netflix = !b.sites.netflix;
    a.secondSubtitle.kind = 'off';
    assert.deepEqual(createDefaultSettings(locale), b);
    const existing = { aiStyleGuide: 'keep the scene tone', sites: { ...b.sites, netflix: false } };
    const merged = withDefaults(existing, locale);
    assert.equal(merged.aiStyleGuide, existing.aiStyleGuide);
    assert.equal(merged.sites.netflix, false);
    assert.equal(withDefaults({ aiStyleGuide: '' }, locale).aiStyleGuide, '');
    assert.equal(resolveTranslationStyleGuide(a.aiStyleGuide), DEFAULT_TRANSLATION_PROMPT);
  }
  const assertFrozen = (value) => {
    if (value === null || typeof value !== 'object') return;
    assert.equal(Object.isFrozen(value), true);
    for (const child of Object.values(value)) assertFrozen(child);
  };
  assertFrozen(DEFAULT_SETTINGS);
  assertFrozen(INSTALL_SEED);
  const choices = targetLanguages();
  assert.equal(new Set(choices).size, choices.length);
  for (const code of choices) {
    assert.equal(createDefaultSettings(code).myLanguage, code);
    assert.equal(typeof languageLabelKey(code), 'string');
  }
  choices.reverse().pop();
  assert.equal(targetLanguages().length, choices.length + 1);
});

test('D030 82712a32 measured interior boxes round-trip within quantization and position commits affect one row', () => {
  for (const height of [80, 241, 1080]) for (const box of [12, 20, 36]) for (const fraction of [0.2, 0.5, 0.8]) {
    const rect = { top: (height - box) * fraction, height: box };
    const center = centerFromRect(rect, height);
    const restored = rectFromCenter(center, height, box);
    assert.ok(Math.abs(restored.top - rect.top) <= height * 0.0005 + Number.EPSILON * height);
    assert.equal(centerFromRect(restored, height), center);
    const measured = centerFromPointer({ clientY: rect.top + box / 2 + 31, stageTop: 31, stageHeight: height });
    assert.ok(Math.abs(measured - center) < 0.06);
    for (const role of ['primary', 'secondary']) assert.deepEqual(planPositionCommit(role, center), { [`${role}CenterY`]: center });
  }
  for (const invalid of [0, -1, Infinity, NaN]) {
    assert.equal(centerFromRect({ top: 10, height: 20 }, invalid), null);
    assert.equal(rectFromCenter(50, invalid, 20), null);
    if (invalid !== Infinity) assert.equal(centerFromPointer({ clientY: 10, stageTop: 0, stageHeight: invalid }), null);
  }
});

test('D031 5ada767c extension page authorization ignores suffix state but requires exact origin and path', () => {
  for (const scheme of ['chrome-extension', 'moz-extension', 'safari-web-extension']) {
    const origin = `${scheme}://fixture-id`;
    const runtime = { runtime: { id: 'self', getURL: (page) => `${origin}/${page}` } };
    const boundary = createSenderContext({ runtime, bilibiliService: {} });
    for (const page of ['settings.html', 'onboarding.html', 'popup.html', 'settings.html.old', 'folder/settings.html']) {
      for (const suffix of ['', '?tab=diagnostics', '#release', '?q=abc#x']) for (const id of ['self', 'other']) {
        const sender = { id, url: `${origin}/${page}${suffix}` };
        assert.equal(boundary.isSettingsSender(sender), id === 'self' && page === 'settings.html');
        assert.equal(boundary.isAllowedTestSender(sender), id === 'self' && ['settings.html', 'onboarding.html'].includes(page));
        assert.equal(boundary.isOwnUiSender(sender), id === 'self' && ['settings.html', 'onboarding.html', 'popup.html'].includes(page));
      }
    }
    for (const url of ['https://fixture-id/settings.html', `${scheme}://another/settings.html`]) {
      assert.equal(boundary.isOwnUiSender({ id: 'self', url }), false);
    }
  }
});

test('D035 0b9d0fbb 04ed50e0 2b503933 panel anchoring is translation-equivariant with or without room', async () => {
  for (const top of [8, 20, 166, 338]) for (const dx of [-120, 0, 144]) for (const dy of [-200, 0, 275]) {
    const shift = ({ left, right, top, bottom }) => ({ left: left + dx, right: right + dx, top: top + dy, bottom: bottom + dy });
    const bounds = { left: 60, right: 360, top: 30, bottom: 410 };
    const anchor = { left: 325, right: 346, top, bottom: top + 19 };
    const heights = { std: 170, compact: 90, min: 55, bar: 27, tiny: 12 };
    const measure = (density) => Promise.resolve(heights[density]);
    const limits = (rect, point) => ({ ...availableHeights(rect, bottomLineOf(point)), playerHeight: rect.bottom - rect.top });
    const base = await pickDensity(measure, limits(bounds, anchor));
    const moved = await pickDensity(measure, limits(shift(bounds), shift(anchor)));
    assert.equal(moved, base);
    if (top <= 20) assert.equal(base, 'tiny');
    const panel = { width: 183, height: heights[base] };
    const first = placePanel(anchor, bounds, panel), second = placePanel(shift(anchor), shift(bounds), panel);
    assert.deepEqual(second, { left: first.left + dx, top: first.top + dy });
    assert.ok(first.left >= bounds.left + 16 && first.left + panel.width <= bounds.right - 16);
    assert.equal(second.top + panel.height, top + dy - 8);
  }
});

const menuGraph = await geometryGraph(new URL('../../ui/src/player-menu/controller.ts', import.meta.url));

test('D035 04ed50e0 2b503933 real menu portal projects the viewport anchor exactly once into its transformed player', async () => {
  vi.useFakeTimers();
  try {
    for (const [scaleX, scaleY] of [[1, 1], [2, 1.25], [0.7, 1.5]]) for (const offset of [0, 80]) {
      const playerBounds = { left: 40 + offset, top: 30 + offset, width: 880, height: 530 };
      const mountBounds = { ...playerBounds, left: playerBounds.left - 27, top: playerBounds.top - 39 };
      const environment = geometryEnvironment({ playerBounds, mountBounds, scaleX, scaleY });
      const { adapter, mount, globals, button } = environment;
      let refreshGeometry;
      adapter.geometry.observe = (refresh) => { refreshGeometry = refresh; return () => { refreshGeometry = undefined; }; };
      button.box = { left: playerBounds.left + 655, top: playerBounds.top + 480, width: 30, height: 22 };
      mount.scrollLeft = 9; mount.scrollTop = 11; mount.clientLeft = 2; mount.clientTop = 3;
      const { modules: { consumer } } = menuGraph.run({ ...globals, setTimeout, clearTimeout, setInterval, clearInterval });
      const controller = consumer.createPlayerQuickMenu({ adapter, pageWindow: globals.window, pageDocument: globals.document,
        getButton: () => button, getAnchor: () => button, getState: menuState, onAction: () => true, onOpenSettings() {} });
      try {
        assert.equal(controller.open(), true);
        await vi.runAllTimersAsync();
        const portal = mount.children[0];
        assert.equal(portal.style.visibility, 'visible');
        const viewportPosition = () => [mountBounds.left + (Number.parseFloat(portal.style.left) - 9 + 2) * scaleX,
          mountBounds.top + (Number.parseFloat(portal.style.top) - 11 + 3) * scaleY];
        const first = viewportPosition();
        assert.ok(Math.abs(first[0] - (button.box.left + 15 - 160)) < 1e-9);
        assert.ok(Math.abs(first[1] - (button.box.top - 8 - 270)) < 1e-9);
        for (const delta of [-27, 0, 27]) {
          button.box.top = playerBounds.top + 480 + delta;
          refreshGeometry(); refreshGeometry();
          await vi.runAllTimersAsync();
          const moved = viewportPosition();
          assert.ok(Math.abs(moved[0] - first[0]) < 1e-9);
          assert.ok(Math.abs(moved[1] - (first[1] + delta)) < 1e-9);
        }
      } finally { controller.dispose(); }
      assert.equal(refreshGeometry, undefined);
    }
  } finally { vi.useRealTimers(); }
});
test('D036 d8005ddc a0c60e3b 4669feb3 popup keeps site intent independent of the global switch and permission', () => {
  const url = 'https://www.netflix.com/watch/42';
  for (const enabled of [true, false]) for (const authorized of [true, false]) for (const site of [true, false]) {
    const sites = { netflix: site, youtube: true };
    for (const response of [null, { mediaId: 'netflix:99' }]) {
      const model = buildPopupModel(url, { enabled, sites }, authorized, response);
      assert.equal(model.siteEnabled, site);
      assert.equal(model.canToggleSite, enabled);
      assert.equal(model.canAuthorize, enabled && !authorized);
      assert.equal(model.status, !enabled ? 'disabled' : !authorized ? 'unauthorized' : !site ? 'disabled' : 'disconnected');
    }
    const off = siteToggleUpdate('netflix', sites, !site);
    assert.deepEqual(off.sites, { netflix: !site, youtube: true });
    assert.equal(sites.netflix, site);
    assert.deepEqual(siteToggleUpdate('netflix', off.sites, site).sites, sites);
  }
});
