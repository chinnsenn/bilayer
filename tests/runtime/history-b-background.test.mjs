import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, test, vi } from "vitest";
import { createSenderContext } from "../../extension/src/background/sender_context";
import { createSettingsNavigation } from "../../extension/src/background/settings_navigation";
import { customStyleGuide } from "../../extension/src/background/background_settings";
import { createContextTransport } from "../../extension/src/content/extensionTransport";
import { availableLanguages, createTranslator } from "../../extension/src/i18n";
import { defaultTranslationPrompt } from "../../extension/src/settingsDefaults";
import { systemClock } from "../../extension/src/systemClock";
import { translationCacheSourceId } from "../../extension/src/translationCacheKey";
import { describeConnectionTest } from "../../ui/src/settings/services/diagnostics";
import { browserCompatParams } from "../../ui/src/settings/about/aboutModel";
import { hasSiteAccess, needsAuthorization, requestSiteAccess } from "../../ui/src/onboarding/environment";
import { loadSettings, readStoredSettings, writeSettings } from "../../ui/src/lib/storage";
import wxt from "../../wxt.config";
import { auditSafariApp } from "../../scripts/audit-safari-app.mjs";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";
import { createIndexedDBHarness, IDBKeyRange } from "./helpers/indexeddb-harness.mjs";
import { blockStream, createWorker, readinessRequest, sender, settingsSender, testProvider } from "./helpers/translationWorkerHarness.mjs";

const defer = () => Promise.withResolvers();
const serviceGraph = await prepareModuleGraph({
  modules: {
    service: new URL("../../ui/src/settings/services/serviceDialog.ts", import.meta.url),
    providers: new URL("../../ui/src/settings/services/providerOps.ts", import.meta.url),
  },
  plugins: [{ name: "history-b-settings-alias", resolveId(id) {
    return id.startsWith("@/") ? fileURLToPath(new URL(`../../ui/src/${id.slice(2)}.ts`, import.meta.url)) : null;
  } }],
});
afterEach(() => vi.unstubAllGlobals());

test("D039 6960beac ea8ad461 23bb8ffd d18e18ef c028191e host APIs preserve receivers and settle once across channel schedules", async () => {
  for (const channels of [["callback"], ["promise"], ["callback", "promise"], ["promise", "callback"]]) {
    for (const fail of [false, true]) {
      const completions = [];
      const host = { id: "history-runtime", lastError: null, sendMessage(message, callback) {
        assert.equal(this, host);
        assert.equal(message.id, 9);
        completions.push(callback);
        return channels.includes("promise") ? pending.promise : undefined;
      } };
      const pending = defer();
      const settlements = [];
      const loss = [];
      const send = createContextTransport({ runtime: host }, { disposed: () => false, lost: () => loss.push(true) });
      send({ id: 9 }, (reply, error) => settlements.push([reply, error?.message]));
      for (const [i, channel] of channels.entries()) {
        const invalidated = i === 0 && fail;
        if (channel === "promise") {
          if (invalidated) pending.reject(Error("Extension context invalidated."));
          else pending.resolve(channel);
        } else {
          host.lastError = invalidated ? { message: "Extension context invalidated." } : null;
          completions[0](channel);
          host.lastError = null;
        }
        await Promise.resolve();
      }
      assert.deepEqual(settlements, [fail ? [undefined, "Extension context invalidated."] : [channels[0], undefined]]);
      assert.equal(loss.length, Number(fail));
    }
  }
  const timers = new Map();
  const cleared = [];
  vi.stubGlobal("setTimeout", function (fn, delay) { assert.equal(this, globalThis); timers.set(delay, fn); return delay; });
  vi.stubGlobal("clearTimeout", function (id) { assert.equal(this, globalThis); cleared.push(id); timers.delete(id); });
  for (const delay of [0, 1, 2999]) {
    assert.equal(systemClock.setTimeout(() => {}, delay), delay);
    systemClock.clearTimeout(delay);
  }
  assert.deepEqual(cleared, [0, 1, 2999]);
  assert.equal(timers.size, 0);
});

function navigationFixture({ activate = "ok", focus = "ok", fallback = "ok", oldRouteGate } = {}) {
  const calls = [], stored = {};
  const origin = "chrome-extension://hist/";
  const runtime = {
    runtime: { id: "hist", getURL: (path) => origin + path },
    storage: { session: {
      get(keys, callback) { callback(Object.fromEntries(keys.map((key) => [key, stored[key]]))); },
      set(values, callback) { Object.assign(stored, values); callback?.(); },
    } },
    tabs: {
      async get(id) { if (id === 1 && oldRouteGate) await oldRouteGate.promise; return { url: `https://www.netflix.com/watch/${id}` }; },
      async update(id, patch) { calls.push(["activate", id, patch]); if (activate === "reject") throw Error("closed tab"); },
      async create({ url }) { calls.push(["create", url]); if (fallback === "reject") throw Error("blocked"); },
      sendMessage(_id, { tab }, reply) { reply({ ok: true, tab }); },
    },
    windows: {
      async getAll() { return [{ id: 41, tabs: [{ id: 13, url: "https://example.invalid/" }, { id: 29, url: origin + "settings.html?tab=ai" }] }]; },
      async update(id, patch) { calls.push(["focus", id, patch]); if (focus === "reject") throw Error("closed window"); },
    },
  };
  if (activate === "missing") delete runtime.tabs.update;
  const senderContext = createSenderContext({ runtime, bilibiliService: {} });
  return { calls, navigation: createSettingsNavigation({ runtime, senderContext, diagnostics: {} }),
    settings: { id: "hist", url: origin + "settings.html" }, sender(id) { const url = `https://www.netflix.com/watch/${id}`; return { id: "hist", url, frameId: 0, tab: { id, url } }; } };
}

test("D039 6960beac ea8ad461 23bb8ffd d18e18ef c028191e Firefox Promise storage retains the native receiver for reads and writes", async () => {
  for (const fail of ["none", "read", "write"]) for (const language of ["ja", "zh-Hant"]) {
    const stored = { myLanguage: "en", primaryCenterY: 43 };
    const calls = [];
    const local = {
      async get(keys) {
        assert.equal(this, local);
        assert.equal(arguments.length, 1);
        calls.push("read");
        if (fail === "read") throw Error("storage read failed");
        return Object.fromEntries(keys.filter((key) => Object.hasOwn(stored, key)).map((key) => [key, stored[key]]));
      },
      async set(patch) {
        assert.equal(this, local);
        assert.equal(arguments.length, 1);
        calls.push("write");
        if (fail === "write") throw Error("storage write failed");
        Object.assign(stored, patch);
      },
    };
    vi.stubGlobal("browser", { storage: { local } });
    vi.stubGlobal("chrome", { get storage() { assert.fail("Firefox storage must use browser"); } });
    if (fail === "read") await assert.rejects(readStoredSettings(["myLanguage"]), /storage read failed/);
    else assert.equal((await loadSettings()).myLanguage, "en");
    if (fail === "write") await assert.rejects(writeSettings({ myLanguage: language }), /storage write failed/);
    else await writeSettings({ myLanguage: language });
    assert.deepEqual(stored, { myLanguage: fail === "write" ? "en" : language, primaryCenterY: 43 });
    assert.deepEqual(calls, ["read", "write"]);
  }
});

test("D044 99c92037 settings reuse requires tab activation and stale source capture cannot override a newer open", async () => {
  for (const activate of ["ok", "reject", "missing"]) for (const focus of ["ok", "reject"]) for (const fallback of ["ok", "reject"]) {
    const f = navigationFixture({ activate, focus, fallback });
    const result = await f.navigation.open({ tab: "ai" }, f.settings);
    const reuse = activate === "ok" && focus === "ok";
    if (activate !== "missing") assert.deepEqual(f.calls[0], ["activate", 29, { active: true }]);
    assert.equal(f.calls.some(([op]) => op === "focus"), activate === "ok");
    if (activate === "ok") assert.deepEqual(f.calls[1], ["focus", 41, { focused: true }]);
    assert.equal(f.calls.some(([op]) => op === "create"), !reuse);
    assert.deepEqual(result, reuse ? { ok: true, reused: true } : fallback === "ok" ? { ok: true, reused: false } : { ok: false, errorCode: "unavailable" });
  }
  for (const newest of [2, 3, 122]) {
    const gate = defer();
    const f = navigationFixture({ oldRouteGate: gate });
    const stale = f.navigation.open({}, f.sender(1));
    assert.equal((await f.navigation.open({}, f.sender(newest))).ok, true);
    gate.resolve();
    assert.deepEqual(await stale, { ok: false, errorCode: "context_changed" });
    assert.equal((await f.navigation.getSource(f.settings)).source.tabId, newest);
  }
});

test("D050 e2b0f449 reads and saves legacy drafts through the UI and background mutation boundaries", async () => {
  const stored = { ...testProvider, endpoint: "https://provider.invalid/v1/chat/completions" };
  for (const hasHeaders of [false, true]) for (const hasParameters of [false, true]) {
    const legacy = { ...stored, ...(hasHeaders ? { headers: [{ name: "X-Test", value: "synthetic" }] } : {}),
      ...(hasParameters ? { modelParameters: { temperature: 0.75, top_p: 0.5, max_tokens: 100 } } : {}) };
    const list = [legacy, { ...legacy, id: "neighbor" }];
    const before = structuredClone(list);
    const data = { providers: list, aiProviderId: stored.id };
    const worker = createWorker(async () => { assert.fail("editing must not send an upstream request"); }, data, true, data);
    const { modules } = serviceGraph.run({ chrome: { runtime: { sendMessage(message, reply) {
      void worker(message, settingsSender).then(reply);
    } } } });
    const normalized = modules.providers.selectedProvider(list, stored.id);
    const dialog = modules.service.useServiceDialog(() => "other");
    dialog.open(normalized);
    const expectedHeaders = hasHeaders ? [{ name: "x-test", value: "synthetic" }] : [];
    assert.deepEqual(structuredClone(dialog.draft.value.headers), expectedHeaders);
    assert.equal(dialog.draft.value.parameters.temperature, hasParameters ? "0.75" : "0.2");
    assert.equal(dialog.draft.value.model, legacy.model);
    dialog.update("name", "New display name");
    assert.deepEqual(list, before);
    assert.deepEqual(structuredClone(normalized.headers), expectedHeaders);
    assert.equal(await dialog.save(), true);
    assert.equal(data.providers[0].name, "New display name");
    assert.deepEqual(structuredClone(data.providers[0].headers), expectedHeaders);
    assert.equal(data.providers[1].id, before[1].id);
    assert.equal(data.providers[1].name, before[1].name);
    assert.equal(data.providers[1].credential, before[1].credential);
    dialog.close();
  }
});

test("D057 706e7f20 b0cee721 probe latency adds body time and excludes rejected attempts", async () => {
  const stream = await blockStream(["c1\t你好"]).text();
  for (const [head, body] of [[5, 10], [160, 4200], [1000, 20]]) for (const retry of [false, true]) for (const usable of [false, true]) {
    let now = 2000, attempts = 0;
    class Clock extends Date { static now() { return now; } }
    const worker = createWorker(async () => {
      attempts++;
      if (retry && attempts === 1) { now += 999; return new Response("busy", { status: 503 }); }
      now += head;
      return { ok: true, status: 200, headers: new Headers({ "content-type": "text/event-stream" }), async text() { now += body; return usable ? stream : "broken"; } };
    }, { aiProviderId: testProvider.id, providers: [testProvider] }, true, undefined, {}, { Date: Clock });
    const result = await worker.asSettings({ type: "BILAYER_TEST_PROVIDER", target: { kind: "saved", providerId: testProvider.id } });
    assert.equal(result.ok, usable, JSON.stringify([head, body, retry, usable, result]));
    assert.equal(result.latencyMs, usable ? head + body : undefined);
  }
  for (const [ms, key, passed] of [[undefined, "providerFailPrefix", false], [-1, "providerFailPrefix", false],
    [10000, "providerLatencySuitable", true], [10001, "providerLatencySlow", true], [19999, "providerLatencySlow", true],
    [20000, "providerLatencySlow", true], [20001, "providerLatencyTooSlow", false]]) {
    const copy = describeConnectionTest({ ok: true, latencyMs: ms });
    assert.equal(copy.key, key, `probe copy at ${ms}ms`);
    assert.equal(copy.passed, passed, `save eligibility at ${ms}ms`);
  }
});

test("D057 706e7f20 b0cee721 waiting for another probe on the same endpoint cannot increase measured latency", async () => {
  for (const queuedMs of [50, 2000, 12000]) {
    let now = 2000, attempts = 0;
    const gate = defer(), enteredFirstFetch = defer();
    class Clock extends Date { static now() { return now; } }
    const worker = createWorker(async () => {
      if (++attempts === 1) { enteredFirstFetch.resolve(); await gate.promise; }
      else now += 127;
      return blockStream(["c1\t你好"]);
    }, { aiProviderId: testProvider.id, providers: [testProvider] }, true, undefined, {}, { Date: Clock });
    const probe = () => worker.asSettings({ type: "BILAYER_TEST_PROVIDER", target: { kind: "saved", providerId: testProvider.id } });
    const first = probe();
    await enteredFirstFetch.promise;
    const second = probe();
    try {
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(attempts, 1);
      now += queuedMs;
    } finally { gate.resolve(); }
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    assert.equal(b.latencyMs, 127);
  }
});

const cacheGraph = await prepareModuleGraph({ modules: {
  store: new URL("../../extension/src/background/translation_cache_store.ts", import.meta.url),
  commit: new URL("../../extension/src/background/translation_cache_commit.ts", import.meta.url),
} });

test("D058 febb489d persistent source registration uses the same bounded hash for an ordered Unicode corpus", async () => {
  const { indexedDB } = createIndexedDBHarness();
  const { store } = cacheGraph.run({ indexedDB, IDBKeyRange }).modules;
  for (const mediaId of ["netflix:41", "netflix:42"]) for (const texts of [["先頭", "終り🎬"], ["終り🎬", "先頭"]]) {
    const identity = { mediaId, sourceTrackKey: "human-ja", sourceLanguage: "ja", trackKind: "sdh", texts };
    const expected = await translationCacheSourceId(identity);
    const registration = await store.registerSource(identity, "local");
    assert.equal(registration.sourceId, expected);
    assert.equal((await store.source(expected)).mediaId, mediaId);
    assert.equal((await store.registerSource(identity, "local")).sourceId, expected);
  }
});

test("D059 d00a2ec1 current cache fences pre-clear writes by media and actual source across clear scopes", async () => {
  for (const scope of ["current", "other", "all"]) for (const sourceTrackKey of ["audio-ja", "audio-en"]) {
    const { indexedDB } = createIndexedDBHarness();
    const { store, commit } = cacheGraph.run({ indexedDB, IDBKeyRange }).modules;
    const provider = { ...testProvider, endpoint: "https://provider.invalid/v1/chat/completions", headers: [], modelParameters: {}, apiKind: "chat_completions" };
    const cache = commit.createTranslationCacheCommit({ settings: {} });
    const playback = { mediaId: "netflix:current", sourceTrackKey, sourceLanguage: "ja", targetLanguage: "zh-Hans", sourceVersion: "a".repeat(64) };
    const key = await commit.completeTranslationIdentity(playback, provider);
    const replacement = await commit.completeTranslationIdentity({ ...playback, sourceTrackKey: sourceTrackKey + "-new" }, provider);
    const old = await cache.prepare(key);
    const fresh = await cache.prepare(replacement);
    const pending = { id: "old", text: "旧句", blockId: "historical", generation: 4, planRevision: 7 };
    await store.clear(scope === "all" ? null : `netflix:${scope}`);
    const survives = scope === "other";
    assert.equal((await old.commit({ ...pending, identity: key })).ok, survives);
    assert.deepEqual(structuredClone(await cache.read(replacement)), []);
    assert.equal((await fresh.commit({ ...pending, identity: replacement })).ok, survives);
    const next = await cache.prepare(replacement);
    assert.equal((await next.commit({ ...pending, identity: replacement, id: "new", text: "新句" })).ok, true);
    assert.equal((await cache.read(key)).length, Number(survives));
    assert.ok((await cache.read(replacement)).some(({ id, text }) => id === "new" && text === "新句"));
  }
});

const locales = Object.fromEntries(availableLanguages.filter((code) => code !== "auto")
  .map((code) => [code, JSON.parse(readFileSync(new URL(`../../extension/locales/${code}.json`, import.meta.url), "utf8"))]));
async function localized(code) {
  const i18n = createTranslator();
  await i18n.initialize({ i18n: { getUILanguage: () => code === "en" ? "en-US" : "zh-CN" } }, {
    resources: (locale) => locales[locale], preference: code,
  });
  return i18n;
}

test("D063 4dd43f65 31fb7ce9 d618fdc7 6b38b9a6 About interpolation agrees with live Chrome and Firefox manifest minima", async () => {
  const chrome = wxt.manifest({ browser: "chrome" }).minimum_chrome_version;
  const firefox = wxt.manifest({ browser: "firefox" }).browser_specific_settings.gecko.strict_min_version;
  const safari = wxt.vite().build.target.find((target) => /^safari\d+$/.test(target)).slice("safari".length);
  const major = (version) => Number(version.split(".")[0]);
  for (const code of Object.keys(locales)) {
    const i18n = await localized(code);
    const result = i18n.t("aboutCompatSupported", browserCompatParams(code));
    const badges = Object.fromEntries([...result.matchAll(/(Safari|Chrome|Firefox) (\d+)/g)].map(([, browser, number]) => [browser, Number(number)]));
    assert.deepEqual(badges, { Safari: major(safari), Chrome: major(chrome), Firefox: major(firefox) });
    assert.match(result, /macOS 13\.3\+/);
    assert.doesNotMatch(result, /{{|\$[123]/);
  }
});

test("D063 4dd43f65 31fb7ce9 d618fdc7 6b38b9a6 Safari app audit enforces the advertised OS minimum for host and extension independently", () => {
  const root = mkdtempSync(join(tmpdir(), "bilayer-history-b-safari-"));
  try {
    const manifest = { manifest_version: 3, ...wxt.manifest({ browser: "safari" }) };
    const os = browserCompatParams("en").p1.match(/macOS (\d+\.\d+)\+/)[1];
    const [major, minor] = os.split(".").map(Number);
    const bundle = "dev.bilayer.history";
    const team = "HISTORYTEAM";
    const appPath = join(root, "Bilayer.app");
    const host = join(appPath, "Contents");
    const extension = join(host, "PlugIns", "Bilayer Extension.appex", "Contents");
    const outputDir = join(root, "output");
    const resources = join(extension, "Resources");
    mkdirSync(outputDir);
    mkdirSync(resources, { recursive: true });
    for (const dir of [outputDir, resources]) writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest));
    const plist = (identifier, minimum, extra = {}) => `<?xml version="1.0"?><plist version="1.0"><dict>${Object.entries({
      CFBundleIdentifier: identifier, CFBundleShortVersionString: manifest.version, CFBundleVersion: "42", LSMinimumSystemVersion: minimum, ...extra,
    }).map(([key, value]) => `<key>${key}</key><string>${value}</string>`).join("")}</dict></plist>`;
    for (const appFloor of [os, `${major}.${minor - 1}`, `${major}.${minor + 1}`]) for (const extensionFloor of [os, `${major}.${minor - 1}`, `${major + 1}.0`]) {
      writeFileSync(join(host, "Info.plist"), plist(bundle, appFloor, { SafariExtensionBundleIdentifier: `${bundle}.Extension` }));
      writeFileSync(join(extension, "Info.plist"), plist(`${bundle}.Extension`, extensionFloor));
      const run = () => auditSafariApp({ appPath, outputDir, expectedBundleId: bundle, expectedTeamId: team,
        readCodeSignature: () => `Authority=Apple Development: Fixture\nTeamIdentifier=${team}\n`,
        readEntitlements: () => `<key>com.apple.security.application-groups</key><array><string>${team}.${bundle}</string></array>`,
      });
      if (appFloor === os && extensionFloor === os) assert.equal(run().deploymentTarget, os);
      else assert.throws(run, appFloor !== os ? /host deployment target/ : /appex deployment target/);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("D064 0aa8fe21 2d428189 onboarding keeps per-site grant state and browser authorization mode independent", async () => {
  const supported = ["netflix", "youtube", "bilibili"];
  for (const engine of ["chrome", "firefox", "safari"]) for (let mask = 0; mask < 8; mask++) {
    const granted = new Set(supported.filter((_site, index) => mask & (1 << index)));
    const requested = [];
    const classify = (origins) => {
      assert.ok(origins.length > 0);
      const names = new Set(origins.map((origin) => supported.find((site) => origin.includes(`${site}.com/`))));
      assert.equal(names.size, 1);
      const [site] = names;
      assert.ok(supported.includes(site));
      return site;
    };
    const permission = {
      contains({ origins }, callback) { assert.equal(this, permission); const value = granted.has(classify(origins)); return callback ? callback(value) : Promise.resolve(value); },
      request({ origins }, callback) { assert.equal(this, permission); const site = classify(origins); requested.push(site); granted.add(site); return callback ? callback(true) : Promise.resolve(true); },
    };
    const api = { runtime: { getManifest: () => wxt.manifest({ browser: engine }) }, permissions: permission };
    vi.stubGlobal("navigator", { userAgent: engine === "safari" ? "Mac Safari" : engine === "chrome" ? "Chrome Safari" : "Firefox" });
    vi.stubGlobal("browser", engine === "firefox" ? api : undefined);
    vi.stubGlobal("chrome", api);
    assert.equal(needsAuthorization(), engine !== "chrome");
    assert.deepEqual(await Promise.all(supported.map(hasSiteAccess)), supported.map((site) => granted.has(site)));
    const missing = supported.filter((site) => !granted.has(site));
    for (const site of missing) {
      assert.equal(await requestSiteAccess(site), true);
      assert.deepEqual(await Promise.all(supported.map(hasSiteAccess)), supported.map((item) => granted.has(item)));
    }
    assert.deepEqual(requested, missing);
  }
});

test("D066 f51c5e14 missing and empty service catalogs stay unconfigured until an explicit first addition", async () => {
  for (const configuration of [{}, { providers: [] }, { providers: [], aiProviderId: "old" }]) {
    let requests = 0;
    const store = { ...configuration };
    const worker = createWorker(async () => { requests++; throw new Error("unexpected provider request"); }, configuration, true, store, {
      get(defaults, reply, data) {
        const values = Array.isArray(defaults) ? Object.fromEntries(defaults.filter((key) => Object.hasOwn(data, key)).map((key) => [key, data[key]]))
          : { ...defaults, ...data };
        reply(structuredClone(values));
      },
    });
    const before = await worker(readinessRequest, sender);
    assert.equal(before.configured, false);
    assert.equal(before.cacheIdentity, null);
    const port = worker.connectBlock();
    port.open({ identity: { providerId: "missing", model: "m", modelParametersKey: "{}" } });
    for (let attempt = 0; attempt < 100 && !port.disconnected; attempt++) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(port.messages.find(({ type }) => type === "block.failed")?.reason, "configuration");
    const provider = { ...testProvider, id: "explicit", endpoint: "https://provider.invalid/v1/chat/completions",
      apiKind: "chat_completions", streamMode: "auto", headers: [] };
    const added = await worker({ type: "BILAYER_MUTATE_PROVIDER", operation: { kind: "add", provider } }, settingsSender);
    assert.equal(added.ok, true);
    assert.equal((await worker(readinessRequest, sender)).cacheIdentity.providerId, provider.id);
    assert.equal(requests, 0);
  }
});

test("D068 086fc8a3 ff7ca292 cost and entry marks commute with the persisted demand budget", async () => {
  const identity = { mediaId: "netflix:42", contextKey: "netflix:42" };
  const context = { eligiblePlayback: true, hasHumanSubtitleInMyLanguage: false, providerConnected: false, shownThisPlayback: false };
  for (const initial of [0, 2, 3]) for (const first of ["demand", "cost", "entry"]) {
    const data = { guidance: { aiPromptCount: initial } };
    const makeWorker = () => createWorker(async () => assert.fail("guidance must stay local"), data, true, data);
    const worker = makeWorker();
    const demand = (facts = {}) => ({ type: "BILAYER_CLAIM_AI_PROMPT", ...identity, context: { ...context, ...facts } });
    const mark = (mark) => ({ type: "BILAYER_MARK_GUIDANCE", mark, ...identity });
    for (const facts of [{ providerConnected: true }, { shownThisPlayback: true }, { eligiblePlayback: false }]) {
      assert.equal((await worker(demand(facts), sender)).allowed, false);
    }
    const commands = { demand: demand(), cost: mark("aiCostAcknowledged"), entry: mark("entrySeen") };
    const order = [first, ...Object.keys(commands).filter((key) => key !== first)];
    const results = await Promise.all(order.map((key) => worker(commands[key], sender)));
    assert.ok(results.every(({ ok }) => ok));
    const grant = results[order.indexOf("demand")];
    assert.equal(grant.allowed, initial < 3);
    const restarted = makeWorker();
    const read = async () => (await restarted({ type: "BILAYER_READ_GUIDANCE" }, sender)).guidance;
    const reserved = await read();
    assert.deepEqual([reserved.aiPromptCount, reserved.aiCostAcknowledged, reserved.entrySeen], [initial, true, true]);
    if (grant.allowed) {
      const receipt = { type: "BILAYER_RECORD_AI_PROMPT_EXPOSURE", reservationId: grant.reservation.id, ...identity };
      assert.equal((await restarted(receipt, sender)).recorded, true);
    }
    const { aiPromptCount, aiCostAcknowledged, entrySeen } = await read();
    assert.deepEqual([aiPromptCount, aiCostAcknowledged, entrySeen], [Math.min(initial + 1, 3), true, true]);
  }
});

test("D068 086fc8a3 ff7ca292 reservations serialize across tabs and survive worker restart until release or expiry", async () => {
  let now = Date.UTC(2026, 10, 1);
  class Clock extends Date { static now() { return now; } }
  const store = { guidance: { aiPromptCount: 1 } };
  let fail = false;
  let holdRead = false;
  let readHeld;
  const launch = () => createWorker(async () => assert.fail("guidance must stay local"), store, true, store, {
    get(_defaults, _done, _store, read) {
      if (!holdRead) read();
      else readHeld = read;
    },
    set(patch, done) {
      if (fail) throw Error("storage fixture failed");
      Object.assign(store, structuredClone(patch));
      done();
    },
  }, { Date: Clock });
  let worker = launch();
  const identity = { mediaId: "netflix:42", contextKey: "netflix:42" };
  const claim = { type: "BILAYER_CLAIM_AI_PROMPT", ...identity, context: {
    eligiblePlayback: true, hasHumanSubtitleInMyLanguage: false, providerConnected: false, shownThisPlayback: false,
  } };
  const from = (id) => ({ ...sender, frameId: 0, tab: { ...sender.tab, id } });
  const request = (id) => worker(claim, from(id));
  const count = async () => (await worker({ type: "BILAYER_READ_GUIDANCE" }, from(1))).guidance.aiPromptCount;
  const settle = (id, reservation, exposure = true, overrides = {}) => worker({
    type: exposure ? "BILAYER_RECORD_AI_PROMPT_EXPOSURE" : "BILAYER_RELEASE_AI_PROMPT",
    ...identity, reservationId: reservation.id, ...overrides,
  }, from(id));
  fail = true;
  assert.equal((await request(1)).errorCode, "storage_unavailable");
  assert.equal(await count(), 1);
  fail = false;
  const [first, duplicate, second, excess] = await Promise.all([1, 1, 2, 3].map(request));
  assert.deepEqual([first, duplicate, second, excess].map(({ allowed }) => allowed), [true, false, true, false]);
  assert.equal(await count(), 1);
  worker = launch();
  assert.equal((await request(3)).retryable, true);
  assert.equal((await settle(3, first.reservation)).recorded, false);
  assert.equal((await settle(1, first.reservation, true, { contextKey: "netflix:99" })).recorded, false);
  assert.equal((await settle(1, first.reservation, false)).recorded, false);
  assert.equal((await settle(1, first.reservation)).recorded, false);
  const third = await request(3);
  assert.equal(third.allowed, true);
  fail = true;
  assert.equal((await settle(3, third.reservation)).errorCode, "storage_unavailable");
  assert.equal(await count(), 1);
  assert.equal((await request(4)).retryable, true);
  fail = false;
  now = third.reservation.displayUntil;
  assert.equal((await settle(3, third.reservation)).recorded, true, "a retry during receipt grace still records an earlier visible card");
  worker = launch();
  assert.equal((await settle(3, third.reservation)).recorded, true);
  assert.equal((await settle(3, third.reservation, false)).recorded, true);
  assert.equal(await count(), 2);
  now = second.reservation.expiresAt - 1;
  assert.equal((await request(4)).retryable, true);
  now++;
  assert.equal((await settle(2, second.reservation)).recorded, false);
  const last = await request(4);
  assert.equal(last.allowed, true);
  now = last.reservation.expiresAt - 1;
  holdRead = true;
  const receiptInTime = settle(4, last.reservation);
  await new Promise((done) => setImmediate(done));
  assert.equal(typeof readHeld, "function");
  now += 2;
  holdRead = false;
  readHeld();
  assert.equal((await receiptInTime).recorded, true, "storage delay cannot expire a receipt already received by the worker");
  assert.equal(await count(), 3);
  const denied = await request(5);
  assert.equal(denied.ok, true);
  assert.equal(denied.allowed, false);
  assert.equal(denied.retryable, undefined);
});

test("D071 8444be63 d5f52b5c 8ed61459 9c4a24a5 c3d0822a 48db22e6 locale switching preserves real UI resources and canonical style defaults", async () => {
  const keys = ["appearanceSubtitleFirst", "appearanceSubtitleSecond", "appearanceStageAria", "appearanceStageHint",
    "appearanceLongTextHint", "appearancePreviewUnitsLabel", "appearancePreviewControlsLabel", "appearancePreviewOfflineLabel",
    "promptAiDemand", "promptAiDemandHint", "promptAiDemandShort", "promptConnect", "promptConnectShort"];
  const i18n = await localized("en");
  const codes = Object.keys(locales);
  const text = (code, key, value) => {
    const template = locales[code][key];
    assert.ok(template?.trim(), `${code}/${key}`);
    const expected = template.replace(/{{\s*p1\s*}}/g, String(value));
    assert.equal(i18n.t(key, { p1: value }), expected);
    return expected;
  };
  for (const code of [...codes, ...codes.toReversed()]) {
    await i18n.changeLanguage(code);
    for (const key of keys) {
      const output = text(code, key, "日本語🎬");
      const stripped = output.replaceAll("日本語🎬", "");
      if (code === "ja") {
        assert.equal(/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(stripped), true, `${code}/${key}`);
      } else if (code === "ko") {
        assert.equal(/\p{Script=Hangul}/u.test(stripped), true, `${code}/${key}`);
      } else {
        assert.equal(/\p{Script=Han}/u.test(stripped), code === "zh_CN" || code === "zh_TW", `${code}/${key}`);
      }
    }
    for (const [latencyMs, tier, seconds] of [[50, "Suitable", "< 0.1"], [12300, "Slow", "12.3"], [20300, "TooSlow", "20.3"]]) {
      const copy = describeConnectionTest({ ok: true, latencyMs });
      assert.equal(copy.key, `providerLatency${tier}`);
      assert.deepEqual(copy.args, [seconds]);
      assert.ok(text(code, copy.key, copy.args[0]).includes(seconds));
    }
    assert.equal(i18n.t("historicalMissingCopyKey"), "historicalMissingCopyKey");
    for (const tag of code.startsWith("zh") ? ["zh_CN", "zh-CN", "zh-Hant"] : ["en", "en-GB", "en_US", "ja"]) {
      const prompt = defaultTranslationPrompt(tag);
      assert.equal(/\p{Script=Han}/u.test(prompt), code.startsWith("zh"));
      assert.equal(customStyleGuide(` ${prompt} `), "");
      assert.equal(customStyleGuide(`${prompt} + personal`), `${prompt} + personal`);
    }
  }
});
