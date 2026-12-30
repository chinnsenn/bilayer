import { test } from "vitest";
import assert from "node:assert/strict";
import { createOverlay } from "./helpers/overlayHarness.mjs";
import { DEFAULT_SETTINGS } from "../../extension/src/settingsDefaults";
import { createSubtitleHoverEdit } from "../../extension/src/content/subtitleHoverEdit";
import { renderPlayback } from "../../extension/src/content/playbackRendering";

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

test("single-line full-width resize hitboxes keep side handles visible and hide corner squares", () => {
  const { overlay, primary, edit, root } = createOverlay();
  overlay.applySettings(settings);
  overlay.render({ primaryCues: ["全宽字幕"] });
  primary.rect = { left: 0, top: 300, width: 1280, height: 60 };
  primary.children[0].rect = { left: 0, top: 300, width: 1280, height: 50 };
  overlay.setEditMode({ role: "primary", labels });

  assert.equal(edit.grips["size-top"].hidden, true);
  assert.equal(edit.grips["size-bottom"].hidden, true);
  assert.equal(edit.grips["width-left"].hidden, false);
  assert.equal(edit.grips["width-right"].hidden, false);
  assert.equal(edit.hud.hidden, false);
  assert.match(root.html, /cursor: ew-resize/);
  assert.match(root.html, /cursor: ns-resize/);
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
  assert.equal(edit.grips["size-top"].hidden, true);
  assert.equal(edit.grips["size-bottom"].hidden, true);
  assert.equal(edit.grips["width-left"].style.left, `${200 - 4}px`);
  assert.equal(edit.grips["width-right"].style.left, `${200 + 800 - 4}px`);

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

test("浮动胶囊步进字号，左右边手柄改最大宽度并同步高亮与百分比", () => {
  const { overlay, primary, secondary, host, edit } = createOverlay();
  overlay.applySettings(settings);
  measure(overlay, primary, secondary);
  const intents = [];
  overlay.setEditIntentHandler((intent) => intents.push(intent));
  overlay.setEditMode({ role: "primary", labels: { ...labels, rolePrimary: "第一字幕", roleSecondary: "第二字幕", more: "更多设置" } });

  assert.equal(edit.sizeValue.textContent, "24px");
  assert.equal(edit.widthValue.textContent, "↔ 86%");
  edit.sizeInc.dispatch("click");
  assert.equal(edit.sizeValue.textContent, "25px");
  assert.equal(edit.readout.textContent, "字号 25px");
  edit.sizeDec.dispatch("click");
  assert.equal(edit.sizeValue.textContent, "24px");

  edit.grips["width-right"].dispatch("pointerdown", { clientX: 100, clientY: 330, pointerId: 12, pointerType: "touch" });
  assert.equal(host.dataset.widthDragging, "true");
  edit.grips["width-right"].dispatch("pointermove", { clientX: 132, clientY: 330, pointerId: 12 });
  assert.equal(edit.readout.textContent, "最大宽度 91% · 画面宽度");
  assert.equal(edit.widthValue.textContent, "↔ 91%");
  edit.grips["width-right"].dispatch("pointerup", { clientX: 132, clientY: 330, pointerId: 12 });
  assert.equal(host.dataset.widthDragging, undefined);

  edit.more.dispatch("click");
  const commits = intents.filter((intent) => intent.type === "commit").map((intent) => intent.edit);
  assert.deepEqual(JSON.parse(JSON.stringify(commits)), [
    { role: "primary", field: "FontSize", value: 25 },
    { role: "primary", field: "FontSize", value: 24 },
    { role: "primary", field: "MaxWidth", value: 91 },
  ]);
  assert.equal(intents.at(-1).type, "openSettings");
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
  // 文字盒 right = 300 + 400 = 700，left = right + 6；按钮高 30px，垂直居中于 300..350 → top = 310。
  assert.equal(edit.affordance.style.left, "706px");
  assert.equal(edit.affordance.style.top, "310px");
  assert.equal(edit.affordance["aria-label"], "调整字幕外观");
  assert.equal(edit.affordance.title, "调整字幕外观");
  const node = edit.affordance;

  assert.equal(overlay.showEditAffordance("primary"), true);
  assert.equal(overlay.showEditAffordance("secondary"), true);
  assert.equal(edit.affordance, node, "同一按钮节点，不重建 DOM");
  assert.equal(edit.affordance.style.top, "510px", "切到第二行后跟随其行盒并垂直居中");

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
  assert.equal(edit.affordance.style.top, "260px");

  // 行盒越过画面右缘时夹回画面内（800 - 30 = 770）。
  primary.children[0].rect = { left: 300, top: 300, width: 900, height: 50 };
  overlay.showEditAffordance("primary");
  assert.equal(edit.affordance.style.left, "770px");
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

test("浮动胶囊贴在选中行上方（靠顶翻到下方），读数跟随胶囊上下锚定", () => {
  const { overlay, primary, secondary, edit } = createOverlay();
  overlay.applySettings(settings);
  measure(overlay, primary, secondary);
  edit.hud.rect = { left: 0, top: 0, width: 320, height: 34 };
  edit.readout.rect = { left: 0, top: 0, width: 180, height: 24 };
  overlay.setEditMode({
    role: "primary",
    labels: { ...labels, rolePrimary: "第一字幕", roleSecondary: "第二字幕" },
  });

  // 行在 y=300..350，中心 x=500 → 胶囊 centered left=340, top=300-34-10=256。
  assert.equal(edit.hud.hidden, false);
  assert.equal(edit.hud.style.left, "340px");
  assert.equal(edit.hud.style.top, "256px");
  assert.equal(edit.rolePrimary.getAttribute("aria-pressed"), "true");
  assert.equal(edit.roleSecondary.getAttribute("aria-pressed"), "false");
  assert.equal(edit.meta.hidden, true);

  primary.dispatch("keydown", keydown("ArrowUp").event);
  assert.equal(edit.readout["data-placement"], "above");

  // 字幕靠顶时胶囊翻到字幕下方（10 + 30 + 10 = 50px）。
  primary.rect = { left: 0, top: 10, width: 1280, height: 40 };
  primary.children[0].rect = { left: 0, top: 10, width: 1280, height: 30 };
  overlay.setEditMode({ role: "primary", labels: { ...labels, rolePrimary: "第一字幕", roleSecondary: "第二字幕" } });
  assert.equal(edit.hud.style.top, "50px");
});

test("keyboard micro-adjustment readout persists for one second and clears on exit", () => {
  const { overlay, primary, secondary, edit, clock } = createOverlay();
  overlay.applySettings(settings);
  measure(overlay, primary, secondary);
  overlay.setEditMode({ role: "primary", labels });
  edit.sizeInc.dispatch("click");
  assert.equal(edit.readout.hidden, false);
  clock.advance(500);
  edit.sizeInc.dispatch("click");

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
  edit.sizeDec.dispatch("click");
  assert.equal(edit.readout.textContent, "字号 28.4px");
  assert.equal(edit.sizeValue.textContent, "28.4px");
});

test("宽度手柄可用方向键镜像调整，胶囊分段按钮可切换角色", () => {
  const { overlay, primary, secondary, edit } = createOverlay();
  overlay.applySettings(settings);
  measure(overlay, primary, secondary);
  const intents = [];
  overlay.setEditIntentHandler((intent) => intents.push(intent));
  overlay.setEditMode({ role: "primary", labels: { ...labels, rolePrimary: "第一字幕", roleSecondary: "第二字幕" } });

  assert.equal(edit.grips["size-top"].hidden, true);
  assert.equal(edit.grips["size-top"].getAttribute("role"), null);

  edit.roleSecondary.dispatch("click");
  assert.equal(edit.rolePrimary.getAttribute("aria-pressed"), "false");
  assert.equal(edit.roleSecondary.getAttribute("aria-pressed"), "true");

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
    { role: "secondary", field: "MaxWidth", value: 85 },
    { role: "secondary", field: "MaxWidth", value: 90 },
    { role: "secondary", field: "MaxWidth", value: 91 },
    { role: "secondary", field: "MaxWidth", value: 90 },
  ]);

  overlay.setEditMode(null);
  for (const grip of Object.values(edit.grips)) {
    assert.equal(grip.hidden, true);
    assert.equal(grip.getAttribute("tabindex"), "-1");
  }
});

test("点击视频空白处退出编辑态并拦截冒泡，点击 host 内部保持编辑态", () => {
  const { overlay, primary, secondary, document, host } = createOverlay();
  overlay.applySettings(settings);
  measure(overlay, primary, secondary);
  const intents = [];
  overlay.setEditIntentHandler((intent) => intents.push(intent));
  overlay.setEditMode({ role: "primary", labels });

  const inside = { prevented: 0, stopped: 0 };
  document.dispatch("pointerdown", {
    target: host,
    preventDefault() { inside.prevented++; },
    stopPropagation() { inside.stopped++; },
  });
  assert.deepEqual(inside, { prevented: 0, stopped: 0 });
  assert.equal(intents.length, 0);

  const outside = { prevented: 0, stopped: 0 };
  document.dispatch("pointerdown", {
    target: { id: "video-blank" },
    preventDefault() { outside.prevented++; },
    stopPropagation() { outside.stopped++; },
  });
  assert.deepEqual(outside, { prevented: 1, stopped: 1 });
  assert.deepEqual(JSON.parse(JSON.stringify(intents)), [{ type: "exit" }]);
});

test("多行字幕拖动到下边缘按实测盒高夹取不裁出视口", () => {
  const { overlay, primary, secondary, edit } = createOverlay();
  overlay.applySettings({ ...settings, primaryCenterY: 20, secondaryCenterY: 85 });
  overlay.render({ primaryCues: ["原文"], secondaryCues: ["较长的\n双行译文"] });
  primary.rect = { left: 200, top: 100, width: 800, height: 50 };
  primary.children[0].rect = { left: 300, top: 100, width: 400, height: 40 };
  secondary.rect = { left: 200, top: 540, width: 800, height: 100 };
  secondary.children[0].rect = { left: 260, top: 540, width: 520, height: 100 };
  overlay.setEditMode({ role: "secondary", labels });

  assert.equal(edit.grips["size-top"].hidden, true);
  assert.equal(edit.grips["size-bottom"].hidden, true);
  assert.equal(edit.grips["width-left"].style.left, `${200 - 4}px`);
  assert.equal(edit.grips["width-right"].style.left, `${200 + 800 - 4}px`);

  secondary.dispatch("pointerdown", { target: secondary.children[0], clientY: 590, pointerId: 91, pointerType: "touch" });
  secondary.dispatch("pointermove", { clientY: 718, pointerId: 91 });
  // 盒高 100px + 把手余量 12px → 半高 62px / 720px = 8.61%，下限 91% 保证边框与角手柄不裁底。
  assert.equal(edit.readout.textContent, "位置 91% · 画面高度");
  secondary.dispatch("pointerup", { clientY: 718, pointerId: 91 });
});

test("setRightInset 将设置抽屉宽度映射为舞台右内缩并夹住浮动胶囊位置", () => {
  const { overlay, primary, host, edit, root } = createOverlay();
  overlay.applySettings(settings);
  overlay.render({ primaryCues: ["原文"] });
  primary.rect = { left: 100, top: 300, width: 500, height: 50 };
  primary.children[0].rect = { left: 100, top: 300, width: 500, height: 50 };
  edit.hud.rect = { left: 0, top: 0, width: 320, height: 34 };
  overlay.setEditMode({ role: "primary", labels });

  assert.match(root.html, /:host\(\[data-drawer-inset="true"\]\) \.subtitle-stack/);
  overlay.setRightInset(440);
  assert.equal(host.dataset.drawerInset, "true");
  assert.equal(host.style["--bilayer-drawer-inset"], "440px");
  // 1280 - 440 = 840px 舞台宽度，胶囊宽度 320，居中于 x=350 → left=190。
  assert.equal(edit.hud.style.left, "190px");

  overlay.setRightInset(0);
  assert.equal(host.dataset.drawerInset, undefined);
  assert.equal(host.style["--bilayer-drawer-inset"], undefined);
});

test("本片只有一行字幕时第一字幕下沉到第二行中心，双行显示或编辑模式恢复真实位置", () => {
  const { overlay, primary, secondary, host } = createOverlay();
  host.clientHeight = 1000;
  primary.offsetHeight = 60;
  secondary.offsetHeight = 60;
  overlay.applySettings(settings);

  // 第二字幕已关闭：下沉到 secondaryCenterY (79%) → 790 - 30 = 760px。
  overlay.render({ primaryCues: ["仅第一字幕"], secondaryCues: [], singleLine: true });
  assert.equal(host.style["--primary-subtitle-top"], "760px");

  // 进入编辑模式：立即回到真实配置 primaryCenterY (67%) → 670 - 30 = 640px。
  overlay.setEditMode({ role: "primary", labels });
  assert.equal(host.style["--primary-subtitle-top"], "640px");

  // 退出编辑模式且仍只有第一字幕：再次下沉到 760px。
  overlay.setEditMode(null);
  assert.equal(host.style["--primary-subtitle-top"], "760px");

  // 同一句字幕还在时重新开启第二字幕：不等下一句，立即回到自己的位置。
  overlay.render({ primaryCues: ["仅第一字幕"], secondaryCues: [], singleLine: false });
  assert.equal(host.style["--primary-subtitle-top"], "640px");

  // 第二字幕出现：双行各自位置。
  overlay.render({ primaryCues: ["原文"], secondaryCues: ["译文"] });
  assert.equal(host.style["--primary-subtitle-top"], "640px");
  assert.equal(host.style["--secondary-subtitle-top"], "760px");
});

test("用户调过的第一字幕位置在只有一行时保留", () => {
  const { overlay, primary, secondary, host } = createOverlay();
  host.clientHeight = 1000;
  primary.offsetHeight = 60;
  secondary.offsetHeight = 60;
  overlay.applySettings({ ...settings, primaryCenterY: 40 });
  overlay.render({ primaryCues: ["仅第一字幕"], secondaryCues: [], singleLine: true });
  assert.equal(host.style["--primary-subtitle-top"], "370px");

  overlay.setEditMode({ role: "primary", labels });
  overlay.setEditMode(null);
  assert.equal(host.style["--primary-subtitle-top"], "370px", "点完成后不会跳走");
});

/** 用真实渲染入口逐帧播放，返回第一字幕可见期间出现过的 top 值。 */
function playFirstRow({ second, resolvedSecond, session = {}, translation = {} }) {
  const { overlay, primary, secondary, host } = createOverlay();
  host.clientHeight = 1000;
  primary.offsetHeight = 60;
  secondary.offsetHeight = 60;
  overlay.applySettings(settings);
  const first = [{ startMs: 1000, endMs: 3000, text: "Line one" }, { startMs: 3200, endMs: 5000, text: "Line two" }];
  const track = { key: "en", language: "en" };
  const ai = resolvedSecond.source.kind === "ai";
  const tops = [];
  for (let timeMs = 900; timeMs <= 5100; timeMs += 50) {
    renderPlayback({
      settings: { aiJapaneseRuby: false, aiContextCount: 0 },
      session: { mediaId: "m", contextKey: "m", subtitlesVisible: true, translationOnly: false, firstSubtitleOnTop: true, ...session },
      resolved: { firstTrack: track, secondTrack: null, second: resolvedSecond, aiSource: ai ? track : null, targetLanguage: "zh-Hans" },
      timelines: { first, second, source: ai ? first : [], placeholder: [] },
      timeMs, active: true, epoch: 1, overlay,
      translation: { secondLine: () => "", request: () => null, isPending: () => false, isFailed: () => false, ...translation },
      annotation: { update() {}, decorate: (cues) => cues, requestFor: () => null },
    });
    if (primary.hidden !== true && tops.at(-1) !== host.style["--primary-subtitle-top"]) tops.push(host.style["--primary-subtitle-top"]);
  }
  return tops;
}

test("双语都开着时，第二字幕晚出现或早消失都不移动第一字幕", () => {
  const second = [{ startMs: 1200, endMs: 2700, text: "第一句" }, { startMs: 3400, endMs: 5000, text: "第二句" }];
  assert.deepEqual(playFirstRow({ second, resolvedSecond: { source: { kind: "track" } } }), ["640px"]);
});

test("AI 译文中途到达或缺失时，第一字幕位置不变", () => {
  let reads = 0;
  const secondLine = (id) => id === "0" && ++reads > 10 ? "译文" : "";
  assert.deepEqual(playFirstRow({ second: [], resolvedSecond: { source: { kind: "ai" } }, translation: { secondLine } }), ["640px"]);
});

test("第二字幕关闭或没有字幕轨时，第一字幕始终在下行位置", () => {
  assert.deepEqual(playFirstRow({ second: [], resolvedSecond: { source: { kind: "none" } } }), ["760px"]);
});

test("player 空间页面滚动导致 lastFrame 过期时，悬停按钮按 host 实时视口盒定位", () => {
  const target = { append(node) { node.parentNode = this; } };
  let liveFrame = { left: 100, top: 50, width: 800, height: 450 };
  const { overlay, host, primary, secondary, edit } = createOverlay({
    coordinateSpace: "player",
    getMountTarget: () => target,
    getMountFrame: () => liveFrame,
  });
  overlay.mount();
  overlay.applySettings(settings);
  measure(overlay, primary, secondary);

  // 模拟页面向下滚动 120px：host 实时视口盒已移到 top = -70，但 lastFrame 仍缓存 top = 50。
  host.getBoundingClientRect = () => ({ left: 100, top: -70, width: 800, height: 450 });
  primary.children[0].rect = { left: 300, top: 180, width: 400, height: 50 };
  assert.equal(overlay.showEditAffordance("primary", "调整字幕外观"), true);
  // 180 + (50 - 30) / 2 - (-70) = 260px；若误用过期 lastFrame (50) 会漂移到 140px。
  assert.equal(edit.affordance.style.left, "606px");
  assert.equal(edit.affordance.style.top, "260px");
});

test("悬停安全走廊覆盖字幕行与铅笔按钮之间的缝隙并阻止提前隐藏", () => {
  const { overlay, primary, secondary, clock, window: fakeWindow } = createOverlay();
  overlay.applySettings(settings);
  measure(overlay, primary, secondary);
  assert.equal(overlay.showEditAffordance("primary", "调整字幕外观"), true);

  // 行右缘 700，按钮在 706..736、310..340；缝隙 703, 325 属于安全走廊。
  assert.equal(overlay.isEditAffordanceCorridor(703, 325), true);
  assert.equal(overlay.isEditAffordanceCorridor(703, 200), false);
  assert.equal(overlay.isEditAffordanceCorridor(900, 325), false);

  overlay.hideEditAffordance();
  assert.equal(overlay.isEditAffordanceCorridor(703, 325), false);

  // 验证 createSubtitleHoverEdit 穿过走廊时不触发 hide。
  const origWindow = globalThis.window;
  const origRaf = globalThis.requestAnimationFrame;
  const origCancelRaf = globalThis.cancelAnimationFrame;
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const rafQueue = [];
  globalThis.window = fakeWindow;
  globalThis.setTimeout = (...args) => fakeWindow.setTimeout(...args);
  globalThis.clearTimeout = (...args) => fakeWindow.clearTimeout(...args);
  globalThis.requestAnimationFrame = (fn) => { rafQueue.push(fn); return rafQueue.length; };
  globalThis.cancelAnimationFrame = () => {};
  let hideCalls = 0;
  try {
    const hover = createSubtitleHoverEdit({
      getContextTarget: (x, y) => (x >= 300 && x <= 700 && y >= 300 && y <= 350 ? { role: "primary" } : null),
      isAffordanceTarget: () => false,
      isInAffordanceCorridor: (x, y) => overlay.isEditAffordanceCorridor(x, y),
      showAffordance: (role, label) => overlay.showEditAffordance(role, label),
      hideAffordance: () => { hideCalls += 1; overlay.hideEditAffordance(); },
      label: () => "调整字幕外观",
      blocked: () => false,
    });
    hover.handlePointerMove({ clientX: 500, clientY: 325, pointerType: "mouse", target: null });
    while (rafQueue.length) rafQueue.shift()();
    clock.advance(200);
    assert.equal(overlay.isEditAffordanceCorridor(703, 325), true);

    // 指针进入字幕与铅笔按钮之间的缝隙：停留 600ms（超过 HIDE_DELAY_MS=400ms）仍不隐藏。
    hover.handlePointerMove({ clientX: 703, clientY: 325, pointerType: "mouse", target: null });
    while (rafQueue.length) rafQueue.shift()();
    clock.advance(600);
    assert.equal(hideCalls, 0);

    // 指针彻底离开走廊：400ms 后隐藏。
    hover.handlePointerMove({ clientX: 900, clientY: 100, pointerType: "mouse", target: null });
    while (rafQueue.length) rafQueue.shift()();
    clock.advance(399);
    assert.equal(hideCalls, 0);
    clock.advance(1);
    assert.equal(hideCalls, 1);
    hover.dispose();
  } finally {
    globalThis.window = origWindow;
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancelRaf;
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
  }
});
