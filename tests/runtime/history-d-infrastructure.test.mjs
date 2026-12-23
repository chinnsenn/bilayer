import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "vitest";
import { waitForCondition } from "./helpers/test-wait.mjs";

test("D140 3b907b5 b8d8589 polling waits for task-queue facts and times out against an elapsed deadline", async () => {
  for (const steps of [0, 2, 6]) {
    let observable = false;
    const producer = (async () => {
      for (let step = 0; step <= steps; step++) await delay(1);
      observable = true;
    })();
    await waitForCondition(() => observable, `did not observe ${steps + 1} tasks`);
    assert.equal(observable, true);
    await producer;
  }
  const started = performance.now();
  await assert.rejects(waitForCondition(() => false, "state never became observable", 14), /state never became observable/);
  assert.ok(performance.now() - started >= 14);
  await waitForCondition(() => true, "already observable", 0);
  await assert.rejects(waitForCondition(() => false, "expired", 0), /expired/);
});
