import { test, afterEach } from "vitest";
import assert from "node:assert/strict";
import { disposeAll, english, flush, page, waitFor } from "./helpers/contentHarness.mjs";

afterEach(disposeAll);

async function playingThenPaused(p) {
  p.report([english]);
  await waitFor(() => p.frame()?.primaryCues?.[0]?.text === "Hello.", "首条字幕未渲染");
  p.video.play();
  await flush();
  p.runFrames();
  p.video.pause();
  await flush();
  // 排空暂停前已请求的那一帧；之后不得再排新帧。
  p.runFrames();
}

test("pausing stops the animation-frame loop when nothing is dirty", async () => {
  const p = await page();
  await playingThenPaused(p);
  const playingBaseline = p.frames.length;
  p.runFrames();
  assert.equal(p.frames.length, playingBaseline, "暂停后仍在请求新的动画帧");
  const baseline = p.frames.length;
  for (let frame = 0; frame < 12; frame += 1) p.runFrames();
  assert.equal(p.frames.length, baseline, "暂停且无变更时投影/重绘次数仍在增长");
});

test("a paused setting change repaints exactly once", async () => {
  const p = await page();
  await playingThenPaused(p);
  const baseline = p.frames.length;
  await p.menuAction({ type: "timingOffset", value: 250 });
  const afterAction = p.frames.length;
  for (let frame = 0; frame < 8; frame += 1) p.runFrames();
  assert.equal(afterAction - baseline, 1, "暂停改设置没有恰好重绘一次");
  assert.equal(p.frames.length, afterAction, "设置重绘后逐帧回调又重绘");
});

test("a paused accepted line repaints exactly once", async () => {
  const p = await page({
    secondSubtitle: { kind: "ai" },
    guidance: { entrySeen: true, aiCostAcknowledged: true },
  });
  p.hold();
  p.report([english]);
  await waitFor(() => p.translations.length === 1, "AI 块未打开");
  p.video.play();
  await flush();
  p.video.pause();
  await flush();
  p.runFrames();
  const baseline = p.frames.length;
  p.translations[0].accept("0", "你好");
  await flush();
  const afterAccept = p.frames.length;
  for (let frame = 0; frame < 8; frame += 1) p.runFrames();
  assert.equal(afterAccept - baseline, 1, "暂停接受一行没有恰好重绘一次");
  assert.equal(p.frames.length, afterAccept, "接受行重绘后逐帧回调又重绘");
});

test("a translation-only waiting indicator leaves native captions visible until text is accepted", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" }, guidance: { entrySeen: true, aiCostAcknowledged: true } });
  p.hold();
  await p.menuAction({ type: "translationOnly", value: true });
  p.report([english]);
  await waitFor(() => p.frame()?.pending?.secondary, "AI 等待占位未渲染");
  assert.equal(p.frame().primaryCues.length, 0);
  assert.equal(p.frame().secondaryCues.length, 0);
  assert.equal(p.hidden.at(-1), false);
  p.translations[0].accept("0", "译文");
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "译文", "AI 译文未渲染");
  assert.equal(p.hidden.at(-1), true);
});

test("playing and seek still select the cue at the playback head", async () => {
  const p = await page();
  p.setCues("en", [
    { startMs: 0, endMs: 3000, text: "Hello." },
    { startMs: 4000, endMs: 6000, text: "Next." },
  ]);
  p.report([english]);
  await waitFor(() => p.frame()?.primaryCues?.[0]?.text === "Hello.", "首条字幕未渲染");
  assert.equal(p.hidden.at(-1), true);
  p.video.currentTime = 3.5;
  p.video.emit("seeked");
  assert.equal(p.frame().primaryCues.length, 0);
  assert.equal(p.hidden.at(-1), false);
  p.video.currentTime = 4.5;
  p.video.emit("seeked");
  await flush();
  assert.equal(p.frame().primaryCues[0].text, "Next.");
  assert.equal(p.hidden.at(-1), true);
  const visibilityWrites = p.hidden.length;
  p.video.play();
  await flush();
  p.video.currentTime = 1;
  p.runFrames();
  assert.equal(p.frame().primaryCues[0].text, "Hello.");
  assert.equal(p.hidden.length, visibilityWrites, "active frames must not rewrite native visibility");
});

test("playing across a cue gap keeps native captions hidden during the 600ms release grace window", async () => {
  const p = await page();
  p.setCues("en", [
    { startMs: 0, endMs: 1000, text: "First." },
    { startMs: 2500, endMs: 4000, text: "Second." },
  ]);
  p.report([english]);
  await waitFor(() => p.frame()?.primaryCues?.[0]?.text === "First.", "首条字幕未渲染");
  assert.equal(p.hidden.at(-1), true);
  p.video.play();
  await flush();
  p.video.currentTime = 1.2;
  p.runFrames();
  assert.equal(p.frame().primaryCues.length, 0);
  assert.equal(p.hidden.at(-1), true, "播放态句末 600ms 内应保持隐藏原生字幕防闪现");
  await p.advance(601);
  assert.equal(p.hidden.at(-1), false, "超过宽限窗口后释放原生字幕");
});
