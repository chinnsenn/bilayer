import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
const { createTranslationDispatchCapacity } = (await loadModuleGraph({ modules: {
  capacity: new URL("../../extension/src/content/translation_dispatch_capacity.ts", import.meta.url),
} })).modules.capacity;
const flush = () => new Promise((resolve) => setImmediate(resolve));

test("leases occupy the sole slot until idempotent release; translations overtake annotations", async () => {
  const c = createTranslationDispatchCapacity(), order = [];
  const first = await c.acquire("annotation", () => true);
  const annotation = c.acquire("annotation", () => true).then((lease) => { order.push("annotation"); return lease; });
  const translation = c.acquire("translation", () => true).then((lease) => { order.push("translation"); return lease; });
  await flush(); assert.deepEqual(order, []);
  first.release();
  const t = await translation;
  assert.deepEqual(order, ["translation"]);
  first.release(); await flush(); assert.deepEqual(order, ["translation"]);
  t.release(); (await annotation).release();
  assert.deepEqual(order, ["translation", "annotation"]);
  c.dispose();
});

test("a configured limit admits that many leases and queues the rest", async () => {
  const c = createTranslationDispatchCapacity(2);
  const first = await c.acquire("translation", () => true);
  const second = await c.acquire("translation", () => true);
  assert.ok(first && second);
  let third = null;
  const pending = c.acquire("translation", () => true).then((lease) => { third = lease; });
  await flush();
  assert.equal(third, null);
  first.release();
  await flush();
  assert.ok(third);
  second.release();
  third.release();
  c.dispose();
  await pending;
});

test("translation demand with no waiter still reserves capacity against annotation", async () => {
  const c = createTranslationDispatchCapacity(); c.setTranslationDemand(true);
  let granted = false;
  const a = c.acquire("annotation", () => true).then((lease) => { granted = true; return lease; });
  await flush(); assert.equal(granted, false);
  const t = await c.acquire("translation", () => true); t.release();
  await flush(); assert.equal(granted, false);
  c.setTranslationDemand(false); (await a).release(); c.dispose();
});

test("stale waiters return null without taking capacity, including while demand blocks annotation", async () => {
  const c = createTranslationDispatchCapacity(), held = await c.acquire("translation", () => true);
  let current = true;
  const stale = c.acquire("translation", () => current);
  const next = c.acquire("translation", () => true);
  current = false; held.release(); assert.equal(await stale, null);
  (await next).release();
  c.setTranslationDemand(true);
  assert.equal(await c.acquire("annotation", () => false), null);
  assert.equal(await c.acquire("translation", () => false), null);
  c.dispose();
});

test("dispose invalidates every waiter and rejects future work even after active release", async () => {
  const c = createTranslationDispatchCapacity(), held = await c.acquire("translation", () => true);
  const a = c.acquire("annotation", () => true), t = c.acquire("translation", () => true);
  c.dispose(); c.dispose();
  assert.equal(await a, null); assert.equal(await t, null);
  held.release(); c.setTranslationDemand(false);
  assert.equal(await c.acquire("translation", () => true), null);
});
