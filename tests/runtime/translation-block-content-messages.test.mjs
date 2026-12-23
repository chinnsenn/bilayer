import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
import { TRANSLATION_BLOCK_WATCHDOG_MS as WATCHDOG } from "../../extension/src/translationBlockContract.ts";

const plain = value => JSON.parse(JSON.stringify(value));
const open = { type: "block.open", contextKey: "netflix:42", generation: 3, planRevision: 2, blockId: "block-7" };
const accepted = { ...open, type: "block.accepted", id: "cue-a", text: "你好", acceptedAt: 12000 };
const flush = async () => { for (let round = 0; round < 8; round++) await Promise.resolve(); };
async function setup(sendImpl = async () => ({ ok: true })) {
  const { modules } = await loadModuleGraph({ modules: {
    messages: new URL("../../extension/src/content/translationBlockMessages.ts", import.meta.url),
  } });
  let now = 7000, sequence = 0;
  const timers = new Map(), inbound = new Set(), sends = [], received = [];
  let disconnected = 0, transportFailed = 0;
  const clock = {
    setTimeout(fn, ms) { const id = ++sequence; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
  };
  const port = modules.messages.createBlockMessagePort({
    send(message) { sends.push(plain(message)); return sendImpl(message); },
    onMessage: { addListener: fn => inbound.add(fn), removeListener: fn => inbound.delete(fn) },
    clock,
  });
  port.onMessage.addListener(message => received.push(plain(message)));
  port.onDisconnect.addListener(() => disconnected++);
  port.onTransportFailure?.addListener(() => transportFailed++);
  return {
    port, sends, received, timers, inbound,
    get disconnected() { return disconnected; },
    get transportFailed() { return transportFailed; },
    emit(message, type = "BILAYER_TRANSLATION_BLOCK_EVENT") {
      for (const listener of [...inbound]) listener({ type, message }, { id: "extension-id" }, () => {});
    },
    async advance(ms) {
      const until = now + ms;
      while (true) {
        const next = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        now = next[1].at; timers.delete(next[0]); next[1].fn(); await flush();
      }
      now = until; await flush();
    },
  };
}

test("open and cancel use runtime message envelopes and disconnect sends abandon once", async () => {
  const h = await setup();
  h.port.postMessage(open);
  await flush();
  assert.deepEqual(h.sends[0], { type: "BILAYER_TRANSLATION_BLOCK", message: open });
  const cancel = { ...open, type: "block.cancel", reason: "seek" };
  h.port.postMessage(cancel);
  await flush();
  assert.deepEqual(h.sends[1], { type: "BILAYER_TRANSLATION_BLOCK", message: cancel });
  h.port.disconnect(); h.port.disconnect();
  await flush();
  assert.deepEqual(h.sends[2], { type: "BILAYER_TRANSLATION_BLOCK", message: { type: "block.abandon", blockId: "block-7" } });
  assert.equal(h.sends.length, 3);
  assert.equal(h.inbound.size, 0);
  assert.equal(h.timers.size, 0);
});

test("only this block's event envelope reaches listeners and unrelated traffic cannot renew its watchdog", async () => {
  const h = await setup();
  h.port.postMessage(open);
  await h.advance(WATCHDOG - 10000);
  h.emit({ ...accepted, blockId: "block-other" });
  h.emit(accepted, "BILAYER_OTHER_EVENT");
  assert.deepEqual(h.received, []);
  await h.advance(10000);
  assert.equal(h.disconnected, 1);
  assert.equal(h.inbound.size, 0);
});

test("accepted events restart the full shared watchdog interval", async () => {
  const h = await setup();
  h.port.postMessage(open);
  await h.advance(24000);
  h.emit(accepted);
  assert.deepEqual(h.received, [accepted]);
  // 24s 处重置后，旧 open 截止时间早已过去，但新的完整区间仍未到。
  await h.advance(WATCHDOG - 1000);
  assert.equal(h.disconnected, 0, "收到事件后不能沿用 open 的旧截止时间");
  await h.advance(1000);
  assert.equal(h.disconnected, 1);
  assert.equal(h.inbound.size, 0);
  assert.equal(h.timers.size, 0);
  await h.advance(60000);
  assert.equal(h.disconnected, 1);
});

test("heartbeat activity renews the watchdog without disconnecting", async () => {
  const h = await setup();
  h.port.postMessage(open);
  await h.advance(WATCHDOG - 5000);
  h.emit({ ...open, type: "block.activity", stage: "repair_dispatch" });
  assert.equal(h.disconnected, 0);
  await h.advance(WATCHDOG - 1000);
  assert.equal(h.disconnected, 0, "心跳必须重置静默窗口");
  await h.advance(1000);
  assert.equal(h.disconnected, 1);
});

test("a silent worker synthesizes disconnect even while the open acknowledgment never settles", async () => {
  const h = await setup(() => new Promise(() => {}));
  h.port.postMessage(open);
  await h.advance(WATCHDOG - 1000);
  assert.equal(h.disconnected, 0);
  await h.advance(1000);
  assert.equal(h.disconnected, 1);
  assert.equal(h.inbound.size, 0);
});

test("open transport failures are reported as transport failure, not worker recycling", async () => {
  for (const send of [
    async () => ({ ok: false, reason: "frame" }),
    async () => { throw new Error("worker unavailable"); },
    () => { throw new Error("Extension context invalidated"); },
  ]) {
    const h = await setup(send);
    h.port.postMessage(open);
    await flush();
    assert.equal(h.transportFailed, 1);
    assert.equal(h.disconnected, 0, "开块没送达不等于 worker 在途回收");
    assert.equal(h.inbound.size, 0);
    assert.equal(h.timers.size, 0);
    await h.advance(60000);
    assert.equal(h.transportFailed, 1);
  }
});

test("cancel transport failures still synthesize disconnect", async () => {
  const h = await setup(async (message) => message.message.type === "block.open" ? { ok: true } : { ok: false });
  h.port.postMessage(open);
  await flush();
  assert.equal(h.transportFailed, 0);
  h.port.postMessage({ ...open, type: "block.cancel", reason: "seek" });
  await flush();
  assert.equal(h.transportFailed, 0);
  assert.equal(h.disconnected, 1);
});

test("all terminal events stop the watchdog and detach before a late reply arrives", async () => {
  for (const type of ["block.completed", "block.failed", "block.interrupted"]) {
    const h = await setup();
    h.port.postMessage(open);
    await h.advance(12000);
    h.emit({ ...open, type });
    assert.deepEqual(h.received, [{ ...open, type }]);
    assert.equal(h.inbound.size, 0);
    assert.equal(h.timers.size, 0);
    h.emit(accepted);
    await h.advance(60000);
    assert.equal(h.received.length, 1);
    assert.equal(h.disconnected, 0, "终态不能再产生 worker 中断");
  }
});
