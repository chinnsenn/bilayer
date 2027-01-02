import { test } from "vitest";
import assert from "node:assert/strict";
import { testProvider, blockStream, createWorker } from "./helpers/translationWorkerHarness.mjs";

/** 延迟用例里需要控制正文完成时机，先取同一份 SSE 文本再自己交回。 */
async function probeStreamText() {
  return (await blockStream(["[[c1]] 你好。", "[[c2]] 保持镇定。", "[[c3]] 我们应该离开了。", "[[c4]] 没人注意到。"]).text());
}
const PROBE_STREAM = await probeStreamText();

test("provider test measures headers plus the complete body, not the header arrival", async () => {
  let now = 1000;
  class FrozenDate extends Date {
    static now() {
      return now;
    }
  }
  const worker = createWorker(
    async () => {
      now += 700;
      // 响应头先到；正文在独立阶段完成，必须同样计入延迟。
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "Content-Type": "text/event-stream" }),
        text: async () => {
          now += 500;
          return PROBE_STREAM;
        },
      };
    },
    { aiProviderId: testProvider.id, providers: [testProvider] },
    true,
    undefined,
    {},
    { Date: FrozenDate },
  );
  const result = await worker.asSettings({
    type: "BILAYER_TEST_PROVIDER",
    target: { kind: "saved", providerId: testProvider.id },
  });
  assert.equal(result.ok, true);
  assert.equal(result.latencyMs, 1200, "headers alone would report 700");
});

test("an incomplete or invalid body never yields a measured success", async () => {
  let now = 5000;
  class FrozenDate extends Date {
    static now() {
      return now;
    }
  }
  for (const body of ["", "{\"choices\":[]}", "not json at all"]) {
    const worker = createWorker(
      async () => {
        now += 100;
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "Content-Type": "application/json" }),
          text: async () => {
            now += 200;
            return body;
          },
        };
      },
      { aiProviderId: testProvider.id, providers: [testProvider] },
      true,
      undefined,
      {},
      { Date: FrozenDate },
    );
    const result = await worker.asSettings({
      type: "BILAYER_TEST_PROVIDER",
      target: { kind: "saved", providerId: testProvider.id },
    });
    assert.equal(result.ok, false, `body ${JSON.stringify(body)} must not pass`);
    assert.equal(result.errorCode, "invalid_response");
    assert.equal("latencyMs" in result, false);
  }
});

test("provider test latency covers only the round that produced the valid response", async () => {
  let now = 10000;
  let round = 0;
  class FrozenDate extends Date {
    static now() {
      return now;
    }
  }
  const worker = createWorker(
    async () => {
      round++;
      // 首轮 503 由传输层重试一次：探测重试不计入延迟，延迟只覆盖产生有效回包的那一轮。
      const response = round === 1 ? new Response("busy", { status: 503 }) : blockStream(["[[c1]] 你好。", "[[c2]] 保持镇定。", "[[c3]] 我们应该离开了。", "[[c4]] 没人注意到。"]);
      now += 900;
      return response;
    },
    { aiProviderId: testProvider.id, providers: [testProvider] },
    true,
    undefined,
    {},
    { Date: FrozenDate },
  );
  const result = await worker.asSettings({
    type: "BILAYER_TEST_PROVIDER",
    target: { kind: "saved", providerId: testProvider.id },
  });
  assert.equal(result.ok, true);
  assert.equal("jsonMode" in result, false);
  assert.equal(result.requestCount, 2);
  assert.equal(result.latencyMs, 900);
});

test("provider test latency excludes time spent waiting in the same-endpoint queue", async () => {
  let now = 20000;
  class FrozenDate extends Date {
    static now() {
      return now;
    }
  }
  let releaseFirst = () => {};
  const firstGate = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  let calls = 0;
  const worker = createWorker(
    async () => {
      calls++;
      if (calls === 1) {
        await firstGate;
        return blockStream(["[[c1]] 你好。", "[[c2]] 保持镇定。", "[[c3]] 我们应该离开了。", "[[c4]] 没人注意到。"]);
      }
      now += 800;
      return blockStream(["[[c1]] 你好。", "[[c2]] 保持镇定。", "[[c3]] 我们应该离开了。", "[[c4]] 没人注意到。"]);
    },
    { aiProviderId: testProvider.id, providers: [testProvider] },
    true,
    undefined,
    {},
    { Date: FrozenDate },
  );
  const probe = () => worker.asSettings({
    type: "BILAYER_TEST_PROVIDER",
    target: { kind: "saved", providerId: testProvider.id },
  });
  const first = probe();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const second = probe();
  await new Promise((resolve) => setTimeout(resolve, 0));
  // 第二个探测已经排在同端点队列里：它的 fetch 还没被调用，这段等待不属于单次请求耗时。
  assert.equal(calls, 1);
  now += 5000;
  releaseFirst();
  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.equal(firstResult.ok, true);
  assert.equal(secondResult.ok, true);
  assert.equal(secondResult.latencyMs, 800);
});

test("failed provider tests never report a latency", async () => {
  const worker = createWorker(async () => new Response("denied", { status: 401 }), {
    aiProviderId: testProvider.id,
    providers: [testProvider],
  });
  const result = await worker.asSettings({
    type: "BILAYER_TEST_PROVIDER",
    target: { kind: "saved", providerId: testProvider.id },
  });
  assert.equal(result.errorCode, "auth");
  assert.equal("latencyMs" in result, false);
});
