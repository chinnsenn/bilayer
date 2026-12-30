import { afterEach, test } from "vitest";
import assert from "node:assert/strict";
import { disposeAll, flush, page } from "./helpers/contentHarness.mjs";
afterEach(disposeAll);

function move(p, overrides = {}) {
  p.events["doc:pointermove"]({
    pointerType: "mouse",
    clientX: 320,
    clientY: 260,
    target: {},
    ...overrides,
  });
}

function hitPrimary(p) {
  p.result.context.overlayContextTarget = () => ({ role: "primary", text: "Hello." });
}

test("指针停在字幕行上经一帧后显示入口，同一角色不重复显示", async () => {
  const p = await page({}, { siteId: "youtube" });
  hitPrimary(p);
  move(p);
  assert.equal(p.result.context.overlayAffordance.shown, null, "rAF 前不命中");
  p.runFrames();
  assert.equal(p.result.context.overlayAffordance.shown, null, "rAF hit begins but does not skip the intent delay");
  await p.advance(174);
  assert.equal(p.result.context.overlayAffordance.shown, null);
  await p.advance(1);
  assert.deepEqual(JSON.parse(JSON.stringify(p.result.context.overlayAffordance.shown)), {
    role: "primary",
    label: "appearanceEditHover",
  });

  move(p);
  move(p);
  p.runFrames();
  assert.equal(p.result.context.overlayAffordance.showCount, 1, "节流后同一行只显示一次");
});

test("离开字幕行 400ms 后隐藏，指针在按钮上时保持", async () => {
  const p = await page({}, { siteId: "youtube" });
  hitPrimary(p);
  move(p);
  p.runFrames();
  await p.advance(175);
  const affordance = p.result.context.overlayAffordance;

  // 指针移到按钮上：closed shadow 把目标重定向到 host，保持入口且不开始计时。
  move(p, { target: affordance.target, clientX: 1, clientY: 1 });
  p.runFrames();
  await p.advance(1000);
  assert.equal(affordance.shown?.role, "primary");

  p.result.context.overlayContextTarget = () => null;
  move(p);
  p.runFrames();
  await p.advance(399);
  assert.equal(affordance.shown?.role, "primary", "未到 400ms 仍显示");
  await p.advance(1);
  assert.equal(affordance.shown, null);
  assert.equal(affordance.hideCount >= 1, true);
});

test("子元素 pointerleave 与视口内跨 shadow 的 pointerout 不撤下入口", async () => {
  const p = await page({}, { siteId: "youtube" });
  hitPrimary(p);
  move(p);
  p.runFrames();
  await p.advance(175);
  const affordance = p.result.context.overlayAffordance;
  assert.equal(affordance.shown?.role, "primary");

  p.events["doc:pointerleave"]({ target: {} });
  assert.equal(affordance.shown?.role, "primary", "子元素离开不隐藏入口");

  p.events["doc:pointerout"]({ target: {}, relatedTarget: null, clientX: 320, clientY: 260 });
  assert.equal(affordance.shown?.role, "primary", "视口内 relatedTarget=null 的 pointerout 不隐藏入口");

  p.events["doc:pointerout"]({ target: {}, relatedTarget: null, clientX: -1, clientY: 260 });
  assert.equal(affordance.shown, null, "移出视口边缘立即隐藏入口");
});

test("pointerleave, viewport exit, and window blur hide immediately and cancel pending intent", async () => {
  const p = await page({}, { siteId: "youtube" });
  hitPrimary(p);
  move(p);
  p.runFrames();
  await p.advance(100);
  p.events["doc:pointerleave"]({});
  await p.advance(100);
  assert.equal(p.result.context.overlayAffordance.shown, null, "leaving cancels an unexpired intent timer");

  move(p);
  p.runFrames();
  await p.advance(175);
  assert.equal(p.result.context.overlayAffordance.shown?.role, "primary");
  p.fireWindow("blur");
  assert.equal(p.result.context.overlayAffordance.shown, null);

  move(p);
  p.runFrames();
  move(p, { clientX: -1 });
  assert.equal(p.result.context.overlayAffordance.shown, null, "an out-of-viewport pointer hides immediately");
});

test("触摸指针不显示悬停入口", async () => {
  const p = await page({}, { siteId: "youtube" });
  hitPrimary(p);
  move(p, { pointerType: "touch" });
  p.runFrames();
  assert.equal(p.result.context.overlayAffordance.shown, null);
});

test("点击入口经 enter 意图进入调整模式并复用提交，退出后恢复桥接", async () => {
  const p = await page({}, { siteId: "youtube" });
  hitPrimary(p);
  move(p);
  p.runFrames();
  await p.advance(175);

  p.result.context.overlayAffordance.click();
  assert.equal(p.result.context.overlayEditMode?.role, "primary");
  const intent = p.result.context.overlayEditHandler;
  assert.equal(typeof intent, "function");

  intent({ type: "commit", edit: { role: "primary", field: "CenterY", value: 61 } });
  await flush();
  const applied = p.sends.filter((message) => message?.type === "BILAYER_APPLY_APPEARANCE");
  assert.equal(applied.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(applied[0].edit)), { role: "primary", field: "CenterY", value: 61 });
  assert.equal(p.result.context.overlayDraftClears ?? 0, 0, "成功后保留已提交的草稿值");

  intent({ type: "exit" });
  assert.equal(p.result.context.overlayEditMode, null);
  assert.equal(typeof p.result.context.overlayEditHandler, "function", "退出后悬停按钮仍能进入");
  assert.equal(p.result.context.overlayAffordance.shown, null);
});

test("调整模式、右键菜单、播放、全屏、滚动与路由切换都立即撤下入口", async () => {
  const p = await page({}, { siteId: "youtube" });
  const affordance = () => p.result.context.overlayAffordance;
  const show = async () => {
    hitPrimary(p);
    move(p);
    p.runFrames();
    await p.advance(175);
    assert.equal(affordance().shown?.role, "primary");
  };

  await show();
  p.result.context.overlayAffordance.click();
  assert.equal(affordance().shown, null, "进入调整模式后按钮撤下");

  p.result.context.overlayEditHandler({ type: "exit" });
  await show();
  p.events["doc:contextmenu"]({ clientX: 320, clientY: 260, preventDefault() {}, stopPropagation() {} });
  assert.equal(affordance().shown, null, "右键菜单打开后撤下");
  p.events["doc:pointerdown"]({ target: {}, composedPath: () => [] });

  await show();
  p.video.emit("play");
  assert.equal(affordance().shown, null, "播放时撤下");

  await show();
  p.video.emit("fullscreenchange");
  assert.equal(affordance().shown, null, "全屏切换时撤下");

  await show();
  p.events.scroll?.();
  assert.equal(affordance().shown, null, "滚动时撤下");

  await show();
  p.go("https://www.youtube.com/watch?v=zzzzzzzz");
  await p.advance(500);
  assert.equal(affordance().shown, null, "路由切换后撤下");
});

test("卸载后指针移动不再显示入口", async () => {
  const p = await page({}, { siteId: "youtube" });
  hitPrimary(p);
  move(p);
  p.runFrames();
  p.dispose();
  move(p);
  p.runFrames();
  assert.equal(p.result.context.overlayAffordance.shown, null);
});
