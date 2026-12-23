import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openChrome, documentFor } from "./history-a-chrome-fixture.mjs";
import { listFiles, projectRoot } from "./helpers/packageFixture.mjs";

const origins = ["https://www.youtube.com", "https://www.bilibili.com", "https://bilibili.com",
  "https://www.netflix.com", "https://netflix.com"];
const outside = "https://fixture.invalid";
const watch = `${origins[0]}/watch?v=abcdefghijk`;
const chromeOutput = process.env.BILAYER_HISTORY_A_CHROME_BUILD ?? join(projectRoot, ".output/chrome-mv3");

function localPage(route) {
  const url = new URL(route.request().url());
  if (!route.request().isNavigationRequest() || ![...origins, outside].includes(url.origin)) return route.abort();
  const title = url.href === watch ? "Verified fixture playback" : "Other fixture tab";
  return route.fulfill(documentFor(`<title>${title}</title><h1>${title}</h1>`));
}

test("D134 and D136 installed Chrome serves only the allowed playback-origin resource pairs", { timeout: 20000 }, async (t) => {
  const { context, origin } = await openChrome(t, localPage);
  const font = listFiles(join(chromeOutput, "assets")).find((file) => file.endsWith(".woff2"));
  assert.ok(font);
  const publicResources = ["settings.html", "netflix-page-bridge.js", "bilibili-page-bridge.js", "icons/icon-128.png", `assets/${font}`];
  const privateResources = ["youtube-page-bridge.js", "content-scripts/bilayer.js", "content-scripts/bilayer.css",
    "icons/icon-source.png", "src/settings/third-party-notices.html"];
  const resources = [...publicResources, ...privateResources];
  const page = await context.newPage();
  for (const host of [...origins, outside]) {
    await page.goto(`${host}/`);
    const access = await page.evaluate(async (urls) => Promise.all(urls.map(async (url) => {
      try { return (await fetch(url)).ok; } catch { return false; }
    })), resources.map((path) => `${origin}/${path}`));
    assert.deepEqual(access, resources.map((path) => host !== outside && publicResources.includes(path)), host);
  }
  const settings = await context.newPage();
  await settings.goto(`${origin}/settings.html`);
  const license = await settings.evaluate(async () => (await fetch(chrome.runtime.getURL("src/settings/third-party-notices.html"))).text());
  assert.equal(license, readFileSync(join(chromeOutput, "src/settings/third-party-notices.html"), "utf8"));
});

test("D120 installed settings discloses and activates only route-verified playback", { timeout: 20000 }, async (t) => {
  const { context, origin, worker } = await openChrome(t, localPage);
  const playing = await context.newPage();
  const home = await context.newPage();
  const unsupported = await context.newPage();
  const settings = await context.newPage();
  await playing.goto(watch);
  await home.goto(`${origins[0]}/`);
  await unsupported.goto(`${outside}/`);
  await settings.goto(`${origin}/settings.html`);
  const idFor = (page) => worker.evaluate(async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id, page.url());
  const [playingId, homeId] = await Promise.all([idFor(playing), idFor(home)]);
  assert.ok(Number.isInteger(playingId) && Number.isInteger(homeId));
  const send = (type, tabId) => settings.evaluate(({ type, tabId }) => chrome.runtime.sendMessage({ type, tabId }),
    { type, tabId });
  const list = "BILAYER_SETTINGS_QUERY_ACTIVE_TABS";
  const activate = "BILAYER_SETTINGS_ACTIVATE_PLAYBACK_TAB";
  await unsupported.bringToFront();
  const initial = await send(list);
  assert.equal(initial.ok, true);
  assert.deepEqual(initial.tabs.filter(({ title }) => title).map(({ id, title }) => [id, title]), [[playingId, "Verified fixture playback"]]);
  assert.deepEqual(await send(activate, homeId), { ok: false, errorCode: "not_found" });
  assert.deepEqual(await send(activate, playingId), { ok: true });
  assert.equal(await worker.evaluate(async () => (await chrome.tabs.query({ active: true }))[0].id), playingId);
  await playing.goto(`${origins[0]}/?former-playback=1`);
  assert.equal((await send(list)).tabs.find(({ id }) => id === playingId)?.title, undefined);
  assert.deepEqual(await send(activate, playingId), { ok: false, errorCode: "not_found" });
});
