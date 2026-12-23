import assert from "node:assert/strict";
import { test } from "vitest";
import { createIndexedDBHarness } from "./helpers/indexeddb-harness.mjs";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
import { auditIdentityKey, auditMediaId, cacheCue, loadCacheStore } from "./invariant-cache-port.mjs";

test("E31 successful clear and old lease commits in either transaction creation order", async () => {
  let count = 0;
  for (const mode of ["local", "session"]) for (const leading of ["clear", "commit"]) for (const scope of ["all", "episode", "other"]) {
    const started = [];
    const blocked = Promise.withResolvers(), bothCreated = Promise.withResolvers();
    let track = false;
    const harness = createIndexedDBHarness({ beforeTransaction({ stores }) {
      if (!track || !stores.includes("meta")) return;
      started.push(stores.includes("cacheSources") ? "clear" : "commit");
      if (started.length === 2) bothCreated.resolve();
      if (started.length === 1) return blocked.promise;
    } });
    const store = await loadCacheStore(harness.indexedDB);
    const settings = { mode, maxBytes: 0, retentionDays: 0 };
    const old = await store.generation(auditMediaId);
    assert.equal((await store.commitCue(cacheCue(old, "old"), settings)).ok, true);
    const commit = () => store.commitCue({ ...cacheCue(old, "leased"), replaceExisting: true }, settings);
    const clear = () => store.clear(scope === "all" ? undefined : scope === "episode" ? auditMediaId : "netflix:43");
    track = true;
    const order = leading === "clear" ? [clear, commit] : [commit, clear];
    const operations = order.map((operation) => operation());
    await bothCreated.promise;
    blocked.resolve();
    const results = await Promise.all(operations);
    track = false;
    assert.deepEqual(started, leading === "clear" ? ["clear", "commit"] : ["commit", "clear"]);
    const [cleared, committed] = leading === "clear" ? results : [...results].reverse();
    assert.equal(cleared.ok, true);
    assert.equal(committed.ok, leading === "commit" || scope === "other");
    if (!committed.ok) assert.equal(committed.reason, "stale_generation");
    const fresh = await store.generation(auditMediaId);
    assert.deepEqual({ ...fresh }, { global: old.global + Number(scope === "all"), episode: old.episode + Number(scope === "episode") });
    const rows = await store.readCues(auditIdentityKey, settings);
    assert.deepEqual(Array.from(rows, (row) => row.text), scope === "other" ? ["leased"] : []);
    assert.equal((await store.commitCue({ ...cacheCue(fresh, "fresh"), replaceExisting: true }, settings)).ok, true);
    assert.deepEqual(Array.from(await store.readCues(auditIdentityKey, settings), (row) => row.text), ["fresh"]);
    count++;
  }
  console.log(JSON.stringify({ id: "E31", count }));
});

test("E32 model discovery ignores out-of-generation successes and failures", async () => {
  const replies = new Map();
  const { modules: { discovery } } = await loadModuleGraph({ modules: {
    discovery: new URL("../../ui/src/settings/services/useModelDiscovery.ts", import.meta.url),
  }, stubs: [{ specifier: "@/lib/runtime", code: "export function listModels(request) { return requestModels(request); }" }],
  globals: { requestModels: ({ id }) => replies.get(id).promise } });
  const run = (discoveryState, id) => {
    replies.set(id, Promise.withResolvers());
    return discoveryState.run({ id });
  };
  const response = (id, ok) => ok ? { ok, models: [id] } : { ok, errorCode: "unavailable" };
  let count = 0;
  for (const prior of [false, true]) for (const current of [false, true]) for (const schedule of ["prior", "current", "reset"]) {
    const state = discovery.useModelDiscovery();
    const old = run(state, "old");
    const latest = run(state, "current");
    if (schedule === "reset") state.reset();
    const order = schedule === "prior" ? [["old", prior], ["current", current]] : [["current", current], ["old", prior]];
    for (const [id, accepted] of order) replies.get(id).resolve(response(id, accepted));
    assert.equal(await old, false);
    assert.equal(await latest, schedule !== "reset" && current);
    assert.equal(state.fetching.value, false);
    assert.equal(state.completed.value, schedule !== "reset" && current);
    assert.deepEqual(Array.from(state.models.value), schedule !== "reset" && current ? ["current"] : []);
    assert.equal(Boolean(state.failureKey.value), schedule !== "reset" && !current);
    count++;
  }
  console.log(JSON.stringify({ id: "E32", count }));
});
