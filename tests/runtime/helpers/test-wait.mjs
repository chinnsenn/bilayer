import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";

export const TEST_WAIT_TIMEOUT_MS = 2000;

export async function waitForCondition(check, message, timeoutMs = TEST_WAIT_TIMEOUT_MS) {
  const deadline = performance.now() + timeoutMs;
  while (!check()) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new Error(message);
    await delay(Math.min(5, remaining));
  }
}
