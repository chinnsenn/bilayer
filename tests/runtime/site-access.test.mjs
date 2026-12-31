// [INPUT]: 站点权限服务与模拟宿主。
// [OUTPUT]: 验证站点授权、抽屉访问核验、动态注册及已有页面补装。
// [POS]: 后台站点权限回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
const { modules: { access, registry } } = await loadModuleGraph({ modules: {
  access: new URL("../../extension/src/background/site_access.ts", import.meta.url),
  registry: new URL("../../extension/src/siteRegistry.ts", import.meta.url),
} });
function environment() {
  const scripts = new Map();
  const listeners = {};
  let granted = false;
  const matches = ["https://fixture.invalid/*"];
  const runtime = { runtime: { getManifest: () => ({ optional_host_permissions: matches,
    content_scripts: [{ matches: ["https://www.youtube.com/*"], js: ["content-scripts/generated.js"], run_at: "document_start" }] }),
    onStartup: { addListener: (fn) => { listeners.startup = fn; } } },
    permissions: { contains: ({ origins }, callback) => callback(origins.includes(matches[0]) ? granted : true),
      onAdded: { addListener: (fn) => { listeners.added = fn; } }, onRemoved: { addListener: (fn) => { listeners.removed = fn; } } },
    scripting: { getRegisteredContentScripts: async () => [...scripts.values()], registerContentScripts: async (values) => {
      for (const value of values) scripts.set(value.id, value);
    }, unregisterContentScripts: async ({ ids }) => { for (const id of ids) scripts.delete(id); } } };
  const create = (optionalSites = [{ id: "fixture", matches }], readEnabled) => access.createSiteAccess({
    runtime,
    optionalSites, readEnabled,
    currentTabUrl: async () => "",
    isAllowedSender: (sender) => sender.id === "own",
  });
  return { runtime, scripts, listeners, create, setGranted: (value) => { granted = value; } };
}
test("optional access follows the live site preference and permission without requesting a grant", async () => {
  const env = environment();
  let enabled = {};
  const service = env.create(undefined, async () => enabled);
  env.setGranted(true);
  assert.equal(await service.hasOptionalAccess("fixture"), false);
  enabled = { fixture: true };
  assert.equal(await service.hasOptionalAccess("fixture"), true);
  assert.equal(await service.hasOptionalAccess("unlisted"), false);
  env.setGranted(false);
  assert.equal(await service.hasOptionalAccess("fixture"), false);
  env.setGranted(true);
  enabled = { fixture: false };
  assert.equal(await service.hasOptionalAccess("fixture"), false);
  assert.equal(env.scripts.size, 0);
});

test("denied optional site does not register; grant registers build script; revoke and restart remove stale registration", async () => {
  const env = environment();
  const service = env.create();
  assert.equal((await service.refresh()).sites.find((site) => site.siteId === "fixture").granted, false);
  assert.equal(env.scripts.size, 0);
  env.setGranted(true);
  await service.refresh();
  assert.deepEqual(Array.from(env.scripts.values(), (script) => [...script.js]), [["content-scripts/generated.js"]]);
  env.setGranted(false);
  service.install();
  env.listeners.removed();
  await service.refresh();
  assert.equal(env.scripts.size, 0);
  env.scripts.set("bilayer-site-fixture", { id: "bilayer-site-fixture", matches: ["https://fixture.invalid/*"] });
  await env.create().refresh();
  assert.equal(env.scripts.size, 0);
});
test("static three sites and unapproved declarations never register; page authorization guards queries", async () => {
  const env = environment();
  env.setGranted(true);
  const service = env.create([{ id: "youtube", matches: ["https://www.youtube.com/*"] }, { id: "unapproved", matches: ["https://unapproved.invalid/*"] }]);
  const state = await service.handle({}, { id: "own" });
  assert.deepEqual(Array.from(state.sites, (site) => site.siteId), ["netflix", "youtube", "bilibili"]);
  assert.equal(state.sites.every((site) => site.registration === "static" && site.granted), true);
  assert.equal(env.scripts.size, 0);
  assert.equal((await service.handle({}, { id: "foreign" })).errorCode, "configuration");
});

test("matchPatternCoveredBy allows strict HTTPS hosts under https://*/* and rejects unsafe patterns", () => {
  const wildcard = new Set(["https://*/*"]);
  assert.equal(access.matchPatternCoveredBy("https://www.disneyplus.com/*", wildcard), true);
  assert.equal(access.matchPatternCoveredBy("https://www.coursera.org/*", wildcard), true);
  assert.equal(access.matchPatternCoveredBy("http://www.coursera.org/*", wildcard), false);
  assert.equal(access.matchPatternCoveredBy("<all_urls>", wildcard), false);
  assert.equal(access.matchPatternCoveredBy("https://*/*", wildcard), true);
  assert.equal(access.matchPatternCoveredBy("https://*.example.com/*", wildcard), false);
  assert.equal(access.matchPatternCoveredBy("https://user@example.com/*", wildcard), false);
  assert.equal(access.matchPatternCoveredBy("https://example.com:8443/*", wildcard), false);
  assert.equal(access.matchPatternCoveredBy("https://www.coursera.org/*", new Set(["http://*/*"])), false);
});

test("optional HTTPS site registers dynamically when manifest declares https://*/* optional permission", async () => {
  const scripts = new Map();
  let granted = false;
  const matches = ["https://www.coursera.org/*"];
  const runtime = {
    runtime: {
      getManifest: () => ({
        optional_host_permissions: ["https://*/*"],
        content_scripts: [{ matches: ["https://www.youtube.com/*"], js: ["content-scripts/generated.js"], run_at: "document_start" }],
      }),
    },
    permissions: {
      contains: ({ origins }, callback) => callback(origins.includes(matches[0]) ? granted : true),
      onAdded: { addListener: () => {} },
      onRemoved: { addListener: () => {} },
    },
    scripting: {
      getRegisteredContentScripts: async () => [...scripts.values()],
      registerContentScripts: async (values) => {
        for (const value of values) scripts.set(value.id, value);
      },
      unregisterContentScripts: async ({ ids }) => {
        for (const id of ids) scripts.delete(id);
      },
    },
  };
  const service = access.createSiteAccess({
    runtime,
    optionalSites: [{ id: "coursera", matches }],
    currentTabUrl: async () => "",
    isAllowedSender: (sender) => sender.id === "own",
  });
  assert.equal((await service.refresh()).sites.find((s) => s.siteId === "coursera").granted, false);
  assert.equal(scripts.size, 0);
  granted = true;
  const state = await service.refresh();
  const coursera = state.sites.find((s) => s.siteId === "coursera");
  assert.equal(coursera.granted, true);
  assert.equal(coursera.registration, "dynamic");
  assert.equal(scripts.has("bilayer-site-coursera"), true);
});


test("a host grant alone does not opt in; activation attaches only matching top frames and can restart", async () => {
  const env = environment();
  env.setGranted(true);
  const calls = [];
  const prefs = {};
  env.runtime.tabs = { query: async () => [
    { id: 7, url: "https://fixture.invalid/watch" },
    { id: 8, url: "https://fixture.invalid.attacker.org/" }, { id: 9 },
  ] };
  const styles = [];
  const manifest = env.runtime.runtime.getManifest();
  manifest.content_scripts[0].css = ["content-scripts/generated.css"];
  env.runtime.runtime.getManifest = () => manifest;
  env.runtime.scripting.insertCSS = async (params) => styles.push(JSON.parse(JSON.stringify(params)));
  env.runtime.scripting.executeScript = async (params) => calls.push(JSON.parse(JSON.stringify(params)));
  const service = env.create(undefined, async () => prefs);
  await service.refresh();
  assert.equal(env.scripts.size, 0);
  assert.equal(calls.length, 0);
  prefs.fixture = true;
  await service.refresh();
  await service.refresh();
  assert.deepEqual(styles, [{ target: { tabId: 7, frameIds: [0] }, files: ["content-scripts/generated.css"] }]);
  assert.deepEqual(calls, [{ target: { tabId: 7, frameIds: [0] }, files: ["content-scripts/generated.js"] }]);
  assert.equal(env.scripts.get("bilayer-site-fixture").allFrames, false);
  env.setGranted(false);
  await service.refresh();
  assert.equal(env.scripts.size, 0);
  env.setGranted(true);
  await service.refresh();
  assert.equal(calls.length, 2);
  env.scripts.clear();
  await env.create(undefined, async () => prefs).refresh();
  assert.equal(calls.length, 3);
  prefs.fixture = false;
  await service.refresh();
  assert.equal(env.scripts.size, 0);
});

test("wildcard grants never become dynamic match patterns and page bridges stay out of optional tabs", async () => {
  const env = environment();
  env.setGranted(true);
  const manifest = env.runtime.runtime.getManifest();
  manifest.content_scripts.unshift({ matches: ["https://www.youtube.com/*"], world: "MAIN", js: ["bridge.js"] });
  manifest.optional_host_permissions = ["https://*/*"];
  env.runtime.runtime.getManifest = () => manifest;
  await env.create([{ id: "wild", matches: ["https://*/*"] },
    { id: "fixture", matches: ["https://fixture.invalid/*"] }]).refresh();
  assert.deepEqual([...env.scripts.keys()], ["bilayer-site-fixture"]);
  assert.deepEqual([...env.scripts.get("bilayer-site-fixture").js], ["content-scripts/generated.js"]);
});

test("Vimeo frame receives only its own access flag and loses it on revocation", async () => {
  const env = environment();
  const origin = "https://player.vimeo.com";
  const matches = [origin + "/*"];
  const manifest = env.runtime.runtime.getManifest();
  manifest.optional_host_permissions = matches;
  env.runtime.runtime.getManifest = () => manifest;
  env.runtime.runtime.id = "own";
  let granted = true;
  env.runtime.permissions.contains = (query, done) => done(granted);
  const service = env.create([{ id: "vimeo", allFrames: true, matches }], async () => ({ vimeo: true }));
  const sender = { id: "own", tab: { id: 4 }, frameId: 9, origin, url: origin + "/video/42" };
  const check = (patch = {}) => service.handle({ type: "BILAYER_GET_CONTENT_SITE_ACCESS" }, { ...sender, ...patch });
  await service.refresh();
  const script = env.scripts.get("bilayer-site-vimeo");
  assert.equal(script.allFrames, true);
  assert.deepEqual([...script.matches], matches);
  await service.refresh();
  assert.equal(env.scripts.get(script.id), script);
  assert.equal((await check()).granted, true);
  for (const patch of [{ frameId: -1 }, { frameId: 0 }, { frameId: undefined }, { origin: "null" },
    { id: "other" }, { tab: { id: 4, incognito: true } }, { url: origin + "/video/42/config" },
    { url: "https://www.ted.com/talks/test", origin: "https://www.ted.com" }]) {
    assert.equal((await check(patch)).errorCode, "configuration");
  }
  granted = false;
  await service.refresh();
  assert.equal(env.scripts.size, 0);
  assert.equal((await check()).granted, false);
});

test("privacy-enhanced YouTube embeds register only after their own grant and follow the YouTube switch", async () => {
  const env = environment();
  const origin = "https://www.youtube-nocookie.com";
  const manifest = env.runtime.runtime.getManifest();
  manifest.optional_host_permissions = ["https://*/*"];
  env.runtime.runtime.getManifest = () => manifest;
  env.runtime.runtime.id = "own";
  const allowed = new Set(["https://www.youtube.com/*"]);
  env.runtime.permissions.contains = ({ origins }, done) => done(origins.every((value) => allowed.has(value)));
  const attached = [];
  const queries = [];
  env.runtime.tabs = { query: async ({ url }) => {
    queries.push(url && [...url]);
    return url ? [{ id: 7, url: origin + "/embed/abcdefgh" }] : [{ id: 7 }, { id: 8, url: "https://blog.invalid/post" }];
  }, sendMessage: async (...args) => { notices.push(JSON.parse(JSON.stringify(args))); } };
  const notices = [];
  env.runtime.scripting.executeScript = async ({ target }) => attached.push(target.tabId);
  const prefs = { youtube: true };
  const create = () => env.create(registry.optionalSiteSpecs(), async () => prefs);
  const service = create();
  const state = async (from = service) => {
    const entry = (await from.refresh()).sites.find((site) => site.siteId === "youtube-nocookie");
    return [entry.granted, entry.registration];
  };
  const frame = (host) => service.handle({ type: "BILAYER_GET_CONTENT_SITE_ACCESS" },
    { id: "own", tab: { id: 8 }, frameId: 3, origin: host, url: host + "/embed/abcdefgh" });

  assert.deepEqual(await state(), [false, "permission_denied"]);
  assert.deepEqual([...env.scripts.keys()], []);
  assert.equal((await frame(origin)).granted, false);
  assert.equal((await frame("https://www.youtube.com")).errorCode, "configuration", "standard embeds need no extra grant");

  allowed.add(origin + "/*");
  assert.deepEqual(await state(), [true, "dynamic"]);
  const script = env.scripts.get("bilayer-site-youtube-nocookie");
  assert.deepEqual([...script.matches], [origin + "/embed/*"]);
  assert.equal(script.allFrames, true);
  assert.deepEqual(attached, [7]);
  assert.deepEqual(queries, [[origin + "/embed/*"]]);
  await service.refresh();
  assert.equal(env.scripts.get(script.id), script, "an unchanged grant keeps the registered script");
  assert.equal((await frame(origin)).granted, true);

  prefs.youtube = false;
  assert.deepEqual(await state(), [true, "disabled"]);
  assert.equal(env.scripts.size, 0);
  assert.equal((await frame(origin)).granted, false);
  prefs.youtube = true;
  await service.refresh();
  assert.equal(env.scripts.size, 1);

  // 后台重启后收到撤权：注册表仍记得子帧脚本，通知要到达文章里的嵌入帧。
  const restarted = create();
  restarted.install();
  allowed.delete(origin + "/*");
  env.listeners.removed();
  await restarted.refresh();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(env.scripts.size, 0);
  assert.deepEqual(notices, [7, 8].map((id) => [id, { type: "BILAYER_CONTENT_SITE_ACCESS_CHANGED" }]));
});
