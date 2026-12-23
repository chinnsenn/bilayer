import { test, afterEach } from "vitest";
import assert from "node:assert/strict";
import { disposeAll, english, flush, page, waitFor } from "./helpers/contentHarness.mjs";
afterEach(disposeAll);

const SURFACES = {
  unmounts: (p) => p.stats.unmounts,
  button: (p) => p.stats.buttonDisposals,
  column: (p) => p.stats.columnDisposals,
  prompts: (p) => p.stats.promptDisposals,
};

/** 首句等待接管暂停：AI 第二行、等待开启且视频正在播放。 */
async function waitPaused(p) {
  p.hold();
  p.report([english]);
  await waitFor(() => p.translations.length === 1, "AI 批次未派发");
  p.video.play();
  await flush();
  assert.equal(p.video.paused, true);
  assert.equal(p.video.pauseCount, 1);
  assert.equal(p.video.playCount, 1);
}

test("a non-persisted pagehide releases every old listener, surface and pause ownership", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" }, aiWaitForFirstSubtitle: true });
  await waitPaused(p);
  const before = Object.fromEntries(Object.entries(SURFACES).map(([key, read]) => [key, read(p)]));

  p.fireWindow("pagehide", { persisted: false });
  await flush();

  assert.equal(p.video.__handlers, null, "旧 video 的播放监听必须解绑");
  for (const [key, read] of Object.entries(SURFACES)) {
    assert.ok(read(p) > before[key], `${key} 没有在卸载时释放`);
  }
  assert.equal(p.state(), undefined, "卸载后不再响应页面状态请求");
  // 卸载不得替用户恢复播放：恢复权随等待一起释放，但旧视频保持用户离开时的暂停事实。
  assert.equal(p.video.paused, true);
  assert.equal(p.video.playCount, 1);

  const frames = p.frames.length;
  const requests = p.trackRequests.length;
  p.video.emit("timeupdate");
  p.video.emit("fullscreenchange");
  p.fireGeometry();
  p.report([english]);
  p.go("https://www.netflix.com/watch/99");
  await p.advance(1500);
  assert.equal(p.frames.length, frames, "卸载后旧 video 事件不得再重画");
  assert.equal(p.trackRequests.length, requests, "卸载后路线轮询不再请求轨道");

  // 迟到回包：监听已摘，不得恢复旧 video，也不得写回旧媒体正文。
  p.translations[0].respond({ items: [{ id: "0", text: "卸载后迟到译文" }] });
  await flush();
  assert.equal(p.video.playCount, 1, "卸载后的迟到接受不得恢复播放");
  assert.equal(p.frames.length, frames);
});

test("dispose is idempotent and a BFCache restore keeps ownership until a new session takes over", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" }, aiWaitForFirstSubtitle: true });
  await waitPaused(p);
  const clears = p.stats.clears;

  p.fireWindow("pagehide", { persisted: true });
  assert.equal(p.stats.clears, clears, "BFCache 挂起不清空媒体状态");
  assert.ok(p.video.__handlers, "BFCache 挂起保留播放监听");
  p.fireWindow("pageshow", { persisted: true });
  assert.ok(p.video.__handlers);
  // 恢复后等待仍归旧会话：没有用户操作就不会自行恢复。
  assert.equal(p.video.paused, true);
  assert.equal(p.video.playCount, 1);

  // 新会话：旧媒体正文与旧暂停权都不得继承。
  p.next();
  await p.advance(500);
  await flush();
  assert.equal(p.video.playCount, 1, "换片不得恢复旧会话暂停的 video");
  assert.equal(p.video.paused, true);
  p.translations[0].respond({ items: [{ id: "0", text: "旧集迟到译文" }] });
  await flush();
  assert.equal(JSON.stringify(p.frame()).includes("旧集迟到译文"), false, "旧媒体正文不得复活");

  // 新会话自己的首句等待只接管并恢复新 video。
  const next = p.replaceVideo();
  assert.equal(p.video.__handlers, null, "换视频时旧监听解绑");
  p.report([english]);
  await waitFor(() => p.translations.length === 2, "新会话 AI 批次未派发");
  next.play();
  await flush();
  assert.equal(next.paused, true);
  assert.equal(next.pauseCount, 1);
  p.translations[1].respond({ items: [{ id: "0", text: "新集译文" }] });
  await waitFor(() => next.paused === false, "新会话译文就绪未恢复新 video");
  assert.equal(next.playCount, 2);
  assert.equal(p.video.playCount, 1, "新会话不得恢复旧 video");

  // 重复 dispose 幂等；直接 dispose 与 pagehide 走同一释放路径。
  p.dispose();
  const second = { ...p.stats };
  p.dispose();
  assert.deepEqual(p.stats, second, "重复 dispose 不得重复释放");
  assert.equal(p.video.__handlers, null);
});
