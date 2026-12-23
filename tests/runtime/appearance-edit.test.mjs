import { test } from "vitest";
import assert from "node:assert/strict";
import {
  EDIT_RANGES, POSITION_EDIT_RANGE, POSITION_MIN_GAP, appearanceEditKey, centerFromPointer, clampCenter,
  constrainCenter, normalizeAppearanceEdit, sizeFromCorner, stepCenter, widthFromEdge,
} from "../../extension/src/appearanceEdit";
import { minCenterGapPercent } from "../../extension/src/subtitleGeometry";

const centers = { primaryCenterY: 67, secondaryCenterY: 79 };

test("范围与兜底间隔在两端都成立", () => {
  assert.equal(POSITION_EDIT_RANGE.min, 5);
  assert.equal(POSITION_EDIT_RANGE.max, 95);
  assert.equal(POSITION_MIN_GAP, 8);
  assert.equal(constrainCenter(95, "primary", centers), 71);
  assert.equal(constrainCenter(10, "secondary", centers), 75);
  assert.equal(constrainCenter(0, "primary", { primaryCenterY: 30, secondaryCenterY: 90 }), 5);
  assert.equal(constrainCenter(120, "secondary", { primaryCenterY: 5, secondaryCenterY: 60 }), 95);
  assert.equal(clampCenter(33.349), 33.3);
  assert.equal(stepCenter(50, 1, false), 51);
  assert.equal(stepCenter(50, -1, true), 45);
});

test("最小中心距按两行盒高与行距换算，大字号需要更大间隔", () => {
  const compact = minCenterGapPercent({ primary: 40, secondary: 40 }, 720, 4);
  assert.ok(Math.abs(compact - (44 / 720) * 100) < 1e-9);
  const tall = minCenterGapPercent({ primary: 120, secondary: 120 }, 720, 4);
  assert.ok(Math.abs(tall - (124 / 720) * 100) < 1e-9);
  assert.ok(tall > compact);
  assert.equal(minCenterGapPercent({ primary: 40, secondary: 40 }, 0, 4), 0);
});

test("可注入最小间距：拖动、键盘与提交共用同一数值且两行不交叉", () => {
  const gap = minCenterGapPercent({ primary: 40, secondary: 44 }, 720, 4);
  assert.equal(constrainCenter(95, "primary", centers, gap), 72.6);
  assert.equal(constrainCenter(10, "secondary", centers, gap), 73.4);
  const huge = minCenterGapPercent({ primary: 4000, secondary: 4000 }, 720, 4);
  const top = constrainCenter(95, "primary", { primaryCenterY: 50, secondaryCenterY: 95 }, huge);
  assert.ok(top <= 95, "primary 不越过 secondary");
  assert.equal(top, 5, "可用范围被 5–95 夹住");
  assert.equal(constrainCenter(95, "primary", centers, Number.NaN), 71, "非法值退回兜底");
});

test("viewport 与 player 参考面积共用同一指针换算", () => {
  // viewport：视口从 0 开始，高 720
  assert.equal(centerFromPointer({ clientY: 360, areaTop: 0, areaHeight: 720 }), 50);
  // player：画面从 120 开始，高 360
  assert.equal(centerFromPointer({ clientY: 300, areaTop: 120, areaHeight: 360 }), 50);
  assert.equal(centerFromPointer({ clientY: 310, areaTop: 120, areaHeight: 360, grabOffsetPx: 10 }), 50);
  assert.equal(centerFromPointer({ clientY: 0, areaTop: 0, areaHeight: 0 }), null);
});

test("角手柄按距离比缩放字号并夹在 18–80", () => {
  const range = EDIT_RANGES.FontSize;
  assert.equal(sizeFromCorner({ startSize: 24, startDistancePx: 100, distancePx: 100, range }), 24);
  assert.equal(sizeFromCorner({ startSize: 24, startDistancePx: 100, distancePx: 200, range }), 48);
  assert.equal(sizeFromCorner({ startSize: 24, startDistancePx: 100, distancePx: 0, range }), 18);
  assert.equal(sizeFromCorner({ startSize: 70, startDistancePx: 100, distancePx: 400, range }), 80);
});

test("左右边手柄对称改最大宽度，按参考帧宽度折算", () => {
  const range = EDIT_RANGES.MaxWidth;
  assert.equal(widthFromEdge({ startWidth: 86, deltaX: 20, edge: "right", frameWidth: 800, range }), 91);
  assert.equal(widthFromEdge({ startWidth: 86, deltaX: -20, edge: "left", frameWidth: 800, range }), 91);
  assert.equal(widthFromEdge({ startWidth: 86, deltaX: 64, edge: "right", frameWidth: 2560, range }), 91,
    "4K frame width still maps a symmetric 64px edge drag to 5 percentage points");
  assert.equal(widthFromEdge({ startWidth: 86, deltaX: 0, edge: "left", frameWidth: 800, range }), 86);

  assert.equal(widthFromEdge({ startWidth: 86, deltaX: 1000, edge: "left", frameWidth: 800, range }), 55);
  assert.equal(widthFromEdge({ startWidth: 86, deltaX: 10, edge: "right", frameWidth: 0, range }), 86);
});

test("后台白名单只接受两角色 × 三字段与交互范围", () => {
  assert.deepEqual(normalizeAppearanceEdit({ role: "primary", field: "CenterY", value: 33.34 }), {
    role: "primary", field: "CenterY", value: 33.3, key: "primaryCenterY",
  });
  assert.equal(normalizeAppearanceEdit({ role: "secondary", field: "FontSize", value: 40 })?.key, "secondaryFontSize");
  assert.equal(normalizeAppearanceEdit({ role: "primary", field: "MaxWidth", value: 96 })?.key, "primaryMaxWidth");
  for (const invalid of [
    null, [], "x", {},
    { role: "tertiary", field: "CenterY", value: 30 },
    { role: "primary", field: "LineHeight", value: 1.2 },
    { role: "primary", field: "CenterY", value: 4.9 },
    { role: "secondary", field: "CenterY", value: 95.1 },
    { role: "primary", field: "FontSize", value: 17 },
    { role: "primary", field: "FontSize", value: 80.5 },
    { role: "secondary", field: "MaxWidth", value: 54 },
    { role: "secondary", field: "MaxWidth", value: Number.NaN },
    { role: "primary", field: "CenterY", value: "30" },
  ]) {
    assert.equal(normalizeAppearanceEdit(invalid), null);
  }
  assert.equal(appearanceEditKey("secondary", "MaxWidth"), "secondaryMaxWidth");
});
