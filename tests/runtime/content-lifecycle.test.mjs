import { test, afterEach } from "vitest";
import assert from "node:assert/strict";
import {
  defer,
  disposeAll,
  english,
  flush,
  page,
  track,
  waitFor,
} from "./helpers/contentHarness.mjs";
afterEach(disposeAll);

// ---------------------------------------------------------------------------
// 媒体身份、SPA、视频与页面生命周期
// ---------------------------------------------------------------------------

test("Netflix SPA entering playback refreshes provider readiness before the first settings read", async () => {
  const p = await page({}, { deferReadiness: true, href: "https://www.netflix.com/browse" });
  assert.equal(p.readiness.length, 0, "非播放页不预取就绪度");
  p.go("https://www.netflix.com/watch/42");
  await p.advance(500);
  await flush();
  assert.equal(p.readiness.length, 1, "进入播放页立即重问 provider readiness");
  const entering = p.readiness[0];
  assert.equal(p.state().mediaId, "netflix:42");
  entering.respond({ configured: false });
  await flush();
  assert.equal(p.state().providerReadiness.configured, false);

  p.go("https://www.netflix.com/watch/43");
  await p.advance(500);
  await flush();
  const next = p.readiness.at(-1);
  assert.ok(p.readiness.length > 1, "换集再次重问就绪度");
  next.respond({ configured: true });
  await flush();
  assert.equal(p.state().providerReadiness.configured, true);
});
test("a readiness answer from a previous route cannot rewrite the current page", async () => {
  const p = await page({}, { deferReadiness: true });
  const first = p.readiness.at(-1);
  p.go("https://www.netflix.com/watch/43");
  await p.advance(500);
  await flush();
  const second = p.readiness.at(-1);
  assert.notEqual(first, second, "换集重新请求就绪度");
  first.respond({ configured: true });
  await flush();
  assert.equal(
    p.pageState().providerReadiness.configured,
    false,
    "上一媒体的迟到回包被 token fence 拒绝",
  );
  second.respond({ configured: true });
  await flush();
  assert.equal(p.pageState().providerReadiness.configured, true);
  assert.equal(p.pageState().session.mediaId, "netflix:43");
});
test("Bilibili partition navigation derives distinct canonical media ids from the verified cid", async () => {
  const p = await page({}, { siteId: "bilibili", href: "https://www.bilibili.com/" });
  p.go("https://www.bilibili.com/video/BV1TEST00001?p=1");
  await p.advance(500);
  assert.equal(p.state().mediaId, "", "未核验 cid 前不建立播放会话");
  p.announceBilibili(99887766);
  await flush();
  assert.equal(p.state().mediaId, "bilibili:BV1TEST00001:99887766");
  assert.equal(p.state().contextKey, "bilibili:BV1TEST00001:p:1");
  p.go("https://www.bilibili.com/video/BV1TEST00001?p=2");
  await p.advance(500);
  assert.equal(p.state().mediaId, "", "分 P 变化先作废旧身份");
  p.announceBilibili(99887767);
  await flush();
  assert.equal(p.state().mediaId, "bilibili:BV1TEST00001:99887767");
  assert.equal(p.state().contextKey, "bilibili:BV1TEST00001:p:2");
});
test("YouTube waits on the homepage, activates on SPA watch routes and drops identity on leaving", async () => {
  const p = await page({}, { siteId: "youtube", href: "https://www.youtube.com/" });
  assert.equal(p.state().siteId, "youtube");
  assert.equal(p.state().mediaId, "");
  assert.equal(p.state().subtitleAvailability, "unknown");
  p.go("https://www.youtube.com/watch?v=abcdefgh");
  await p.advance(500);
  await flush();
  assert.equal(p.state().mediaId, "youtube:abcdefgh");
  assert.ok(p.bridgeCalls.includes("https://www.youtube.com/watch?v=abcdefgh"));
  assert.ok(
    p.trackRequests.some((request) => request.href === "https://www.youtube.com/watch?v=abcdefgh"),
  );
  p.report([track("youtube:manual-en", "en")]);
  assert.equal(p.state().subtitleAvailability, "available");
  p.go("https://www.youtube.com/watch?v=ijklmnop");
  await p.advance(500);
  await flush();
  assert.equal(p.state().mediaId, "youtube:ijklmnop");
  assert.equal(p.state().subtitleAvailability, "unknown", "换片先回到未知再等新证据");
  p.go("https://www.youtube.com/shorts/abcdefgh");
  await p.advance(500);
  assert.equal(p.state().mediaId, "");
});
test("SPA navigation switches canonical media identity and fences an old translation response", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" } });
  p.hold();
  p.report([english]);
  await waitFor(() => p.translations.length === 1, "首集批次未派发");
  assert.equal(p.state().mediaId, "netflix:42");
  assert.equal(p.translations[0].message.mediaId, "netflix:42");
  assert.equal(p.hidden.at(-1), true);
  p.go("https://www.netflix.com/watch/43");
  await p.advance(500);
  await flush();
  assert.equal(p.state().mediaId, "netflix:43");
  assert.equal(p.hidden.at(-1), false, "切集立即恢复宿主字幕，等待新集正文");
  p.report([english]);
  await waitFor(() => p.translations.length === 2, "新集批次未派发");
  assert.equal(p.translations[1].message.mediaId, "netflix:43");
  p.translations[1].respond({ items: [{ id: "0", text: "新集译文" }] });
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "新集译文", "新集译文未显示");
  p.translations[0].respond({ items: [{ id: "0", text: "旧集译文" }] });
  await flush();
  p.video.emit("timeupdate");
  await flush();
  assert.equal(
    p.frames.some((frame) => frame.secondaryCues?.some((cue) => cue.text === "旧集译文")),
    false,
  );
  assert.equal(p.frame().secondaryCues[0].text, "新集译文");
  assert.equal(p.state().mediaId, "netflix:43");
});
test("replacing the player video detaches old playback listeners and binds the new video", async () => {
  const p = await page();
  const oldVideo = p.video;
  const next = p.replaceVideo();
  assert.equal(oldVideo.__handlers, null);
  assert.ok(next.__handlers);
  const before = p.frames.length,
    mounts = p.stats.mounts;
  oldVideo.emit("timeupdate");
  oldVideo.emit("fullscreenchange");
  assert.equal(p.frames.length, before);
  assert.equal(p.stats.mounts, mounts);
  next.emit("timeupdate");
  next.emit("fullscreenchange");
  assert.ok(p.frames.length > before);
  assert.ok(p.stats.mounts > mounts);
});
test("BFCache pagehide preserves observers and the final pagehide fences pending work", async () => {
  const p = await page({ secondSubtitle: { kind: "off" } });
  const pending = defer();
  const clears = p.stats.clears;
  p.fireWindow("pagehide", { persisted: true });
  assert.equal(p.stats.clears, clears, "BFCache 挂起不清空媒体状态");
  assert.ok(p.video.__handlers);
  p.fireWindow("pageshow", { persisted: true });
  assert.ok(p.video.__handlers);
  p.queueLoad("en", pending.promise);
  p.report([english]);
  await flush();
  const requests = p.trackRequests.length;
  p.fireWindow("pagehide", { persisted: false });
  assert.ok(p.stats.clears > clears);
  assert.equal(p.video.__handlers, null);
  assert.equal(p.hidden.at(-1), false);
  const after = p.frames.length;
  p.go("https://www.netflix.com/watch/99");
  await p.advance(1000);
  assert.equal(p.trackRequests.length, requests, "卸载后定位轮询不再运行");
  pending.resolve([{ startMs: 0, endMs: 3000, text: "late after unload" }]);
  await flush();
  assert.equal(p.frames.length, after);
  assert.equal(p.hidden.at(-1), false);
  assert.equal(p.translations.length, 0);
  assert.equal(p.state(), undefined, "卸载后不再响应页面状态请求");
});
test("Bilibili geometry signals refresh only overlay layout while paused and disconnect at pagehide", async () => {
  const p = await page(
    {},
    { siteId: "bilibili", href: "https://www.bilibili.com/video/BV1TEST00001?p=1" },
  );
  assert.equal(p.video.paused, true);
  const frames = p.frames.length,
    layouts = p.stats.layouts;
  p.fireGeometry();
  assert.equal(p.stats.layouts, layouts + 1);
  assert.equal(p.frames.length, frames, "布局信号不重画字幕也不派发 provider 工作");
  p.fireWindow("pagehide", { persisted: false });
  p.fireGeometry();
  assert.equal(p.stats.layouts, layouts + 1);
});
