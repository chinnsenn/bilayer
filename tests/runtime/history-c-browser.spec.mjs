// [INPUT]: Production preview menu, WXT extension, Chrome user events and temporary browser profile.
// [OUTPUT]: Native-column geometry, diagnostics event/keyboard behavior and WebExtension sender evidence.
// [POS]: Explicit D079, D082, D086, D095, D102, D107 and D108 browser tests.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium, expect, test } from '@playwright/test';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../../', import.meta.url));
const offline = '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1';
const rawMarker = 'synthetic diagnostics body 日本語 😀';

function twoFrames(page) {
  return page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

test('D082 real Chrome pointer keeps the injected choice, scroll and both native columns through resize', async ({page}) => {
  const cache = await mkdtemp(join(tmpdir(), 'bilayer-history-c-vite-'));
  let server;
  try {
    server = await createServer({configFile:join(root,'dev/ui-preview/vite.config.ts'), cacheDir:cache,
      server:{host:'127.0.0.1', port:0, strictPort:false}, clearScreen:false});
    await server.listen();
    const {port} = server.httpServer.address();
    await page.goto(`http://127.0.0.1:${port}/native.html?site=netflix&language=en`);
    await page.addStyleTag({content:'.harness [data-bilayer-native-column] .nf-item { min-height: 85px; }'});
    const native = page.locator('.nf-panel-body > .nf-column:not([data-bilayer-native-column])');
    const second = page.locator('[data-bilayer-native-column]');
    const choice = second.locator('[data-bilayer-item="track:zh-hant"]');
    await expect(native).toHaveCount(2);
    const widths = await native.evaluateAll(columns => columns.map(node => node.getBoundingClientRect().width));
    expect(widths).toEqual([200,200]);
    const originals = await Promise.all([native.nth(0).elementHandle(), native.nth(1).elementHandle()]);
    const list = second.locator('ul');
    await list.hover();
    await page.mouse.wheel(0, 85);
    await expect.poll(() => list.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
    await choice.scrollIntoViewIfNeeded();
    const target = await choice.elementHandle();
    const scroll = await list.evaluate(node => node.scrollTop);
    expect(scroll).toBeGreaterThan(0);
    const box = await choice.boundingBox();
    expect(box.width).toBeGreaterThan(0);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await expect(choice).toBeFocused();
    const playerWidth = await page.locator('.watch-video').evaluate(node => {
      const before = node.getBoundingClientRect().width;
      node.style.width = `${before + 28}px`;
      return before;
    });
    await expect.poll(() => page.locator('.watch-video').evaluate(node => node.getBoundingClientRect().width)).toBe(playerWidth + 28);
    await twoFrames(page);
    expect(await choice.evaluate((node, original) => node === original, target)).toBe(true);
    await expect(choice).toBeFocused();
    expect(await list.evaluate(node => node.scrollTop)).toBe(scroll);
    for (const [index, original] of originals.entries()) {
      expect(await native.nth(index).evaluate((node, initial) => node === initial, original)).toBe(true);
    }
    expect(await native.evaluateAll(columns => columns.map(node => node.getBoundingClientRect().width))).toEqual(widths);
    const after = await choice.boundingBox();
    await page.mouse.move(after.x + after.width / 2, after.y + after.height / 2);
    await page.mouse.up();
    await expect(choice).toHaveAttribute('aria-current','true');
    await expect(page.locator('.watch-video')).toHaveAttribute('data-first-track','ja-human');
    await expect(page.locator('.watch-video')).toHaveAttribute('data-second-track','zh-hant');
  } finally {
    await server?.close();
    await rm(cache,{recursive:true,force:true});
  }
});

let temporary, context, worker, extension;
test.describe('unpacked Chrome extension', () => {
  test.beforeAll(async ({}, info) => {
    info.setTimeout(75_000);
    temporary = await mkdtemp(join(tmpdir(), 'bilayer-history-c-extension-'));
    const source = join(temporary, 'source');
    for (const file of ['package.json','tsconfig.json','vue.d.ts','wxt.config.ts','entrypoints','extension','ui','scripts']) {
      await cp(join(root,file), join(source,file), {recursive:true});
    }
    await symlink(join(root,'node_modules'), join(source,'node_modules'), 'junction');
    await cp(new URL('./history-c-browser-worker.mjs',import.meta.url), join(source,'entrypoints/background.ts'));
    await promisify(execFile)('npm',['run','build:chrome'],{cwd:source,timeout:60_000,
      env:{...process.env,CI:'1',WXT_TELEMETRY_DISABLED:'1',BILAYER_BUILD_TIME:'2026-01-01T00:00:00Z',BILAYER_GIT_SHA:'1234567'}});
    context = await chromium.launchPersistentContext(join(temporary,'profile'),{
      channel:'chrome', headless:true, locale:'en-US', reducedMotion:'reduce', viewport:{width:1100,height:660},
      ignoreDefaultArgs:['--disable-extensions'], args:[offline,'--enable-unsafe-extension-debugging'],
    });
    const cdp = await context.browser().newBrowserCDPSession();
    const loaded = await cdp.send('Extensions.loadUnpacked',{path:join(source,'.output/chrome-mv3')});
    extension = `chrome-extension://${loaded.id}`;
    worker = context.serviceWorkers().find(w => w.url().startsWith(extension))
      ?? await context.waitForEvent('serviceworker', {predicate:w => w.url().startsWith(extension)});
    await cdp.detach();
  });

  test.afterAll(async () => {
    try { await context?.close(); }
    finally { if (temporary) await rm(temporary,{recursive:true,force:true}); }
  });

  async function settingsPage(instrument = false) {
    const page = await context.newPage();
    if (instrument) await page.addInitScript(() => {
      const runtime = (globalThis.browser ?? globalThis.chrome)?.runtime;
      if (!runtime?.id || !runtime.sendMessage) return;
      const send = runtime.sendMessage.bind(runtime);
      const messages = [];
      let detail;
      const clipboard = [];
      Object.defineProperty(navigator, 'clipboard', {value:{async writeText(text) { clipboard.push(text); }}});
      Object.assign(globalThis,{historyC:{messages, clipboard, holdDetail() {
        let resolve;
        const promise = new Promise(r => { resolve = r; });
        detail = {promise, resolve};
      }, releaseDetail(mode) { detail.resolve(mode); detail = undefined; }}});
      runtime.sendMessage = (message, ...args) => {
        messages.push(message.type);
        if (message.type !== 'BILAYER_GET_RAW_DIAGNOSTIC' || !detail) return send(message,...args);
        return detail.promise.then(mode => {
          if (mode === 'transport') {
            if (typeof args[0] === 'function') return args[0](undefined);
            throw Error('controlled disconnected runtime');
          }
          return send(message,...args);
        });
      };
    });
    await page.goto(`${extension}/settings.html?tab=data`);
    return page;
  }

  async function newRecord(model, addBody = false) {
    return worker.evaluate(async ({model, addBody, rawMarker}) => {
      const record = { at:Date.now(), model, task:'translation', siteId:'netflix', mediaId:'netflix:42',
        ...(addBody ? {request:{url:'https://fixture.invalid', method:'POST', headers:{'X-History-Fixture':'header fixture'}, body:rawMarker}} : {}) };
      return {record, handle:await historyC.start(record)};
    }, {model,addBody,rawMarker});
  }

  async function finishRecord(record, addBody = false) {
    return worker.evaluate(async ({record, addBody, rawMarker}) => historyC.finish(record.handle, {
      ...record.record, completedAt:record.record.at + 540, validated:true, httpStatus:200,
      ...(addBody ? {response:{status:200, headers:{'X-Reply-Fixture':'reply fixture'}, body:rawMarker}} : {}),
    }), {record,addBody,rawMarker});
  }

  async function openHistory(page) {
    const trigger = page.locator('[data-history-toggle]');
    await trigger.click();
    await expect(page.locator('[data-advanced-heading]')).toBeFocused();
  }

  test('D079 D095 Chrome routes real runtime open and rejects a subframe and a stale media identity', async () => {
    const settings = await settingsPage();
    const playback = await context.newPage();
    await settings.evaluate(() => chrome.storage.local.set({aiProviderId:'fixture',providers:[{
      id:'fixture',name:'Fixture',endpoint:'',model:'fixture',credential:'synthetic-only',streamMode:'never',apiKind:'chat_completions',
    }]}));
    const route = async intercepted => {
      const url = new URL(intercepted.request().url());
      await intercepted.fulfill({contentType:'text/html', body:url.search ? '<p>frame</p>' : '<iframe src="/watch/42?frame=1"></iframe>'});
    };
    await context.route('https://www.netflix.com/**', route);
    try {
      await playback.goto('https://www.netflix.com/watch/42');
      const tabId = await settings.evaluate(async () => (await chrome.tabs.query({url:'https://www.netflix.com/watch/42'}))[0].id);
      const readiness = await settings.evaluate(() => chrome.runtime.sendMessage({type:'BILAYER_AI_READINESS'}));
      expect(readiness).toMatchObject({configured:true,cacheIdentity:{providerId:'fixture',model:'fixture'}});
      const identity = readiness.cacheIdentity;
      const open = (mediaId) => settings.evaluate(async ({tabId,mediaId,identity}) => {
        const injection = await chrome.scripting.executeScript({target:{tabId,allFrames:true}, args:[mediaId,identity], func:async (mediaId,identity) => {
          const blockId = `probe-${crypto.randomUUID()}`;
          const wire = {type:'block.open', contextKey:mediaId, mediaId, blockId, generation:1, planRevision:0,
            identity, sourceTrackKey:'en',sourceVersion:'a'.repeat(64),
            sourceLanguage:'en',targetLanguage:'zh-Hans',items:[{id:'0',text:'hello'}],expectedIds:['0'],contextBefore:[]};
          let terminal;
          const event = new Promise(resolve => { terminal = resolve; });
          const listen = value => {
            if (value.type !== 'BILAYER_TRANSLATION_BLOCK_EVENT' || value.message.blockId !== blockId) return;
            if (value.message.type === 'block.failed') terminal(value.message.reason);
            if (value.message.type === 'block.completed') terminal('completed');
          };
          chrome.runtime.onMessage.addListener(listen);
          try {
            const ack = await chrome.runtime.sendMessage({type:'BILAYER_TRANSLATION_BLOCK',message:wire});
            const timeout = new Promise(resolve => setTimeout(() => resolve('event_not_received'),3000));
            return {ack, reason:ack.ok ? await Promise.race([event,timeout]) : null};
          } finally { chrome.runtime.onMessage.removeListener(listen); }
        }});
        return injection.map(({frameId,result})=>({frameId,...result}));
      },{tabId,mediaId,identity});
      const initial = await open('netflix:42');
      expect(initial.find(x=>x.frameId===0)).toMatchObject({ack:{ok:true},reason:'completed'});
      expect(initial.find(x=>x.frameId!==0)).toMatchObject({ack:{ok:false,reason:'frame'},reason:null});
      const baseline = await worker.evaluate(() => historyC.dispatchState().dispatches);
      expect(baseline).toBeGreaterThan(0);
      await worker.evaluate(() => historyC.holdDispatchSettings());
      const oldBlock = open('netflix:42');
      try {
        await expect.poll(() => worker.evaluate(() => historyC.dispatchState()), {timeout:2000}).toEqual({dispatches:baseline,waiting:true});
        await playback.evaluate(() => history.pushState({}, '', '/watch/43'));
        await expect.poll(() => settings.evaluate(async id => (await chrome.tabs.get(id)).url,tabId), {timeout:2000})
          .toBe('https://www.netflix.com/watch/43');
      } finally {
        if (await worker.evaluate(() => historyC.dispatchState().waiting)) await worker.evaluate(() => historyC.releaseDispatchSettings());
      }
      expect((await oldBlock).find(x=>x.frameId===0)).toMatchObject({ack:{ok:true},reason:'context_changed'});
      expect(await worker.evaluate(() => historyC.dispatchState().dispatches)).toBe(baseline);
      const moved = await open('netflix:42');
      expect(moved.find(x=>x.frameId===0)).toMatchObject({ack:{ok:true},reason:'context_changed'});
      expect(moved.find(x=>x.frameId!==0)).toMatchObject({ack:{ok:false,reason:'frame'},reason:null});
      const fresh = await open('netflix:43');
      expect(fresh.find(x=>x.frameId===0)).toMatchObject({ack:{ok:true},reason:'completed'});
      expect(await worker.evaluate(() => historyC.dispatchState().dispatches)).toBe(baseline + 1);
    } finally {
      await context.unroute('https://www.netflix.com/**',route);
      await playback.close(); await settings.close();
    }
  });

  test('D102 Chrome commits update existing rows without moving scroll, focus or loaded order', async () => {
    const page = await settingsPage(true);
    try {
      await page.evaluate(() => chrome.runtime.sendMessage({type:'BILAYER_CLEAR_RAW_DIAGNOSTICS'}));
      const rows = [];
      for (let i=0;i<18;i++) rows.push(await newRecord(`history-model-${i}`));
      await openHistory(page);
      const list = page.locator('.record-list .record-row');
      await expect(list).toHaveCount(18);
      const row = list.nth(11);
      const id = await row.getAttribute('data-diagnostic-id');
      await row.scrollIntoViewIfNeeded();
      await row.focus();
      const before = await page.evaluate(() => scrollY);
      expect(before).toBeGreaterThan(0);
      const order = await list.evaluateAll(nodes => nodes.map(node => node.dataset.diagnosticId));
      const extra = await newRecord('new-committed');
      await expect(page.getByText('New records available. Refresh to view.')).toBeVisible();
      await expect(list).toHaveCount(18);
      expect(await finishRecord(rows.find(({handle}) => String(handle.id) === id))).toBe(true);
      await expect(row.locator('[data-tone="success"]')).toHaveCount(1);
      expect(await list.evaluateAll(nodes => nodes.map(node => node.dataset.diagnosticId))).toEqual(order);
      await expect(row).toBeFocused();
      expect(await page.evaluate(() => scrollY)).toBe(before);
      expect(order).not.toContain(String(extra.handle.id));
    } finally { await page.close(); }
  });

  test('D108 actual keyboard and browser focus distinguish pending, transport error, unavailable and return', async () => {
    const page = await settingsPage(true);
    try {
      await page.evaluate(() => chrome.runtime.sendMessage({type:'BILAYER_CLEAR_RAW_DIAGNOSTICS'}));
      const entries = [];
      for (let n=0;n<14;n++) entries.push(await newRecord(`detail-${n}`));
      const target = page.locator(`.record-row[data-diagnostic-id="${entries[3].handle.id}"]`);
      await openHistory(page);
      await target.scrollIntoViewIfNeeded();
      await target.focus();
      const position = await page.evaluate(() => scrollY);
      expect(position).toBeGreaterThan(0);
      await page.evaluate(() => historyC.holdDetail());
      await page.keyboard.press('Enter');
      const back = page.locator('[data-diagnostic-back]');
      await expect(back).toBeFocused();
      await expect(page.getByText('Reading diagnostic detail…')).toBeVisible();
      await page.evaluate(() => historyC.releaseDetail('transport'));
      await expect(page.getByText('Could not load this diagnostic record.')).toBeVisible();
      await page.keyboard.press('Enter');
      await expect(target).toBeFocused();
      expect(await page.evaluate(() => scrollY)).toBe(position);
      await page.evaluate(() => historyC.holdDetail());
      await page.keyboard.press('Enter');
      await expect(back).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      const departed = await page.evaluateHandle(() => document.activeElement);
      expect(await back.evaluate((el, active) => el === active, departed)).toBe(false);
      await page.evaluate(() => historyC.releaseDetail('real'));
      await expect(page.locator('[data-diagnostic-detail-heading]')).toBeVisible();
      expect(await page.evaluate(active => document.activeElement === active, departed)).toBe(true);
      await back.click();
      await expect(target).toBeFocused();
      expect(await page.evaluate(() => scrollY)).toBe(position);
      await page.evaluate(() => historyC.holdDetail());
      await page.keyboard.press('Enter');
      await expect(back).toBeFocused();
      await page.evaluate(async () => {
        await chrome.runtime.sendMessage({type:'BILAYER_CLEAR_RAW_DIAGNOSTICS'});
        historyC.releaseDetail('real');
      });
      await expect(page.getByText('This diagnostic record is unavailable because it was deleted or expired.')).toBeVisible();
    } finally { await page.close(); }
  });

  test('D107 trusted Chrome model-fetch click reaches the exact permission boundary before a microtask', async () => {
    const page = await context.newPage();
    try {
      await page.addInitScript(() => {
        const runtime = globalThis.browser ?? globalThis.chrome;
        if (!runtime?.permissions) return;
        const permissions = [], messages = [];
        runtime.permissions.request = (scope, callback) => {
          const clickTurn = globalThis.event?.type === 'click' && globalThis.event.isTrusted;
          permissions.push({scope, clickTurn, active:navigator.userActivation.isActive});
          if (callback) { callback(false); return; }
          return Promise.resolve(false);
        };
        const send = runtime.runtime.sendMessage.bind(runtime.runtime);
        runtime.runtime.sendMessage = (message,...args) => { messages.push(message.type); return send(message,...args); };
        Object.assign(globalThis,{historyC:{permissions,messages}});
      });
      await page.goto(`${extension}/settings.html?tab=ai`);
      await page.getByRole('button',{name:'Add service',exact:true}).click();
      await page.getByRole('button',{name:/^Custom/}).click();
      await page.getByLabel('Endpoint',{exact:true}).fill('https://fixture.invalid:8443/v1/chat/completions');
      await page.locator('#service-credential').fill('synthetic-only');
      await page.getByRole('button',{name:'Get models',exact:true}).click();
      expect(await page.evaluate(() => historyC.permissions)).toEqual([
        {scope:{origins:['https://fixture.invalid/*']},clickTurn:true,active:true},
      ]);
      expect(await page.evaluate(() => historyC.messages.includes('BILAYER_LIST_MODELS'))).toBe(false);
    } finally { await page.close(); }
  });

  test('D086 Chrome export consent and raw payload copy through a private clipboard fixture', async () => {
    const page = await settingsPage(true);
    try {
      await page.evaluate(async () => {
        await chrome.runtime.sendMessage({type:'BILAYER_CLEAR_RAW_DIAGNOSTICS'});
        await chrome.runtime.sendMessage({type:'BILAYER_SET_RAW_DIAGNOSTICS',enabled:true});
      });
      const captured = await newRecord('export-model',true);
      expect(await finishRecord(captured,true)).toBe(true);
      const shareable = page.waitForEvent('download');
      await page.getByRole('button',{name:'Export report',exact:true}).click();
      const released = await shareable;
      expect(released.suggestedFilename()).toMatch(/^bilayer-diagnostics-shareable-/);
      const shareableText = await readFile(await released.path(),'utf8');
      expect(JSON.parse(shareableText)).toMatchObject({exportMode:'shareable',records:[{model:'export-model'}]});
      for (const marker of [rawMarker,'header fixture','reply fixture','netflix:42']) expect(shareableText).not.toContain(marker);
      const exportsSoFar = () => page.evaluate(() => historyC.messages.filter(type=>type==='BILAYER_EXPORT_RAW_DIAGNOSTICS').length);
      const shareableMessages = await exportsSoFar();
      expect(shareableMessages).toBeGreaterThan(0);
      await openHistory(page);
      const raw = page.getByRole('button',{name:'Export raw file',exact:true});
      await raw.click();
      const prompt = page.getByRole('alertdialog');
      await expect(prompt).toBeVisible();
      expect(await exportsSoFar()).toBe(shareableMessages);
      await prompt.getByRole('button',{name:'Cancel',exact:true}).click();
      await expect(raw).toBeFocused();
      expect(await exportsSoFar()).toBe(shareableMessages);
      await raw.click();
      const download = page.waitForEvent('download');
      await prompt.getByRole('button',{name:'Export raw file anyway'}).click();
      const file = await download;
      expect(file.suggestedFilename()).toMatch(/^bilayer-diagnostics-raw-/);
      const report = JSON.parse(await readFile(await file.path(),'utf8'));
      expect(report.records).toHaveLength(1);
      expect(report.records[0]).toMatchObject({request:{body:rawMarker,headers:{'X-History-Fixture':'header fixture'}},
        response:{body:rawMarker, headers:{'X-Reply-Fixture':'reply fixture'}}});
      await page.locator(`.record-row[data-diagnostic-id="${captured.handle.id}"]`).click();
      await page.getByRole('button',{name:/expand payload/i}).click();
      await page.getByRole('button',{name:'Copy current content',exact:true}).click();
      expect(await page.evaluate(() => historyC.clipboard)).toHaveLength(1);
      expect((await page.evaluate(() => historyC.clipboard))[0]).toContain(rawMarker);
    } finally { await page.close(); }
  });
});
