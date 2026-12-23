import { afterEach, test } from "vitest";
import assert from "node:assert/strict";
import { disposeAll, english, flush, french, page } from "./helpers/contentHarness.mjs";
afterEach(disposeAll);

const audioLanguageOff = {
  state: "off",
  trackKey: null,
  audioLanguage: "fr",
  recommendedTrackKey: null
};

/** 三站开播 Off：Netflix / YouTube 直接报告轨道，Bilibili 先证明 CID 再报告。 */
async function startupOff(siteId) {
  const p = await page({ secondSubtitle: { kind: "off" } }, { siteId, initialSnapshot: audioLanguageOff });
  if (siteId === "bilibili") p.announceBilibili("42", [english, french]);
  else p.report([english, french]);
  await flush();
  if (siteId === "bilibili") await p.advance(600);
  p.emit(null, "extension");
  await flush();
  return p;
}

test.each(["netflix", "youtube", "bilibili"])(
  "%s startup Off waits the full 1000ms before selecting the audio-language track",
  async (siteId) => {
    const p = await startupOff(siteId);
    await p.advance(999);
    assert.deepEqual(p.selects, [], "999ms 时还不得开播选轨");
    await p.advance(1);
    await flush();
    assert.deepEqual(p.selects, ["fr"]);
    assert.equal(p.pageState().session.subtitlesVisible, true);
    assert.equal(p.writes.length, 0, "R1 不写持久设置");
    assert.equal(p.prompt(), null, "不弹 R3 选择卡");
  }
);

test.each(["netflix", "youtube", "bilibili"])(
  "%s keeps an already selected non-Off text track untouched",
  async (siteId) => {
    const p = await page({ secondSubtitle: { kind: "off" } }, {
      siteId,
      initialSnapshot: {
        state: "selected",
        trackKey: "fr",
        audioLanguage: "en",
        recommendedTrackKey: "en"
      }
    });
    if (siteId === "bilibili") p.announceBilibili("42", [english, french]);
    else p.report([english, french]);
    await flush();
    await p.advance(2000);
    assert.deepEqual(p.selects, [], "已有非 Off 轨时开播策略保持用户选择");
    assert.equal(p.pageState().nativeSelection.trackKey, "fr");
    assert.equal(p.writes.length, 0);
  }
);

test("an external Off during playback restores only after the full 300ms", async () => {
  const p = await page({ secondSubtitle: { kind: "off" } });
  p.report([english, french]);
  await flush();
  p.emit("fr");
  await flush();
  p.emit(null, "external");
  await p.advance(299);
  assert.deepEqual(p.selects, [], "299ms 时还不得选回");
  assert.equal(p.pageState().session.subtitlesVisible, true);
  await p.advance(1);
  await flush();
  assert.deepEqual(p.selects, ["fr"]);
  assert.equal(p.pageState().session.subtitlesVisible, false, "选回后本片字幕保持隐藏");
  assert.equal(p.prompt(), null);
});

test("a newer native selection cancels the pending Off restore", async () => {
  const p = await page({ secondSubtitle: { kind: "off" } });
  p.report([english, french]);
  await flush();
  p.emit("fr");
  await flush();
  p.emit(null, "external");
  await p.advance(100);
  p.emit("en", "external");
  await p.advance(500);
  assert.deepEqual(p.selects, [], "更新的用户选择取消待选回");
  assert.equal(p.pageState().session.subtitlesVisible, true);
  assert.equal(p.pageState().nativeSelection.trackKey, "en");
});

test("an extension-owned select transaction ignores its intermediate Off and paints nothing before acceptance", async () => {
  const p = await startupOff("netflix");
  const adapter = p.result.context.adapter;
  let release;
  adapter.nativeSelection.select = (key) => {
    p.selects.push(key);
    return new Promise((resolve) => {
      release = () => resolve({ ok: true });
    });
  };
  await p.advance(1000);
  assert.deepEqual(p.selects, ["fr"], "开播事务已开始并保持挂起");
  p.emit(null, "extension");
  await p.advance(1200);
  assert.equal(p.selects.length, 1, "自身事务中的中间 Off 不得触发选回或循环");
  assert.equal(p.pageState().session.subtitlesVisible, true);
  assert.equal(p.frames.at(-1)?.primaryCues?.length ?? 0, 0, "选回成功前不渲染第一行");
  assert.equal(p.translations.length, 0, "选回成功前不派发 AI");
  release();
  await flush();
  p.emit("fr", "extension");
  await flush();
  assert.equal(p.pageState().nativeSelection.trackKey, "fr");
  assert.equal(p.prompt(), null);
});
