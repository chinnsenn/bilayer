import { test } from "vitest";
import assert from "node:assert/strict";
import { createOverlay } from "./helpers/overlayHarness.mjs";
import { DEFAULT_SETTINGS } from "../../extension/src/settingsDefaults";

const labels = {
  done: "完成", move: "移动", size: "字号", width: "宽度", band: "最大宽度",
  positionReadout: "位置 {{p1}}% · 画面高度",
  sizeReadout: "字号 {{p1}}px",
  widthReadout: "最大宽度 {{p1}}% · 画面宽度",
};
const settings = {
  ...DEFAULT_SETTINGS,
  primaryCenterY: 67,
  secondaryCenterY: 79,
  primaryFontSize: 24,
  secondaryFontSize: 28,
  primaryMaxWidth: 86,
  secondaryMaxWidth: 86,
};

function measure(overlay, primary, secondary) {
  overlay.render({ primaryCues: ["原文"], secondaryCues: ["译文"] });
  primary.rect = { left: 200, top: 300, width: 800, height: 60 };
  secondary.rect = { left: 200, top: 500, width: 800, height: 60 };
  primary.children[0].rect = { left: 300, top: 300, width: 400, height: 50 };
  secondary.children[0].rect = { left: 300, top: 500, width: 400, height: 50 };
}

test("字幕宽度 CSS 由百分比驱动且不截断 1280px 以上画面", () => {
  const { root } = createOverlay();
  assert.match(root.html, /max-width:\s*var\(--primary-subtitle-max-width, 86vw\)/);
  assert.match(root.html, /max-width:\s*var\(--secondary-subtitle-max-width, 86vw\)/);
  assert.doesNotMatch(root.html, /1280px/);
});

test("empty selected roles get a localized temporary sample line only while editing", () => {
  const { overlay, primary, secondary, document } = createOverlay();
  overlay.applySettings(settings);
  overlay.render({ primaryCues: [], secondaryCues: ["译文"] });

  overlay.setEditMode({ role: "primary", labels });
  assert.equal(primary.hidden, false);
  assert.equal(primary.children[0].textContent, labels.move);
  assert.equal(document.activeElement, primary.children[0], "the sample row receives edit focus");

  overlay.setEditMode(null);
  assert.equal(primary.hidden, true);
  assert.equal(primary.children.length, 0, "the sample is removed when edit mode exits");
});

test("single-line full-width resize hitboxes remain separate and expose resize cursors", () => {
  const { overlay, primary, edit, root } = createOverlay();
  overlay.applySettings(settings);
  overlay.render({ primaryCues: ["全宽字幕"] });
  primary.rect = { left: 0, top: 300, width: 1280, height: 60 };
  primary.children[0].rect = { left: 0, top: 300, width: 1280, height: 50 };
  overlay.setEditMode({ role: "primary", labels });

  const cornerLeft = Number.parseFloat(edit.grips["size-top"].style.left);
  const sideLeft = Number.parseFloat(edit.grips["width-right"].style.left);
  assert.ok(cornerLeft + 25 <= sideLeft - 8, "corner pseudo hit box ends before the side handle hit box");
  assert.match(root.html, /cursor: nesw-resize/);
  assert.match(root.html, /cursor: nwse-resize/);
  assert.match(root.html, /cursor: ew-resize/);
});

test("非调整模式没有手柄、宽度带与指针事件", () => {
  const { overlay, primary, secondary, host, edit } = createOverlay();
  const intents = [];
  overlay.applySettings(settings);
  measure(overlay, primary, secondary);
  overlay.setEditIntentHandler((intent) => intents.push(intent));
  primary.dispatch("pointerdown", { target: primary.children[0], clientY: 330, pointerId: 1, pointerType: "touch" });
  primary.dispatch("pointermove", { clientY: 400, pointerId: 1 });
  primary.dispatch("pointerup", { clientY: 400, pointerId: 1 });
  assert.deepEqual(intents, []);
  assert.equal(edit.layer.hidden, true);
  assert.equal(edit.band.hidden, true);
  assert.equal(edit.grips["size-top"].hidden, true);
  assert.equal(host.dataset.editing, undefined);
  assert.equal(primary.dataset.editing, undefined);
});

test("行体拖动实时改 CenterY，松手只提交一次，清草稿回到持久值", () => {
  const { overlay, primary, secondary, host, edit } = createOverlay();
  overlay.applySettings(settings);
  measure(overlay, primary, secondary);
  const intents = [];
  overlay.setEditIntentHandler((intent) => intents.push(intent));
  overlay.setEditMode({ role: "primary", labels });

  assert.equal(edit.layer.hidden, false);
  assert.equal(edit.band.hidden, false);
  assert.equal(host.dataset.editing, "true");
  assert.equal(edit.band.style.left, "200px");
  assert.equal(edit.band.style.top, "300px");
  assert.equal(edit.band.style.width, "800px");
  assert.equal(edit.band.style.height, "60px");
  assert.equal(edit.grips["size-top"].style.left, `${200 + 800 - 39}px`);
  assert.equal(edit.grips["size-top"].style.top, `${300 - 11}px`);

  primary.dispatch("pointerdown", {
    target: primary.children[0], clientY: 325, pointerId: 7, pointerType: "touch", button: 0,
  });
  primary.dispatch("pointermove", { clientY: 375, pointerId: 7 });
  assert.equal(host.style["--primary-subtitle-center"], "52.1vh");
  assert.equal(edit.readout.textContent, "位置 52.1% · 画面高度");
  assert.equal(edit.readout["aria-label"], "位置 52.1% · 画面高度");
  assert.equal(edit.readout.hidden, false);
  assert.equal(intents.filter((intent) => intent.type === "preview").length, 1);

  primary.dispatch("pointerup", { clientY: 375, pointerId: 7 });
  const commits = intents.filter((intent) => intent.type === "commit");
  assert.equal(commits.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(commits[0].edit)), {
    role: "primary", field: "CenterY", value: 52.1, minGapPercent: 7.5,
  });
  assert.equal(edit.readout.hidden, true);
  assert.equal(host.style["--primary-subtitle-center"], "52.1vh", "成功提交前草稿继续预览");

  overlay.clearEditDraft();
  assert.equal(host.style["--primary-subtitle-center"], "67vh");
});

test("取消手势回滚草稿且零提交", () => {
  const { overlay, primary, secondary, host, edit } = createOverlay();
  overlay.applySettings(settings);
  measure(overlay, primary, secondary);
  const intents = [];
  overlay.setEditIntentHandler((intent) => intents.push(intent));
  overlay.setEditMode({ role: "primary", labels });

  primary.dispatch("pointerdown", { target: primary.children[0], clientY: 325, pointerId: 3, pointerType: "touch" });
  primary.dispatch("pointermove", { clientY: 400, pointerId: 3 });
  assert.equal(host.style["--primary-subtitle-center"], "55.6vh");
  primary.dispatch("pointercancel", { pointerId: 3 });
  assert.equal(intents.filter((intent) => intent.type === "commit").length, 0);
  assert.equal(intents.at(-1).type, "cancel");
  assert.equal(host.style["--primary-subtitle-center"], "67vh");
  assert.equal(edit.readout.hidden, true);
});

test("角手柄按距离比缩放字号，边手柄改最大宽度，各自松手单次提交", () => {
  const { overlay, primary, secondary, edit } = createOverlay();
  overlay.applySettings(settings);
  measure(overlay, primary, secondary);
  const intents = [];
  overlay.setEditIntentHandler((intent) => intents.push(intent));
  overlay.setEditMode({ role: "primary", labels });

  // 文字盒中心 (500, 325)；指针从 200px 移到 400px 距离
  edit.grips["size-bottom"].dispatch("pointerdown", { clientX: 700, clientY: 325, pointerId: 11, pointerType: "touch" });
  edit.grips["size-bottom"].dispatch("pointermove", { clientX: 900, clientY: 325, pointerId: 11 });
  assert.equal(edit.readout.textContent, "字号 48px");
  edit.grips["size-bottom"].dispatch("pointerup", { clientX: 900, clientY: 325, pointerId: 11 });

  edit.grips["width-right"].dispatch("pointerdown", { clientX: 100, clientY: 330, pointerId: 12, pointerType: "touch" });
  edit.grips["width-right"].dispatch("pointermove", { clientX: 132, clientY: 330, pointerId: 12 });
  assert.equal(edit.readout.textContent, "最大宽度 91% · 画面宽度");
  edit.grips["width-right"].dispatch("pointerup", { clientX: 132, clientY: 330, pointerId: 12 });


  const commits = intents.filter((intent) => intent.type === "commit").map((intent) => intent.edit);
  assert.deepEqual(JSON.parse(JSON.stringify(commits)), [
    { role: "primary", field: "FontSize", value: 48 },
    { role: "primary", field: "MaxWidth", value: 91 },
  ]);
});

test("player 坐标空间按画面原点与高度换算，宽度带使用局部坐标", () => {
  const target = { append(node) { node.parentNode = this; } };
  const { overlay, primary, secondary, edit } = createOverlay({
    coordinateSpace: "player",
    getMountTarget: () => target,
    getMountFrame: () => ({ left: 100, top: 50, width: 800, height: 450 }),
  });
  overlay.mount();
  overlay.applySettings({ ...settings, secondaryCenterY: 95 });
  measure(overlay, primary, secondary);
  const intents = [];
  overlay.setEditIntentHandler((intent) => intents.push(intent));
  overlay.setEditMode({ role: "primary", labels });

  assert.equal(edit.band.style.left, "100px");
  assert.equal(edit.band.style.top, "250px");
  assert.equal(edit.band.style.width, "800px");

  // 指针 325 → 415：抓取偏移 -5，画面内中心 = (370/450)*100 = 82.2%
  primary.dispatch("pointerdown", { target: primary.children[0], clientY: 325, pointerId: 21, pointerType: "touch" });
  primary.dispatch("pointermove", { clientY: 415, pointerId: 21 });
  assert.equal(edit.readout.textContent, "位置 81.1% · 画面高度");
  primary.dispatch("pointerup", { clientY: 415, pointerId: 21 });
  assert.deepEqual(JSON.parse(JSON.stringify(intents.filter((intent) => intent.type === "commit")[0].edit)),
    { role: "primary", field: "CenterY", value: 81.1, minGapPercent: 12 });
});

test("玩家点另一行会选中它，退出后手柄与指针事件全部撤掉", () => {
  const { overlay, primary, secondary, host, edit } = createOverlay();
  overlay.applySettings(settings);
  measure(overlay, primary, secondary);
  const intents = [];
  overlay.setEditIntentHandler((intent) => intents.push(intent));
  overlay.setEditMode({ role: "primary", labels });

  secondary.dispatch("pointerdown", {
    target: secondary.children[0], clientY: 530, pointerId: 31, pointerType: "mouse", button: 0,
  });
  secondary.dispatch("pointerup", { clientY: 530, pointerId: 31 });
  assert.deepEqual(JSON.parse(JSON.stringify(intents[0])), { type: "select", role: "secondary" });
  assert.equal(edit.band.style.top, "500px", "宽度带跟随新选中行");

  overlay.setEditMode(null);
  assert.equal(host.dataset.editing, undefined);
  assert.equal(edit.layer.hidden, true);
  assert.equal(edit.band.hidden, true);
  for (const grip of Object.values(edit.grips)) assert.equal(grip.hidden, true);
});

test("Escape is intercepted in capture phase only while appearance edit is active", () => {
  const { overlay, primary, secondary, window } = createOverlay();
  overlay.applySettings(settings);
  measure(overlay, primary, secondary);
  const intents = [];
  const registrations = [];
  const addWindowListener = window.addEventListener.bind(window);
  window.addEventListener = (type, listener, capture) => {
    if (type === "keydown") registrations.push(capture);
    addWindowListener(type, listener, capture);
  };
  overlay.setEditIntentHandler((intent) => intents.push(intent));
  overlay.setEditMode({ role: "primary", labels });

  assert.equal(registrations.at(-1), true, "Escape listener uses capture phase");
  const calls = { prevent: 0, stop: 0 };
  window.dispatch("keydown", {
    key: "Escape",
    preventDefault() { calls.prevent++; },
    stopPropagation() { calls.stop++; },
  });
  assert.deepEqual(calls, { prevent: 1, stop: 1 });
  assert.deepEqual(JSON.parse(JSON.stringify(intents)), [{ type: "exit" }]);
  overlay.setEditMode(null);
  window.dispatch("keydown", { key: "Escape" });
  assert.equal(intents.length, 1);
});

test("悬停按钮贴在有文字的行右上角外侧，重复显示不重建节点", () => {
  const { overlay, primary, secondary, edit } = createOverlay();
  overlay.applySettings(settings);
  measure(overlay, primary, secondary);
  const intents = [];
  overlay.setEditIntentHandler((intent) => intents.push(intent));

  assert.equal(overlay.showEditAffordance("primary", "调整字幕外观"), true);
  assert.equal(edit.affordance.hidden, false);
  // 文字盒 right = 300 + 400 = 700，left = right + 6；top = 300 - 2。
  assert.equal(edit.affordance.style.left, "706px");
  assert.equal(edit.affordance.style.top, "298px");
  assert.equal(edit.affordance["aria-label"], "调整字幕外观");
  assert.equal(edit.affordance.title, "调整字幕外观");
  const node = edit.affordance;

  assert.equal(overlay.showEditAffordance("primary"), true);
  assert.equal(overlay.showEditAffordance("secondary"), true);
  assert.equal(edit.affordance, node, "同一按钮节点，不重建 DOM");
  assert.equal(edit.affordance.style.top, "498px", "切到第二行后跟随其行盒");

  overlay.hideEditAffordance();
  assert.equal(edit.affordance.hidden, true);
  assert.deepEqual(intents, []);
});

test("点击按钮发出 enter 意图，指针按下被按钮吞掉", () => {
  const { overlay, primary, secondary, edit } = createOverlay();
  overlay.applySettings(settings);
  measure(overlay, primary, secondary);
  const intents = [];
  overlay.setEditIntentHandler((intent) => intents.push(intent));
  overlay.showEditAffordance("secondary", "调整字幕外观");

  const calls = { prevent: 0, stop: 0 };
  edit.affordance.dispatch("pointerdown", {
    preventDefault() { calls.prevent++; }, stopPropagation() { calls.stop++; },
  });
  edit.affordance.dispatch("click", {
    preventDefault() { calls.prevent++; }, stopPropagation() { calls.stop++; },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(intents)), [{ type: "enter", role: "secondary" }]);
  assert.equal(calls.prevent, 2);
  assert.equal(calls.stop, 2);
});

test("调整模式内与空行上不显示悬停按钮，退出后仍隐藏", () => {
  const { overlay, primary, secondary, edit } = createOverlay();
  overlay.applySettings(settings);
  measure(overlay, primary, secondary);

  overlay.setEditMode({ role: "primary", labels });
  assert.equal(overlay.showEditAffordance("primary"), false);
  assert.equal(edit.affordance.hidden, true);
  overlay.setEditMode(null);
  assert.equal(edit.affordance.hidden, true);

  overlay.render({ primaryCues: [""], secondaryCues: [""] });
  overlay.render({ primaryCues: [" "], secondaryCues: [] });
  primary.rect = { left: 300, top: 300, width: 400, height: 50 };
  primary.children[0].rect = { left: 300, top: 300, width: 400, height: 50 };
  assert.equal(overlay.showEditAffordance("primary"), false, "空白行没有入口");
  assert.equal(edit.affordance.hidden, true);
});

test("player 坐标空间按画面原点换算按钮位置并夹在画面内", () => {
  const target = { append(node) { node.parentNode = this; } };
  const { overlay, primary, secondary, edit } = createOverlay({
    coordinateSpace: "player",
    getMountTarget: () => target,
    getMountFrame: () => ({ left: 100, top: 50, width: 800, height: 450 }),
  });
  overlay.mount();
  overlay.applySettings(settings);
  measure(overlay, primary, secondary);
  assert.equal(overlay.showEditAffordance("primary", "调整字幕外观"), true);
  assert.equal(edit.affordance.style.left, "606px");
  assert.equal(edit.affordance.style.top, "248px");

  // 行盒越过画面右缘时夹回画面内（800 - 24 - 4）。
  primary.children[0].rect = { left: 300, top: 300, width: 900, height: 50 };
  overlay.showEditAffordance("primary");
  assert.equal(edit.affordance.style.left, "772px");
  assert.equal(overlay.isEditAffordanceTarget({}), false);
});

test("退出调整模式清掉两行 title，重复进入与切换角色不留旧提示", () => {
  const { overlay, primary, secondary } = createOverlay();
  overlay.applySettings(settings);
  measure(overlay, primary, secondary);

  overlay.setEditMode({ role: "primary", labels });
  assert.equal(primary.title, labels.move);
  assert.equal(secondary.title, "");
  assert.equal(primary.dataset.editing, "true");
  assert.equal(secondary.dataset.editing, "false");

  overlay.setEditMode(null);
  assert.equal("title" in primary, false, "退出后选中行不留 move tooltip");
  assert.equal("title" in secondary, false);

  overlay.setEditMode({ role: "secondary", labels });
  overlay.setEditRole("primary");
  assert.equal(primary.title, labels.move);
  assert.equal(secondary.title, "");
  overlay.setEditMode(null);
  assert.equal("title" in primary, false);
  assert.equal("title" in secondary, false);
});

test("退出调整模式后悬停按钮按最新行盒重新显示，不沿用旧几何", () => {
  const { overlay, primary, secondary, edit } = createOverlay();
  overlay.applySettings(settings);
  measure(overlay, primary, secondary);
  assert.equal(overlay.showEditAffordance("primary", "调整字幕外观"), true);
  assert.equal(edit.affordance.style.left, "706px");

  overlay.setEditMode({ role: "primary", labels });
  assert.equal(edit.affordance.hidden, true, "进入调整模式后按钮撤下");
  overlay.setEditMode(null);

  primary.children[0].rect = { left: 320, top: 300, width: 400, height: 50 };
  assert.equal(overlay.showEditAffordance("primary", "调整字幕外观"), true);
  assert.equal(edit.affordance.style.left, "726px", "重新命中后按新行盒定位");
});

test("位置拖动按实测盒高与行距夹住两行，读数带语义且可访问名同步", () => {
  const { overlay, primary, secondary, edit } = createOverlay();
  overlay.applySettings(settings);
  measure(overlay, primary, secondary);
  // 两行文字盒各 50px、行距 4px、画面 720px：中心距 7.5%
  const intents = [];
  overlay.setEditIntentHandler((intent) => intents.push(intent));
  overlay.setEditMode({ role: "primary", labels });

  primary.dispatch("pointerdown", { target: primary.children[0], clientY: 325, pointerId: 51, pointerType: "touch" });
  primary.dispatch("pointermove", { clientY: 700, pointerId: 51 });
  assert.equal(edit.readout.textContent, "位置 71.5% · 画面高度");
  primary.dispatch("pointerup", { clientY: 700, pointerId: 51 });
  const commit = intents.filter((intent) => intent.type === "commit")[0];
  assert.deepEqual(JSON.parse(JSON.stringify(commit.edit)), {
    role: "primary", field: "CenterY", value: 71.5, minGapPercent: 7.5,
  });

  // 盒高翻倍：同样的拖动需要更大中心距 → 61.8%（79 − 17.2%）
  primary.children[0].rect = { left: 300, top: 300, width: 400, height: 120 };
  secondary.children[0].rect = { left: 300, top: 500, width: 400, height: 120 };
  primary.dispatch("pointerdown", { target: primary.children[0], clientY: 360, pointerId: 52, pointerType: "touch" });
  primary.dispatch("pointermove", { clientY: 700, pointerId: 52 });
  assert.equal(edit.readout.textContent, "位置 61.8% · 画面高度");
  primary.dispatch("pointerup", { clientY: 700, pointerId: 52 });
});

function keydown(key, extra = {}) {
  const calls = { prevented: 0, stopped: 0 };
  return {
    event: {
      key,
      isComposing: false,
      shiftKey: false,
      preventDefault() { calls.prevented++; },
      stopPropagation() { calls.stopped++; },
      ...extra,
    },
    calls,
  };
}

test("entering edit focuses the active row and Tab switches between subtitle lines", () => {
  const { overlay, primary, secondary, document, edit } = createOverlay();
  overlay.applySettings(settings);
  measure(overlay, primary, secondary);
  overlay.setEditIntentHandler((intent) => {
    if (intent.type === "select") overlay.setEditRole(intent.role);
  });
  overlay.setEditMode({ role: "primary", labels });
  assert.equal(document.activeElement, primary.children[0]);
  assert.equal(primary.children[0].getAttribute("role"), "slider");
  assert.equal(primary.children[0].getAttribute("aria-valuemin"), "5");
  assert.equal(primary.children[0].getAttribute("aria-valuemax"), "95");

  primary.dispatch("keydown", keydown("Tab").event);
  assert.equal(edit.band.style.top, "500px");
  assert.equal(document.activeElement, secondary.children[0]);
  secondary.dispatch("keydown", keydown("Tab", { shiftKey: true }).event);
  assert.equal(edit.band.style.top, "300px");
  assert.equal(document.activeElement, primary.children[0]);
});

test("方向键移动选中行 CenterY：1% / Shift 5%，读数与提交同步", () => {
  const { overlay, primary, secondary, edit } = createOverlay();
  overlay.applySettings(settings);
  measure(overlay, primary, secondary);
  const intents = [];
  overlay.setEditIntentHandler((intent) => intents.push(intent));
  overlay.setEditMode({ role: "primary", labels });

  primary.dispatch("keydown", keydown("ArrowUp").event);
  assert.equal(edit.readout.textContent, "位置 66% · 画面高度");
  primary.dispatch("keydown", keydown("ArrowUp", { shiftKey: true }).event);
  assert.equal(edit.readout.textContent, "位置 61% · 画面高度");

  const commits = intents.filter((intent) => intent.type === "commit").map((intent) => intent.edit);
  assert.deepEqual(JSON.parse(JSON.stringify(commits)), [
    { role: "primary", field: "CenterY", value: 66, minGapPercent: 7.5 },
    { role: "primary", field: "CenterY", value: 61, minGapPercent: 7.5 },
  ]);
});

test("Done uses measured width and readout anchors beside top edit bar or below Done when narrow", () => {
  const { overlay, primary, edit, window } = createOverlay();
  overlay.applySettings(settings);
  overlay.render({ primaryCues: ["原文"] });
  primary.rect = { left: 0, top: 10, width: 1280, height: 60 };
  primary.children[0].rect = { left: 0, top: 10, width: 1280, height: 30 };
  edit.done.rect = { left: 0, top: 0, width: 120, height: 32 };
  edit.meta.rect = { left: 0, top: 0, width: 140, height: 24 };
  edit.readout.rect = { left: 0, top: 0, width: 180, height: 24 };
  overlay.setEditMode({
    role: "primary",
    labels: { ...labels, rolePrimary: "第一字幕", escHint: "Esc 退出" },
  });

  primary.dispatch("keydown", keydown("ArrowUp").event);
  assert.equal(edit.done.style.left, "1152px");
  assert.equal(edit.done.style.top, "8px");
  assert.equal(edit.meta.hidden, false);
  assert.equal(edit.meta.textContent, "第一字幕 · Esc 退出");
  assert.equal(edit.meta.style.left, "1004px");
  assert.equal(edit.readout["data-placement"], "bar");
  assert.equal(edit.readout.style.left, "816px");
  assert.equal(edit.readout.style.top, "12px");

  // 窄视口放不下并排时，读数退到完成按钮正下方且不重叠。
  window.innerWidth = 300;
  primary.dispatch("keydown", keydown("ArrowUp").event);
  assert.equal(edit.readout["data-placement"], "below-bar");
  assert.equal(edit.readout.style.top, "48px");
});

test("keyboard micro-adjustment readout persists for one second and clears on exit", () => {
  const { overlay, primary, secondary, edit, clock } = createOverlay();
  overlay.applySettings(settings);
  measure(overlay, primary, secondary);
  overlay.setEditMode({ role: "primary", labels });
  edit.grips["size-top"].dispatch("keydown", keydown("ArrowUp").event);
  assert.equal(edit.readout.hidden, false);
  clock.advance(500);
  edit.grips["size-top"].dispatch("keydown", keydown("ArrowUp").event);

  overlay.applySettings({ ...settings, primaryFontSize: 26 });
  clock.advance(999);
  assert.equal(edit.readout.hidden, false, "the announcement remains visible until 1000ms");
  clock.advance(1);
  assert.equal(edit.readout.hidden, true);

  edit.grips["width-right"].dispatch("keydown", keydown("ArrowRight").event);
  assert.equal(edit.readout.hidden, false);
  overlay.setEditMode(null);
  clock.advance(1000);
  assert.equal(edit.readout.hidden, true, "exit cancels the readout timer");
});

test("small player font readout exposes the capped effective pixel size", () => {
  const target = { append(node) { node.parentNode = this; } };
  const { overlay, primary, edit } = createOverlay({
    coordinateSpace: "player",
    getMountTarget: () => target,
    getMountFrame: () => ({ left: 0, top: 0, width: 360, height: 270 }),
  });
  overlay.mount();
  overlay.applySettings({ ...settings, primaryFontSize: 70 });
  overlay.render({ primaryCues: ["原文"] });
  primary.rect = { left: 0, top: 100, width: 360, height: 60 };
  primary.children[0].rect = { left: 0, top: 100, width: 360, height: 50 };
  overlay.setEditMode({ role: "primary", labels });
  edit.grips["size-top"].dispatch("keydown", keydown("ArrowDown").event);
  assert.equal(edit.readout.textContent, "字号 28.4px");
  assert.equal(edit.grips["size-top"].getAttribute("aria-valuenow"), "69");
  assert.equal(edit.grips["size-top"].getAttribute("aria-valuetext"), "字号 28.4px");
});
test("手柄可用方向键调整：字号 1px / Shift 5px，宽度按边缘镜像，aria-valuetext 同步", () => {
  const { overlay, primary, secondary, edit } = createOverlay();
  overlay.applySettings(settings);
  measure(overlay, primary, secondary);
  const intents = [];
  overlay.setEditIntentHandler((intent) => intents.push(intent));
  overlay.setEditMode({ role: "primary", labels });

  const size = edit.grips["size-top"];
  assert.equal(size.getAttribute("role"), "slider");
  assert.equal(size.getAttribute("tabindex"), "0");
  assert.equal(size.getAttribute("aria-orientation"), "vertical");
  assert.equal(size.getAttribute("aria-valuenow"), "24");
  assert.equal(size.getAttribute("aria-valuetext"), "字号 24px");

  size.dispatch("keydown", keydown("ArrowUp").event);
  assert.equal(edit.readout.textContent, "字号 25px");
  assert.equal(size.getAttribute("aria-valuenow"), "25");
  assert.equal(size.getAttribute("aria-valuetext"), "字号 25px");
  size.dispatch("keydown", keydown("ArrowUp", { shiftKey: true }).event);
  assert.equal(edit.readout.textContent, "字号 30px");

  const right = edit.grips["width-right"];
  right.dispatch("keydown", keydown("ArrowLeft").event);
  assert.equal(edit.readout.textContent, "最大宽度 85% · 画面宽度");
  assert.equal(right.getAttribute("aria-orientation"), "horizontal");
  assert.equal(right.getAttribute("aria-valuetext"), "最大宽度 85% · 画面宽度");
  right.dispatch("keydown", keydown("ArrowRight", { shiftKey: true }).event);
  assert.equal(edit.readout.textContent, "最大宽度 90% · 画面宽度");

  const left = edit.grips["width-left"];
  left.dispatch("keydown", keydown("ArrowLeft").event);
  assert.equal(edit.readout.textContent, "最大宽度 91% · 画面宽度", "左边缘向左为加宽");
  left.dispatch("keydown", keydown("ArrowRight").event);
  assert.equal(edit.readout.textContent, "最大宽度 90% · 画面宽度", "右边缘方向镜像");

  const commits = intents.filter((intent) => intent.type === "commit").map((intent) => intent.edit);
  assert.deepEqual(JSON.parse(JSON.stringify(commits)), [
    { role: "primary", field: "FontSize", value: 25 },
    { role: "primary", field: "FontSize", value: 30 },
    { role: "primary", field: "MaxWidth", value: 85 },
    { role: "primary", field: "MaxWidth", value: 90 },
    { role: "primary", field: "MaxWidth", value: 91 },
    { role: "primary", field: "MaxWidth", value: 90 },
  ]);

  overlay.setEditMode(null);
  for (const grip of Object.values(edit.grips)) {
    assert.equal(grip.hidden, true);
    assert.equal(grip.getAttribute("tabindex"), "-1");
  }
});

test("多行字幕角手柄对齐边框四角，且拖动到下边缘按实测盒高夹取不裁出视口", () => {
  const { overlay, primary, secondary, edit } = createOverlay();
  overlay.applySettings({ ...settings, primaryCenterY: 20, secondaryCenterY: 85 });
  overlay.render({ primaryCues: ["原文"], secondaryCues: ["较长的\n双行译文"] });
  primary.rect = { left: 200, top: 100, width: 800, height: 50 };
  primary.children[0].rect = { left: 300, top: 100, width: 400, height: 40 };
  secondary.rect = { left: 200, top: 540, width: 800, height: 100 };
  secondary.children[0].rect = { left: 260, top: 540, width: 520, height: 100 };
  overlay.setEditMode({ role: "secondary", labels });

  assert.equal(edit.grips["size-top"].style.left, `${200 + 800 - 11}px`);
  assert.equal(edit.grips["size-top"].style.top, `${540 - 11}px`);
  assert.equal(edit.grips["size-bottom"].style.left, `${200 + 800 - 11}px`);
  assert.equal(edit.grips["size-bottom"].style.top, `${540 + 100 - 11}px`);

  secondary.dispatch("pointerdown", { target: secondary.children[0], clientY: 590, pointerId: 91, pointerType: "touch" });
  secondary.dispatch("pointermove", { clientY: 718, pointerId: 91 });
  // 盒高 100px + 把手余量 12px → 半高 62px / 720px = 8.61%，下限 91% 保证边框与角手柄不裁底。
  assert.equal(edit.readout.textContent, "位置 91% · 画面高度");
  secondary.dispatch("pointerup", { clientY: 718, pointerId: 91 });
});

test("setRightInset 将设置抽屉宽度映射为舞台右内缩并收窄顶部编辑条宽度", () => {
  const { overlay, primary, host, edit, root } = createOverlay();
  overlay.applySettings(settings);
  overlay.render({ primaryCues: ["原文"] });
  primary.rect = { left: 100, top: 300, width: 500, height: 50 };
  primary.children[0].rect = { left: 100, top: 300, width: 500, height: 50 };
  edit.done.rect = { left: 0, top: 0, width: 80, height: 24 };
  overlay.setEditMode({ role: "primary", labels });

  assert.match(root.html, /:host\(\[data-drawer-inset="true"\]\) \.subtitle-stack/);
  overlay.setRightInset(440);
  assert.equal(host.dataset.drawerInset, "true");
  assert.equal(host.style["--bilayer-drawer-inset"], "440px");
  // 1280 - 440 = 840px 舞台宽度，完成按钮落在 840 - 80 - 8 = 752px。
  assert.equal(edit.done.style.left, "752px");

  overlay.setRightInset(0);
  assert.equal(host.dataset.drawerInset, undefined);
  assert.equal(host.style["--bilayer-drawer-inset"], undefined);
});
