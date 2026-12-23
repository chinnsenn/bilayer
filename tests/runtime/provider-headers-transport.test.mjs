import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
async function setup({ failInstall = false, failPermission = false, mode = "dnr", respond = async () => new Response("ok") } = {}) {
  const rules = new Map([[740009, { id: 740009 }], [12, { id: 12 }]]);
  const calls = [];
  const runtime = { runtime: { getURL: (path) => `chrome-extension://bilayer/${path}` },
    permissions: { contains: async () => !failPermission }, declarativeNetRequest: {
      getSessionRules: async () => [...rules.values()], isRegexSupported: async () => ({ isSupported: true }),
      updateSessionRules: async ({ removeRuleIds = [], addRules = [] }) => {
        if (failInstall && addRules.length) throw Error("install failed");
        for (const id of removeRuleIds) rules.delete(id);
        for (const rule of addRules) rules.set(rule.id, rule);
      }
    } };
  const { modules: { transport: api } } = await loadModuleGraph({ modules: { transport: new URL("../../extension/src/background/provider_headers_transport.ts", import.meta.url) } });
  const transport = api.createProviderHeadersTransport({ runtime, userAgentTransport: mode, fetcher: async (url, options) => {
    calls.push({ url, options, rules: structuredClone([...rules.values()]) });
    await Promise.resolve();
    return respond(url, options);
  } });
  const snapshot = (ua) => api.providerSnapshot({ credential: "key", headers: ua === null ? [] : [{ name: "User-Agent", value: ua }] });
  return { api, transport, calls, rules, snapshot };
}
test("same endpoint serializes A / B / no UA without sharing rules; unrelated rules survive", async () => {
  const { transport, calls, rules, snapshot } = await setup();
  const url = "https://api.example/v1/chat/completions";
  await Promise.all(["A", "B", null].map((ua) => transport.request(url, "POST", snapshot(ua), { body: "{}", signal: new AbortController().signal })));
  assert.deepEqual(calls.map(({ rules }) => rules.find(({ id }) => id >= 740000)?.action.requestHeaders[0].value ?? null), ["A", "B", null]);
  for (const { rules } of calls.slice(0, 2)) {
    const condition = rules.find(({ id }) => id >= 740000).condition;
    assert.equal(new RegExp(condition.regexFilter).test(url), true);
    for (const other of [url + "/other", "https://apiXexample/v1/chat/completions"]) assert.equal(new RegExp(condition.regexFilter).test(other), false);
    assert.deepEqual(condition.initiatorDomains, ["bilayer"]);
    assert.deepEqual(condition.tabIds, [-1]);
    assert.deepEqual(condition.requestMethods, ["post"]);
  }
  assert.deepEqual([...rules.keys()], [12]);
});
for (const options of [{ failInstall: true }, { failPermission: true }, { mode: "unsupported" }]) test(`UA failure makes zero upstream requests ${JSON.stringify(options)}`, async () => {
  const { transport, calls, snapshot } = await setup(options);
  await assert.rejects(transport.request("https://api.example/models", "GET", snapshot("A"), { signal: new AbortController().signal }), /headers_unsupported|permission_denied/);
  assert.equal(calls.length, 0);
});
test("invalid snapshots reject without transport", async () => {
  const { api, calls } = await setup();
  assert.throws(() => api.providerSnapshot({ credential: "key", headers: [{ name: "Authorization", value: "bad" }] }), /configuration/);
  assert.equal(calls.length, 0);
});
test("onStage reports transport_queue before any dispatch, including while queued", async () => {
  const { transport, snapshot } = await setup();
  const url = "https://api.example/v1/chat/completions";
  const order = [];
  const signal = () => new AbortController().signal;
  await Promise.all(["A", "B"].map((ua) => transport.request(url, "POST", snapshot(ua), { signal: signal(),
    onStage: (stage) => order.push(`${ua}:${stage}`), beforeDispatch: async () => { order.push(`${ua}:beforeDispatch`); } })));
  assert.deepEqual(order, ["A:transport_queue", "B:transport_queue", "A:beforeDispatch", "B:beforeDispatch"]);
});

test("translation lane runs two concurrent requests and queues the third", async () => {
  const gates = new Map();
  let releaseA = () => {}, releaseB = () => {};
  const gate = (name) => new Promise((resolve) => {
    gates.set(name, resolve);
    if (name === "A") releaseA = resolve;
    if (name === "B") releaseB = resolve;
  });
  const { transport, calls, snapshot } = await setup({ respond: (_url, options) => options.body === "C" ? new Response("ok") : gate(options.body) });
  const url = "https://api.example/v1/chat/completions";
  const request = (body) => transport.request(url, "POST", snapshot("A"), { body, lane: "translation", signal: new AbortController().signal });
  const first = request("A"), second = request("B");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(calls.map(({ options }) => options.body), ["A", "B"]);
  const third = request("C");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(calls.map(({ options }) => options.body), ["A", "B"], "third request must wait for a translation slot");
  releaseA(new Response("ok"));
  await first;
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(calls.map(({ options }) => options.body), ["A", "B", "C"]);
  releaseB(new Response("ok"));
  await Promise.all([second, third]);
});

test("aborting while queued releases the queue slot instead of being stranded behind a stuck request", async () => {
  let releaseFirst;
  const firstResponse = new Promise((resolve) => { releaseFirst = resolve; });
  const { transport, snapshot } = await setup({ respond: (_url, options) => options.body === "first" ? firstResponse : new Response("ok") });
  const url = "https://api.example/v1/chat/completions";
  const stuck = transport.request(url, "POST", snapshot("A"), { body: "first", signal: new AbortController().signal });
  const queued = new AbortController();
  const second = transport.request(url, "POST", snapshot("B"), { body: "second", signal: queued.signal });
  // 等第二个请求确实排在第一个后面，再中止它。
  await new Promise((resolve) => setImmediate(resolve));
  queued.abort(new Error("prepare_timeout"));
  await assert.rejects(second, (error) => error.message === "prepare_timeout");
  // 被中止的排队请求不占槽：前一个请求结束后，第三个必须立即拿到位置而不是排在被中止者后面。
  const third = transport.request(url, "POST", snapshot("C"), { body: "third", signal: new AbortController().signal });
  releaseFirst(new Response("ok"));
  await stuck;
  const outcome = await Promise.race([third.then(() => "dispatched", () => "dispatched"), new Promise((resolve) => setTimeout(() => resolve("stranded"), 500))]);
  assert.equal(outcome, "dispatched");
});
