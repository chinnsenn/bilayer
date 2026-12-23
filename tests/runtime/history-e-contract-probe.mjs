import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";

const source = (path) => new URL(`../../${path}`, import.meta.url);
const cases = {
  async D159() {
    const { modules } = (await prepareModuleGraph({ modules: {
      navigation: source("extension/src/background/settings_navigation.ts"),
      senderContext: source("extension/src/background/sender_context.ts"),
      runtime: source("ui/src/lib/runtime.ts"),
      playback: source("ui/src/settings/usage/currentPlayback.ts"),
    } })).run({
      browser: { runtime: { sendMessage: (message) => navigation.handleTabProxy(message, sender) } },
      setTimeout(fn, ms) { timers.set(++next, { fn, at: now + ms }); return next; },
      clearTimeout: (id) => timers.delete(id),
    });
    let now = 0, next = 0;
    const timers = new Map(), requests = [], observations = [], replies = new Map(), queryCallbacks = [];
    let holdQueries = true;
    const urls = new Map([42, 43, 44].map(id => [id, `https://www.netflix.com/watch/${id}`]));
    const stateFor = id => ({ url: `https://www.netflix.com/watch/${id}`, contextKey: `netflix:${id}`, siteId: "netflix",
      mediaId: `netflix:${id}`, playbackDiagnostics: { source: "site", cue: null, inFlight: 0, failure: null, retryAt: null } });
    const chrome = {
      runtime: { id: "history-e", getURL: (path) => `moz-extension://history-e/${path}` },
      tabs: {
        async get(id) { return { id, url: urls.get(id) }; },
        query(_query, callback) {
          if (holdQueries) queryCallbacks.push(callback);
          else callback([]);
        },
        sendMessage(id, { type }, callback) {
          requests.push([id, type]);
          replies.set(id, callback);
        },
      },
    };
    const sender = { id: chrome.runtime.id, url: chrome.runtime.getURL("settings.html"), frameId: 0 };
    const navigation = modules.navigation.createSettingsNavigation({ runtime: chrome,
      senderContext: modules.senderContext.createSenderContext({ runtime: chrome }), diagnostics: {} });
    const read = modules.runtime.getTabState(42).then(state => observations.push(state?.contextKey ?? null));
    const reload = modules.runtime.reloadTab(45).then(reply => observations.push(reply?.ok ?? false));
    const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
    async function advance(ms) {
      now = ms;
      for (const [id, timer] of timers) if (timer.at <= now) { timers.delete(id); timer.fn(); }
      await flush();
    }
    await advance(599);
    assert.deepEqual(observations, []);
    await advance(600);
    const atDeadline = [...observations];
    const late = replies.get(42);
    const retry = modules.runtime.getTabState(42);
    replies.get(42)(stateFor(42));
    const recovered = await retry;
    assert.equal(recovered?.mediaId, "netflix:42");
    late(stateFor(44));
    replies.get(45)({ ok: true });
    await Promise.all([read, reload]);
    const navigated = modules.runtime.getTabState(43);
    urls.set(43, "https://www.netflix.com/watch/44");
    replies.get(43)(stateFor(43));
    const stale = await navigated;
    const active = { tabId: 43, url: urls.get(43) };
    assert.equal(modules.playback.resolveCurrentPlayback([{ ...active, state: stateFor(43) }]).kind, "none");
    assert.equal(modules.playback.resolveCurrentPlayback([{ ...active, state: stateFor(44) }]).kind, "playback");
    assert.deepEqual(requests, [[42, "BILAYER_GET_STATE"], [45, "BILAYER_RELOAD"], [42, "BILAYER_GET_STATE"], [43, "BILAYER_GET_STATE"]]);
    const result = { atDeadline, afterLateReplyAndReload: observations, recovered: recovered.mediaId, stale };
    assert.deepEqual(result, { atDeadline: [null], afterLateReplyAndReload: [null, true], recovered: "netflix:42", stale: null });
    assert.equal(timers.size, 0);
    const queryOutcome = [];
    const query = modules.runtime.queryActiveTabs({ throwOnFailure: true }).then(
      () => queryOutcome.push("returned tabs"), () => queryOutcome.push("query failed"),
    );
    assert.equal(queryCallbacks.length, 4, "enumeration is bounded across all four queries");
    await advance(1199);
    assert.deepEqual(queryOutcome, []);
    await advance(1200);
    assert.deepEqual(queryOutcome, ["query failed"]);
    holdQueries = false;
    assert.equal((await modules.runtime.queryActiveTabs({ throwOnFailure: true })).length, 0);
    for (const reply of queryCallbacks) reply([{ id: 43, url: urls.get(43) }]);
    await query;
    assert.deepEqual(queryOutcome, ["query failed"]);
    assert.equal(timers.size, 0);
    console.log(JSON.stringify({ ...result, queryOutcome, subsequentQuery: "empty" }));
  },
  async D173() {
    const { modules } = (await prepareModuleGraph({ modules: { reasons: source("ui/src/settings/usage/reasons.ts") } })).run();
    const values = [undefined, null, -1, 0, 1, 2, 0.5, "2", NaN, Infinity];
    const failures = [];
    for (const locale of ["en", "zh_CN"]) {
      const messages = JSON.parse(readFileSync(source(`extension/locales/${locale}.json`), "utf8"));
      const t = (key, args = {}) => messages[key].replace(/\{\{(\w+)\}\}/g, (_, name) => args[name]);
      for (const expectedCount of values) for (const receivedCount of values) for (const detail of [false, true]) {
        const record = { id: 1, failure: { reason: "items_mismatch", errorCode: "invalid_response", expectedCount, receivedCount },
          request: { body: "request-body-marker" }, response: { body: "provider-body-marker" } };
        const known = [0, 1, 2];
        const includeCounts = known.includes(expectedCount) && (detail && receivedCount == null
          || known.includes(receivedCount) && expectedCount !== receivedCount);
        const expected = messages.diagnosticsReason_items_mismatch + (includeCounts
          ? ` ${t("diagnosticsItemCounts", { p1: expectedCount, p2: receivedCount ?? "—" })}` : "")
          + (detail ? " (invalid_response · items_mismatch)" : "");
        const actual = modules.reasons.describeFailure(record, t, detail);
        assert.doesNotMatch(actual, /(?:request|provider)-body-marker/);
        if (actual !== expected) failures.push({ locale, detail, expectedCount: String(expectedCount), receivedCount: String(receivedCount), actual, expected });
      }
    }
    if (failures.length) console.log(JSON.stringify({ failingCases: failures.length,
      examples: failures.filter(row => !row.detail && row.locale === "en" && row.expectedCount === "2" && ["null", "-1", "2", "0.5"].includes(row.receivedCount)) }, null, 2));
    assert.equal(failures.length, 0, "only a valid difference or an explicitly unknown received count in detail may render cardinality");
    console.log(`D173 ${2 * values.length ** 2 * 2} bilingual summary/detail combinations passed.`);
  },
};
const id = process.argv[2];
assert.ok(Object.hasOwn(cases, id), `usage: node tests/runtime/history-e-contract-probe.mjs ${Object.keys(cases).join("|")}`);
await cases[id]();
