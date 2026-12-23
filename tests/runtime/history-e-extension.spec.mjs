import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, expect, test } from "@playwright/test";
import { isolatedBuild } from "./history-e-build.mjs";

const bilibili = "https://www.bilibili.com";
const bvid = "BV1TEST00001", cid = 99887766, aid = 987654321;
const routes = [
  ["Netflix", "https://www.netflix.com/watch/42", "netflix:42", "netflix:42"],
  ["YouTube", "https://www.youtube.com/watch?v=abcdefghijk", "youtube:abcdefghijk", "youtube:abcdefghijk"],
  ["Bilibili", `${bilibili}/video/${bvid}?p=1`, `bilibili:${bvid}:p:1`, `bilibili:${bvid}:${cid}`],
  ["Bilibili without CID", `${bilibili}/video/${bvid}?p=2`, "", ""],
];
const fixture = `<!doctype html><html lang="en"><title>Bilayer controlled player</title>
  <div id="movie_player" class="html5-video-player" tabindex="0" style="position:relative;width:640px;height:360px">
    <video width="640" height="360"></video></div>
  <main id="fullscreen" style="position:relative"><button id="enter">Fullscreen</button></main>
  <script>document.getElementById('enter').onclick = () => document.getElementById('fullscreen').requestFullscreen()</script>`;
let build, context, worker, origin;

test.beforeAll(async () => {
  build = isolatedBuild();
  const extension = build.build("chrome");
  process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = "1";
  const fixtureData = async (name) => JSON.parse(await readFile(new URL(`../../cases/bilibili/${name}.json`, import.meta.url), "utf8"));
  const pagelist = await fixtureData("pagelist");
  const player = await fixtureData("player");
  context = await chromium.launchPersistentContext(join(build.root, "chrome-profile"), {
    channel: "chrome", locale: "en-US", headless: true,
    ignoreDefaultArgs: ["--disable-extensions"],
    args: ["--enable-unsafe-extension-debugging", "--disable-background-networking", "--proxy-server=http://127.0.0.1:9"],
  });
  await context.route(/^https?:/, async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === "https://api.bilibili.com" && url.searchParams.get("bvid") === bvid) {
      const headers = { "access-control-allow-origin": bilibili };
      if (url.pathname === "/x/player/pagelist") return route.fulfill({ json: pagelist, headers });
      if (url.pathname === "/x/player/wbi/v2" && url.searchParams.get("cid") === String(cid)) {
        return route.fulfill({ json: player, headers });
      }
    }
    if (request.isNavigationRequest() && (routes.some(([, target]) => target === request.url()) || request.url() === "https://fixture.invalid/")) {
      const body = url.origin === bilibili ? fixture.replace("html5-video-player", "bpx-player-container") : fixture;
      await route.fulfill({ contentType: "text/html", body });
    } else await route.abort();
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send("Extensions.loadUnpacked", { path: extension });
  const matches = serviceWorker => serviceWorker.url() === `chrome-extension://${id}/background.js`;
  worker = context.serviceWorkers().find(matches) ?? await context.waitForEvent("serviceworker", matches);
  await cdp.detach();
  const url = new URL(worker.url());
  origin = `${url.protocol}//${url.host}`;
  await expect.poll(() => worker.evaluate(() => Boolean(globalThis.chrome?.storage?.local))).toBe(true);
  await worker.evaluate(() => chrome.storage.local.set({ enabled: true, uiLanguage: "en",
    sites: { netflix: true, youtube: true, bilibili: true } }));
});

test.afterAll(async () => {
  try { await context?.close(); }
  finally { build?.dispose(); }
});

async function setup(url) {
  const popup = await context.newPage();
  const source = await context.newPage();
  await source.goto(url);
  await source.bringToFront();
  const target = await worker.evaluate(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id);
  assert.ok(Number.isInteger(target));
  return { source, popup, target };
}

for (const [site, url, contextKey, mediaId] of routes) {
  test(`D146 165e5841 4669feb3 ${site} popup cold paint and delayed real content response`, async ({}, testInfo) => {
    const { source, popup, target } = await setup(url);
    try {
      if (site === "Bilibili") {
        await source.waitForFunction(() => window.__BilayerBilibiliBridgeInstalled);
        const native = await source.evaluate(({ aid, bvid, cid }) => new Promise((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open("GET", `https://api.bilibili.com/x/player/wbi/v2?aid=${aid}&bvid=${bvid}&cid=${cid}`);
          xhr.onload = () => resolve(JSON.parse(xhr.responseText).data.cid);
          xhr.onerror = () => reject(new Error("Bilibili fixture XHR was blocked"));
          xhr.send();
        }), { aid, bvid, cid });
        expect(native).toBe(cid);
      }
      await expect.poll(() => worker.evaluate(id => chrome.tabs.sendMessage(id, { type: "BILAYER_GET_STATE" }).catch(() => null), target)).toMatchObject({ url, contextKey, mediaId });
      await popup.addInitScript(() => {
        if (!globalThis.chrome?.tabs) return;
        const send = chrome.tabs.sendMessage.bind(chrome.tabs);
        window.observations = [];
        const defer = (id, reply, finish) => {
          window.received = { id, reply };
          window.releaseReply = () => finish(reply);
        };
        chrome.tabs.sendMessage = (id, message, callback) => typeof callback === "function"
          ? send(id, message, reply => defer(id, reply, callback))
          : send(id, message).then(reply => new Promise(resolve => defer(id, reply, resolve)));
        const observe = () => {
          const status = document.querySelector(".popup-status-text");
          if (status) {
            const state = { text: status.textContent.trim(), status: document.querySelector(".popup-indicator")?.dataset.status ?? null };
            if (JSON.stringify(window.observations.at(-1)) !== JSON.stringify(state)) window.observations.push(state);
          }
          requestAnimationFrame(observe);
        };
        new MutationObserver(() => {
          const status = document.querySelector(".popup-status-text");
          if (status && !window.firstMount) window.firstMount = status.textContent.trim();
        }).observe(document, { subtree: true, childList: true, characterData: true });
        requestAnimationFrame(observe);
      });
      await popup.goto(`${origin}/popup.html`);
      await popup.waitForFunction(() => window.received && window.observations.length > 0);
      await popup.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const pending = await popup.evaluate(() => ({ firstMount: window.firstMount, frames: window.observations,
        received: { id: window.received.id, url: window.received.reply?.url, contextKey: window.received.reply?.contextKey,
          mediaId: window.received.reply?.mediaId } }));
      await expect(popup.getByRole("status")).toHaveAttribute("aria-busy", "true");
      await popup.evaluate(() => window.releaseReply());
      const indicator = popup.locator(".popup-indicator");
      await expect(indicator).toHaveAttribute("data-status", contextKey ? /^(reading|unavailable)$/ : "disconnected");
      const evidence = testInfo.outputPath("popup-pending.json");
      await writeFile(evidence, JSON.stringify({ ...pending, settled: await indicator.getAttribute("data-status") }, null, 2));
      await testInfo.attach("popup-pending.json", { path: evidence, contentType: "application/json" });
      expect(pending.received).toEqual({ id: target, url, contextKey, mediaId });
      expect(pending.firstMount).toBe("Loading settings");
      expect(pending.frames).toEqual([{ text: "Loading settings", status: null }]);
    } finally { await popup.close(); await source.close(); }
  });
}

test("D146 165e5841 unsupported route renders master off with only the global switch", async () => {
  await worker.evaluate(() => chrome.storage.local.set({ enabled: false }));
  const { source, popup } = await setup("https://fixture.invalid/");
  try {
    await popup.goto(`${origin}/popup.html`);
    await expect(popup.getByRole("status")).toHaveText("Bilayer is off; site settings are preserved");
    await expect(popup.getByRole("switch")).toHaveCount(1);
    await expect(popup.getByRole("switch")).toHaveAttribute("aria-checked", "false");
  } finally {
    await popup.close(); await source.close();
    await worker.evaluate(() => chrome.storage.local.set({ enabled: true }));
  }
});

test("D159 settings handshake settles when the real content reply is late and the next read wins", async ({}, testInfo) => {
  const [, url, contextKey] = routes[1];
  const { source, popup: settings, target: tabId } = await setup(url);
  try {
    await settings.goto(`${origin}/settings.html?tab=subtitles`);
    const read = () => settings.evaluate(tabId => chrome.runtime.sendMessage({ type: "BILAYER_SETTINGS_GET_TAB_STATE", tabId }), tabId);
    await expect.poll(read).toMatchObject({ ok: true, state: { url, contextKey } });
    await worker.evaluate(tabId => {
      const send = chrome.tabs.sendMessage.bind(chrome.tabs);
      globalThis.historyEOriginalSend = send;
      chrome.tabs.sendMessage = (id, message, callback) => {
        if (id !== tabId || message.type !== "BILAYER_GET_STATE") return send(id, message, callback);
        chrome.tabs.sendMessage = send;
        return send(id, message, reply => { globalThis.historyELate = () => callback(reply); });
      };
    }, tabId);
    const expired = await read();
    const next = await read();
    expect(await worker.evaluate(() => typeof globalThis.historyELate)).toBe("function");
    await worker.evaluate(() => globalThis.historyELate());
    const afterLate = await read();
    const observations = { expired, next: next.state?.contextKey, afterLate: afterLate.state?.contextKey };
    await writeFile(testInfo.outputPath("settings-handshake.json"), JSON.stringify(observations, null, 2));
    expect(observations).toEqual({ expired: { ok: true, state: null }, next: contextKey, afterLate: contextKey });
  } finally {
    await worker.evaluate(() => {
      if (globalThis.historyEOriginalSend) chrome.tabs.sendMessage = globalThis.historyEOriginalSend;
      delete globalThis.historyEOriginalSend;
      delete globalThis.historyELate;
    });
    await settings.close();
    await source.close();
  }
});

test("D159 current playback distinguishes a pending or failed browser query from no video", async ({}, testInfo) => {
  const settings = await context.newPage();
  try {
    await worker.evaluate(() => {
      const query = chrome.tabs.query.bind(chrome.tabs);
      globalThis.historyEOriginalQuery = query;
      let held = 0;
      chrome.tabs.query = (...args) => {
        if (held++ >= 4) return query(...args);
      };
    });
    await settings.addInitScript(() => {
      window.framesOfPlayback = [];
      new MutationObserver(() => {
        const card = document.querySelector(".pb-card");
        if (!card) return;
        const stage = card.querySelector('[aria-busy="true"]') ? "pending"
          : card.textContent.includes("Could not read the current playback status.") ? "failed"
          : card.textContent.includes("No supported video detected") ? "empty" : "other";
        if (window.framesOfPlayback.at(-1) !== stage) window.framesOfPlayback.push(stage);
      }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["aria-busy"] });
    });
    await settings.goto(`${origin}/settings.html?tab=data`);
    await expect(settings.getByText("No supported video detected")).toBeVisible();
    const stages = await settings.evaluate(() => window.framesOfPlayback);
    await writeFile(testInfo.outputPath("settings-query-stages.json"), JSON.stringify(stages));
    expect(stages).toEqual(["pending", "failed", "empty"]);
  } finally {
    await worker.evaluate(() => {
      if (globalThis.historyEOriginalQuery) chrome.tabs.query = globalThis.historyEOriginalQuery;
      delete globalThis.historyEOriginalQuery;
    });
    await settings.close();
  }
});

async function checkDrawerFullscreen(testInfo, preserveDocument) {
  const [, url, contextKey] = routes[1];
  const { source, popup, target: tabId } = await setup(url);
  const host = source.locator("#bilayer-settings-drawer");
  try {
    await popup.goto(`${origin}/popup.html`);
    const open = (tab) => popup.evaluate(({ tab, tabId, contextKey }) => chrome.runtime.sendMessage({
      type: "BILAYER_OPEN_SETTINGS_DRAWER", target: { tabId, contextKey }, tab,
    }), { tab, tabId, contextKey });
    expect(await open("subtitles")).toEqual({ ok: true });
    await expect(host).toHaveCount(1);
    const findFrame = () => source.frames().find(frame => frame.url().startsWith(`${origin}/settings.html?drawer=1`));
    await expect.poll(() => Boolean(findFrame())).toBe(true);
    const frame = findFrame();
    await frame.locator(".drawer-close").waitFor();
    await frame.evaluate(() => { window.historyEDraft = "unsaved-draft"; });
    expect(await open("appearance")).toEqual({ ok: true });
    await expect.poll(() => new URL(frame.url()).searchParams.get("tab")).toBe("appearance");
    const grant = new URL(frame.url()).hash;
    expect(grant).toMatch(/^#.+/);
    const [capability] = await popup.evaluate(({ tabId, preserveDocument }) => chrome.scripting.executeScript({
      target: { tabId }, world: "ISOLATED", args: [preserveDocument],
      func: (preserve) => {
        const supported = typeof document.querySelector("#fullscreen").moveBefore === "function";
        if (!preserve) Object.defineProperty(Element.prototype, "moveBefore", { value: undefined, configurable: true });
        return { supported, available: typeof document.querySelector("#fullscreen").moveBefore === "function" };
      },
    }), { tabId, preserveDocument });
    expect(capability.result).toEqual({ supported: true, available: preserveDocument });
    const before = [];
    source.on("framedetached", () => before.push("detach"));
    source.on("frameattached", () => before.push("attach"));
    await source.locator("#enter").click();
    await expect.poll(() => source.evaluate(() => document.fullscreenElement?.id)).toBe("fullscreen");
    await expect(source.locator("#fullscreen > #bilayer-settings-drawer")).toHaveCount(1);
    let current, retained;
    await expect.poll(async () => {
      current = findFrame();
      if (!current || current.isDetached()) return false;
      try {
        if (!await current.locator(".drawer-close").count()) return false;
        retained = await current.evaluate(() => window.historyEDraft ?? null);
        return true;
      } catch (error) {
        if (current.isDetached()) return false;
        throw error;
      }
    }).toBe(true);
    const fullscreen = { ...capability.result, events: [...before], sameFrame: current === frame, retained,
      sameGrant: new URL(current.url()).hash === grant, tab: new URL(current.url()).searchParams.get("tab") };
    const evidence = testInfo.outputPath("fullscreen-frame.json");
    await writeFile(evidence, JSON.stringify(fullscreen, null, 2));
    await testInfo.attach("fullscreen-frame.json", { path: evidence, contentType: "application/json" });
    expect(await open("data")).toEqual({ ok: true });
    await expect.poll(() => new URL(current.url()).searchParams.get("tab")).toBe("data");
    await current.locator(".drawer-close").focus();
    await source.keyboard.press("Enter");
    await expect(host).toHaveCount(0);
    expect(await source.evaluate(() => document.fullscreenElement?.id)).toBe("fullscreen");
    // CDP can report the new frame before it reports detachment of the old one.
    expect({ ...fullscreen, events: fullscreen.events.toSorted() }).toEqual({ supported: true, available: preserveDocument,
      events: preserveDocument ? [] : ["attach", "detach"], sameFrame: preserveDocument,
      retained: preserveDocument ? "unsaved-draft" : null, sameGrant: true, tab: "appearance" });
  } finally {
    await popup.close(); await source.close();
  }
}

test("D164 47aa1cf3 fullscreen preserves the authorized iframe document and settings messages", async ({}, testInfo) => {
  await checkDrawerFullscreen(testInfo, true);
});

test("D164 47aa1cf3 fullscreen without moveBefore reloads the drawer and restores authorized settings messages", async ({}, testInfo) => {
  await checkDrawerFullscreen(testInfo, false);
});
