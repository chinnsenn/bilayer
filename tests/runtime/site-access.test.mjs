import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
const { modules: { access } } = await loadModuleGraph({ modules: { access: new URL("../../extension/src/background/site_access.ts", import.meta.url) } });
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
  const create = (optionalSites = [{ id: "fixture", matches }]) => access.createSiteAccess({
    runtime,
    optionalSites,
    currentTabUrl: async () => "",
    isAllowedSender: (sender) => sender.id === "own",
  });
  return { scripts, listeners, create, setGranted: (value) => { granted = value; } };
}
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
