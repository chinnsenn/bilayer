import { test, afterEach } from "vitest";
import assert from "node:assert/strict";
import { disposeAll, english, flush, page } from "./helpers/contentHarness.mjs";

afterEach(disposeAll);

async function settle(p, ms = 500) {
  await p.advance(ms);
  await flush();
}

const privateCount = (p) => p.promptKeys().filter((key) => key === "private-window").length;

test("an incognito content context shows exactly one dismissible private-window card", async () => {
  const p = await page({ secondSubtitle: { kind: "off" }, guidance: { entrySeen: true } }, { incognito: true });
  p.report([english]);
  await settle(p);
  const prompt = p.prompt();
  assert.equal(prompt?.key, "private-window");
  assert.equal(prompt?.title, "privateWindowTitle");
  assert.equal(prompt?.message, "privateWindowBody");
  assert.equal(prompt?.tone, "warning");
  assert.equal(prompt?.primary, undefined, "告知卡不提供动作");
  assert.equal(prompt?.secondary, undefined);
  assert.equal(typeof prompt?.close, "function", "告知卡必须可关闭");

  await settle(p);
  p.runFrames();
  await flush();
  assert.equal(p.prompt()?.key, "private-window", "重复重绘不换卡");
  assert.equal(privateCount(p), 1, "同一会话只播报一次");
});

test("a normal window never shows the private-window card", async () => {
  const p = await page({ secondSubtitle: { kind: "off" }, guidance: { entrySeen: true } }, { incognito: false });
  p.report([english]);
  await settle(p);
  assert.equal(p.prompt()?.key, undefined);
  assert.equal(privateCount(p), 0);
});

test("closing the card keeps it out for the rest of the session, including media changes", async () => {
  const p = await page({ secondSubtitle: { kind: "off" }, guidance: { entrySeen: true } }, { incognito: true });
  p.report([english]);
  await settle(p);
  assert.equal(p.prompt()?.key, "private-window");
  p.prompt().close();
  await flush();
  assert.equal(p.prompt(), null, "关闭后立即撤下");
  await settle(p);
  assert.equal(p.prompt(), null, "下一次评估不重开");

  p.go("https://www.netflix.com/watch/43");
  p.report([english]);
  await settle(p);
  assert.equal(p.prompt(), null, "换片不重复播报");
  assert.equal(privateCount(p), 1, "本会话只出现过一次");
});

test("a higher-priority entry card comes first; the private-window card waits for its close", async () => {
  const p = await page({ secondSubtitle: { kind: "off" } }, { incognito: true });
  p.report([english]);
  await settle(p);
  assert.equal(p.prompt()?.title, "promptEntry", "入口卡优先");
  assert.notEqual(p.prompt()?.key, "private-window");

  p.prompt().close();
  await flush();
  assert.equal(p.prompt()?.key, "private-window", "入口卡关闭后告知卡才出场");
});

test("a rejected private-window access produces no block translation attempts or retries", async () => {
  const p = await page({ guidance: { entrySeen: true } }, {
    incognito: true,
    permissionHandler(_message, callback) {
      callback({ ok: false, errorCode: "private_window" });
    },
  });
  p.report([english]);
  await settle(p, 2000);
  p.video.play();
  await p.advance(5000);
  await flush();

  const blockSends = p.sends.filter((message) => message?.type === "BILAYER_TRANSLATION_BLOCK");
  assert.equal(blockSends.length, 0, "隐身窗口不得发起块翻译");
  assert.equal(p.translations.length, 0, "没有任何可重试的块");
  assert.equal(p.sends.filter((message) => message?.type === "BILAYER_PREPARE_JA_ANNOTATION").length, 0,
    "注音同样不派发");
  assert.equal(p.prompt()?.key, "private-window", "不可用事实仍由同一张告知卡说明");
});
