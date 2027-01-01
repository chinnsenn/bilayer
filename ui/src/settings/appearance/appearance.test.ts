import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import postcss from "postcss";
import { DEFAULT_SETTINGS } from "../../../../extension/src/settingsDefaults";
import type { SettingsState } from "../../lib/storage";
import { FONT_FAMILIES, FONT_WEIGHTS, POSITION_RANGE, RANGES, styleKey } from "./constants";
import { containerStyle, lineStyle } from "./lineStyle";
import { defaultCenter, defaultStyleValue, formatNumericInput, parseNumericInput, sizeFromCorner, widthFromEdge } from "./numeric";
import { colorWithOpacity, minCenterGapPercent, playerAppearance, SUBTITLE_LINE_GAP } from "../../../../extension/src/subtitleGeometry";
import { centerFromPointer, clampCenter, constrainCenter, planPositionCommit, planRoleReset, stepCenter } from "./position";
import { rectFromCenter } from "../../../../extension/src/subtitlePosition";
import { computeCenterBounds, frameAspectRatio, layoutStage, STAGE_SAFE_MARGIN_PX } from "./stageLayout";

const defaults = () => DEFAULT_SETTINGS as unknown as Record<string, unknown>;
const make = (over: Record<string, unknown> = {}) => ({ ...defaults(), ...over }) as unknown as SettingsState;
const heights = { primary: 40, secondary: 44 };
const near = (a: number, b: number, eps = 0.5) => expect(Math.abs(a - b)).toBeLessThanOrEqual(eps);

/* 由 CenterY 还原盒子中心的 px，用来断言画板与播放共用同一换算 */
function centerPx(y: number, containerHeight: number, boxHeight: number): number {
  const rect = rectFromCenter(y, containerHeight, boxHeight)!;
  return rect.top + rect.height / 2;
}

describe("位置编辑", () => {
  it("只写被编辑行的 CenterY，另一行不出现于更新", () => {
    expect(planPositionCommit("primary", 30)).toEqual({ primaryCenterY: 30 });
    expect(planPositionCommit("secondary", 60)).toEqual({ secondaryCenterY: 60 });
  });

  it("新值被夹在 5–95 并保留一位小数", () => {
    expect(planPositionCommit("primary", 120).primaryCenterY).toBe(95);
    expect(planPositionCommit("primary", -3).primaryCenterY).toBe(5);
    expect(planPositionCommit("secondary", 33.349).secondaryCenterY).toBe(33.3);
  });
});

/* 未测盒高时沿用兜底 8%；测量后由画板 / 播放器传入盒高换算值。上位置不得越过下位置。 */
describe("两行不交叉", () => {
  const centers = { primaryCenterY: 67, secondaryCenterY: 79 };

  it("未测盒高时沿用兜底间隔：拖动、方向键与滑杆共用同一夹取", () => {
    expect(constrainCenter(90, "primary", centers)).toBe(71);
    expect(constrainCenter(71, "primary", centers)).toBe(71);
    expect(constrainCenter(70.9, "primary", centers)).toBe(70.9);
    expect(constrainCenter(5, "primary", centers)).toBe(5);
  });

  it("下行停在 上行 + 8%：Shift 步进同样被夹住", () => {
    expect(constrainCenter(10, "secondary", centers)).toBe(75);
    expect(constrainCenter(75, "secondary", centers)).toBe(75);
    expect(constrainCenter(75.1, "secondary", centers)).toBe(75.1);
    expect(constrainCenter(95, "secondary", centers)).toBe(95);
  });

  it("5–95 边界优先：另一行贴边时不越界、不写超范围值", () => {
    expect(constrainCenter(0, "primary", { primaryCenterY: 30, secondaryCenterY: 90 })).toBe(5);
    expect(constrainCenter(120, "secondary", { primaryCenterY: 5, secondaryCenterY: 60 })).toBe(95);
    // 上行 5%、下行 9% 这类夹边冲突：结果仍落在 5–95 内
    expect(constrainCenter(30, "primary", { primaryCenterY: 40, secondaryCenterY: 9 })).toBe(5);
    expect(constrainCenter(20, "secondary", { primaryCenterY: 93, secondaryCenterY: 40 })).toBe(95);
  });

  it("夹取后再落库：写入值仍只含被编辑行", () => {
    const value = constrainCenter(95, "primary", centers);
    expect(planPositionCommit("primary", value)).toEqual({ primaryCenterY: 71 });
  });

  it("盒高换算的最小中心距：同盒高一致、大字号更大、两行不交叉", () => {
    const compact = minCenterGapPercent({ primary: 40, secondary: 40 }, 720, SUBTITLE_LINE_GAP);
    expect(compact).toBeCloseTo((44 / 720) * 100, 6);
    const tall = minCenterGapPercent({ primary: 120, secondary: 120 }, 720, SUBTITLE_LINE_GAP);
    expect(tall).toBeGreaterThan(compact);
    expect(constrainCenter(95, "primary", centers, compact)).toBe(72.9);
    expect(constrainCenter(10, "secondary", centers, compact)).toBe(73.1);
    expect(constrainCenter(95, "primary", centers, 90)).toBeLessThanOrEqual(95);
  });

  it("画板与播放器共用盒高公式：同一盒高 / 画面高得到同一最小间距", () => {
    const stage = layoutStage({ settings: make(), heights });
    const expected = minCenterGapPercent(heights, 720, SUBTITLE_LINE_GAP);
    expect(stage.minCenterGap).toBeCloseTo(expected, 6);
    // 画板拖动与播放器拖动都调用同一 constrainCenter：
    const upper = constrainCenter(95, "primary", { primaryCenterY: 40, secondaryCenterY: 90 }, stage.minCenterGap);
    expect(upper).toBe(Math.round((90 - stage.minCenterGap) * 10) / 10);
    // 拖到最近的布局：两行文字盒之间只剩自然行距 4px，不裁切、不交叉。
    const boxed = layoutStage({
      settings: make({ primaryCenterY: upper, secondaryCenterY: 90 }), heights,
    });
    const gap = boxed.rects.secondary.top - (boxed.rects.primary.top + boxed.rects.primary.height);
    // 中心百分比存 0.1 精度，布局回读允许小于 0.2px 的舍入差。
    expect(Math.abs(gap - SUBTITLE_LINE_GAP)).toBeLessThanOrEqual(0.2);
    expect(boxed.rects.primary.clipped).toBe(false);
    expect(boxed.rects.secondary.clipped).toBe(false);
  });
});

describe("步进、夹取与指针换算", () => {
  it("方向键 1%，Shift 5%，上移为减小", () => {
    expect(stepCenter(50, -1, false)).toBe(49);
    expect(stepCenter(50, 1, false)).toBe(51);
    expect(stepCenter(50, -1, true)).toBe(45);
    expect(stepCenter(50, 1, true)).toBe(55);
    expect(stepCenter(50.3, 1, false)).toBe(51.3);
  });

  it("边界夹在 5–95", () => {
    expect(stepCenter(6, -1, true)).toBe(5);
    expect(stepCenter(94, 1, true)).toBe(95);
    expect(clampCenter(0)).toBe(5);
    expect(clampCenter(100)).toBe(95);
    expect(clampCenter(33.349)).toBe(33.3);
  });

  it("指针换算含抓取偏移，且夹取", () => {
    expect(centerFromPointer({ clientY: 150, stageTop: 100, stageHeight: 200 })).toBe(25);
    expect(centerFromPointer({ clientY: 160, stageTop: 100, stageHeight: 200, grabOffsetPx: 10 })).toBe(25);
    expect(centerFromPointer({ clientY: 0, stageTop: 100, stageHeight: 200 })).toBe(5);
    expect(centerFromPointer({ clientY: 900, stageTop: 100, stageHeight: 200 })).toBe(95);
    expect(centerFromPointer({ clientY: 150, stageTop: 100, stageHeight: 0 })).toBeNull();
  });
});

describe("重置本行外观", () => {

  it("只写被重置的行，另一行的样式与位置不动", () => {
    const update = planRoleReset("secondary") as Record<string, unknown>;
    expect(Object.keys(update).some((key) => key.startsWith("primary"))).toBe(false);
    expect(update.secondaryCenterY).toBe(defaults().secondaryCenterY);
    expect(update.secondaryFontSize).toBe(defaults().secondaryFontSize);
  });
});

describe("画板排版", () => {
  it("画板由参考帧宽高推导比例，并保持 16:9 布局输出", () => {
    expect(frameAspectRatio(1280, 720)).toBe("16 / 9");
    expect(frameAspectRatio(640, 360)).toBe("16 / 9");
    expect(frameAspectRatio(1280, 960)).toBe("4 / 3");
    const out = layoutStage({ settings: make(), heights });
    expect(out.aspectRatio).toBe("16 / 9");
    expect(out.width).toBe(1280);
    expect(out.height).toBe(720);
    expect(out.width / out.height).toBeCloseTo(16 / 9);
    const custom = layoutStage({ settings: make(), heights, frame: { width: 640, height: 360 } });
    expect(custom.aspectRatio).toBe("16 / 9");
    expect(custom.width).toBe(640);
    expect(custom.height).toBe(360);
  });
  it("两行都按必填 CenterY 定位，盒子中心落在对应百分比上", () => {
    const out = layoutStage({ settings: make({ primaryCenterY: 50, secondaryCenterY: 80 }), heights,
      frame: { width: 640, height: 360 } });
    expect(out.height).toBe(360);
    near(out.rects.primary.top, 160, 0.01);
    near(out.rects.secondary.top, 266, 0.01);
    near(out.rects.primary.top + out.rects.primary.height / 2, centerPx(50, 360, heights.primary), 0.01);
    near(out.rects.secondary.top + out.rects.secondary.height / 2, centerPx(80, 360, heights.secondary), 0.01);
  });

  it("长句保持参考帧尺寸，空间不足按播放器规则裁切", () => {
    const tall = { primary: 300, secondary: 260 };
    const out = layoutStage({ settings: make(), heights: tall, frame: { width: 640, height: 360 } });
    expect(out.height).toBe(360);
    const [a, b] = [out.rects.primary, out.rects.secondary].sort((x, y) => x.top - y.top);
    expect(a!.top + a!.height + SUBTITLE_LINE_GAP).toBeLessThanOrEqual(b!.top);
    expect(a!.top).toBeGreaterThanOrEqual(0);
    expect(b!.top + b!.height).toBeLessThanOrEqual(out.height);
    expect(a!.clipped).toBe(true);
    expect(b!.clipped).toBe(true);
  });

  it("拖动成同一位置时在显示层避让，不改存储值", () => {
    const s = make({ primaryCenterY: 50, secondaryCenterY: 50 });
    const out = layoutStage({ settings: s, heights, frame: { width: 640, height: 360 } });
    const [a, b] = [out.rects.primary, out.rects.secondary].sort((x, y) => x.top - y.top);
    expect(a!.top + a!.height + SUBTITLE_LINE_GAP).toBeLessThanOrEqual(b!.top);
    expect(s.primaryCenterY).toBe(50);
  });

  it("draft 只覆盖被编辑行；极端值把盒子夹在画板内", () => {
    const s = make({ primaryCenterY: 50, secondaryCenterY: 80 });
    const out = layoutStage({ settings: s, heights, frame: { width: 640, height: 360 }, draft: { role: "primary", y: 5 } });
    expect(out.rects.primary.top).toBeGreaterThanOrEqual(0);
    near(out.rects.secondary.top, 266, 0.01);
    const low = layoutStage({ settings: s, heights, frame: { width: 640, height: 360 }, draft: { role: "primary", y: 95 } });
    expect(low.rects.primary.top + low.rects.primary.height).toBeLessThanOrEqual(low.height);
  });

  it("多行高字幕按实测盒高与底部安全余量夹取，防止贴底裁切角手柄", () => {
    const tallThreeLine = { primary: 40, secondary: 150 };
    const bounds = computeCenterBounds(tallThreeLine, 720);
    expect(bounds.secondary.max).toBeLessThan(90);
    const out = layoutStage({
      settings: make({ primaryCenterY: 40, secondaryCenterY: 79 }),
      heights: tallThreeLine,
      draft: { role: "secondary", y: 95 },
    });
    expect(out.rects.secondary.top + out.rects.secondary.height).toBeLessThanOrEqual(720 - STAGE_SAFE_MARGIN_PX + 1);
  });
});

describe("样式映射与范围", () => {

  it("colorWithOpacity 与 overlay 同算法", () => {
    expect(colorWithOpacity("#ff0000", 80)).toBe("rgba(255, 0, 0, 0.8)");
    expect(colorWithOpacity("#fff", 50)).toBe("rgba(255, 255, 255, 0.5)");
  });

  it("lineStyle 不裁切：最大宽度为百分比且允许任意断行", () => {
    const settings = make({ primaryMaxWidth: 90 });
    const style = lineStyle(settings, "primary");
    const container = containerStyle(settings, "primary", { top: 0, height: 40, clipped: false });
    expect(container.maxWidth).toBe("90%");
    expect(style.overflowWrap).toBe("anywhere");
    expect(style.fontSize).toBe("24px");
  });

  it("样式按角色取键：第一字幕读 primary*，第二字幕读 secondary*", () => {
    const s = make({ primaryFontSize: 80, secondaryFontSize: 22, secondaryTextColor: "#e9c77a" });
    expect(lineStyle(s, "primary").fontSize).toBe("80px");
    expect(lineStyle(s, "secondary").fontSize).toBe("22px");
    expect(lineStyle(s, "secondary").color).toBe("rgba(233, 199, 122, 1)");
  });
});

describe("文案角色命名规范", () => {
  it("外观组屏幕槽位统一按上行/下行命名，并配合显示顺序说明避免与第一/第二字幕语义冲突", () => {
    const zh = JSON.parse(readFileSync(new URL("../../../../extension/locales/zh_CN.json", import.meta.url), "utf8"));
    const en = JSON.parse(readFileSync(new URL("../../../../extension/locales/en.json", import.meta.url), "utf8"));
    expect(zh.appearanceSubtitleFirst).toBe("上行字幕");
    expect(zh.appearanceSubtitleSecond).toBe("下行字幕");
    expect(en.appearanceSubtitleFirst).toBe("Upper line");
    expect(en.appearanceSubtitleSecond).toBe("Lower line");
    expect(zh.appearanceOrderTopHint).toContain("上行");
    expect(zh.appearanceOrderBottomHint).toContain("下行");
  });
});

/* 范围与默认值是产品语义：原型 AppearanceSettings.tsx 的控件参数逐项锁死，改一处必须改测试 */
describe("范围、步长与默认值", () => {
  it("六个数值样式的范围与步长与原型一致", () => {
    expect(RANGES).toEqual({
      FontSize: { min: 18, max: 80, step: 1 },
      LineHeight: { min: 1, max: 1.6, step: 0.05 },
      MaxWidth: { min: 55, max: 96, step: 1 },
      TextOpacity: { min: 40, max: 100, step: 5 },
      StrokeWidth: { min: 0, max: 4, step: 0.5 },
      BackgroundOpacity: { min: 0, max: 90, step: 5 },
    });
    expect(POSITION_RANGE).toEqual({ min: 5, max: 95, step: 1, shiftStep: 5 });
  });

  it("字体四档、字重 500–800", () => {
    expect([...FONT_FAMILIES]).toEqual(["system", "sans", "serif", "rounded"]);
    expect([...FONT_WEIGHTS]).toEqual([500, 600, 700, 800]);
  });

  it("两行默认值与原型一致；行高按 DESIGN 取 1.28", () => {
    const d = defaults();
    expect([d.primaryFontSize, d.secondaryFontSize]).toEqual([24, 28]);
    expect([d.primaryFontWeight, d.secondaryFontWeight]).toEqual([700, 700]);
    expect([d.primaryFontFamily, d.secondaryFontFamily]).toEqual(["system", "system"]);
    expect([d.primaryTextColor, d.secondaryTextColor]).toEqual(["#FFFFFF", "#E9C77A"]);
    expect([d.primaryStrokeColor, d.secondaryStrokeColor]).toEqual(["#09090B", "#09090B"]);
    expect([d.primaryBackgroundColor, d.secondaryBackgroundColor]).toEqual(["#081521", "#081521"]);
    expect([d.primaryTextOpacity, d.secondaryTextOpacity]).toEqual([100, 100]);
    expect([d.primaryBackgroundOpacity, d.secondaryBackgroundOpacity]).toEqual([65, 65]);
    expect([d.primaryStrokeWidth, d.secondaryStrokeWidth]).toEqual([1, 1]);
    expect([d.primaryMaxWidth, d.secondaryMaxWidth]).toEqual([86, 86]);
    expect([d.primaryCenterY, d.secondaryCenterY]).toEqual([67, 79]);
    expect([d.primaryLineHeight, d.secondaryLineHeight]).toEqual([1.28, 1.28]);
  });

  it("显示顺序只影响内容，不改任何外观投影或重置结果", () => {
    const set = make();
    const top = make({ firstSubtitleOnTop: true });
    const bottom = make({ firstSubtitleOnTop: false });
    expect(lineStyle(top, "primary")).toEqual(lineStyle(bottom, "primary"));
    expect(lineStyle(top, "secondary")).toEqual(lineStyle(bottom, "secondary"));
    expect(Object.keys(planRoleReset("primary"))).not.toContain("firstSubtitleOnTop");
    // 行的位置与样式仍属于各自位置，内容顺序不写进外观更新
    expect(planPositionCommit("primary", 40)).toEqual({ primaryCenterY: 40 });
    expect(set.firstSubtitleOnTop).toBe(true);
  });
});

/* 精确数字输入是「42px / 1.15 / 0.5px」的唯一入口：非法与越界都回退，不夹成另一个合法值 */
describe("精确数字输入", () => {
  it("接受范围内的十进制与单位后缀，按步长对齐", () => {
    expect(parseNumericInput("42", RANGES.FontSize)).toBe(42);
    expect(parseNumericInput(" 42px ", RANGES.FontSize)).toBe(42);
    expect(parseNumericInput("1.15", RANGES.LineHeight)).toBe(1.15);
    expect(parseNumericInput("0.5", RANGES.StrokeWidth)).toBe(0.5);
    expect(parseNumericInput("85%", RANGES.MaxWidth)).toBe(85);
    expect(parseNumericInput("42.6", RANGES.FontSize)).toBe(43);
    expect(parseNumericInput("1.17", RANGES.LineHeight)).toBe(1.15);
  });

  it("非法文本、空值与越界值返回 null，由控件回退到当前值", () => {
    expect(parseNumericInput("", RANGES.FontSize)).toBeNull();
    expect(parseNumericInput("abc", RANGES.FontSize)).toBeNull();
    expect(parseNumericInput("0x10", RANGES.FontSize)).toBeNull();
    expect(parseNumericInput("1e0", RANGES.LineHeight)).toBeNull();
    expect(parseNumericInput("17", RANGES.FontSize)).toBeNull();
    expect(parseNumericInput("81", RANGES.FontSize)).toBeNull();
    expect(parseNumericInput("0.99", RANGES.LineHeight)).toBeNull();
    expect(parseNumericInput("97", RANGES.MaxWidth)).toBeNull();
    expect(parseNumericInput("4.5", RANGES.StrokeWidth)).toBeNull();
  });

  it("显示格式跟随步长小数位，不补无意义尾零", () => {
    expect(formatNumericInput(24, RANGES.FontSize)).toBe("24");
    expect(formatNumericInput(1.15, RANGES.LineHeight)).toBe("1.15");
    expect(formatNumericInput(0.5, RANGES.StrokeWidth)).toBe("0.5");
    expect(formatNumericInput(1.2, RANGES.LineHeight)).toBe("1.2");
  });

  it("可选精度保留一位小数以便位置输入与拖动读数一致，整数不补尾零", () => {
    expect(formatNumericInput(87.3, POSITION_RANGE, 1)).toBe("87.3");
    expect(formatNumericInput(67, POSITION_RANGE, 1)).toBe("67");
    expect(parseNumericInput("87.3%", POSITION_RANGE, 1)).toBe(87.3);
  });
});

/* 角手柄：按指针到盒中心的距离比缩放字号，盒子尺寸比例即手感；边手柄：按参考帧位移改最大宽度 */
describe("角手柄与边手柄映射", () => {
  it("角手柄：距离比就是字号比，起点不跳", () => {
    const range = RANGES.FontSize;
    expect(sizeFromCorner({ startSize: 24, startDistancePx: 100, distancePx: 100, range })).toBe(24);
    expect(sizeFromCorner({ startSize: 24, startDistancePx: 100, distancePx: 200, range })).toBe(48);
    expect(sizeFromCorner({ startSize: 60, startDistancePx: 80, distancePx: 40, range })).toBe(30);
    expect(sizeFromCorner({ startSize: 24, startDistancePx: 100, distancePx: 100.4, range })).toBe(24);
  });

  it("角手柄：结果夹在 18–80 并对齐 1px 步长", () => {
    const range = RANGES.FontSize;
    expect(sizeFromCorner({ startSize: 24, startDistancePx: 100, distancePx: 1, range })).toBe(18);
    expect(sizeFromCorner({ startSize: 24, startDistancePx: 100, distancePx: 5000, range })).toBe(80);
    expect(Number.isInteger(sizeFromCorner({ startSize: 24, startDistancePx: 100, distancePx: 173, range }))).toBe(true);
    // 起点距离为 0 时按 1px 兜底，不产生 NaN / Infinity
    expect(sizeFromCorner({ startSize: 24, startDistancePx: 0, distancePx: 0, range })).toBe(18);
    expect(sizeFromCorner({ startSize: 24, startDistancePx: 0, distancePx: 50, range })).toBe(80);
  });

  it("比值下限 0.05：指针穿过盒中心时字号停在起始值的 5%，不塌到 0", () => {
    const wide = { min: 0, max: 200, step: 1 };
    expect(sizeFromCorner({ startSize: 100, startDistancePx: 100, distancePx: 0, range: wide })).toBe(5);
    expect(sizeFromCorner({ startSize: 100, startDistancePx: 100, distancePx: 0.01, range: wide })).toBe(5);
    expect(sizeFromCorner({ startSize: 100, startDistancePx: 100, distancePx: 10, range: wide })).toBe(10);
    // 生产范围里同样平滑：穿过中心只落到 18px 下限，不返回 NaN / 负数
    expect(sizeFromCorner({ startSize: 24, startDistancePx: 100, distancePx: 0, range: RANGES.FontSize })).toBe(18);
  });

  it("边手柄：拖右边缘向右加宽、拖左边缘向左加宽，对称缩放保持边缘跟随指针 1:1", () => {
    const range = RANGES.MaxWidth;
    const base = { startWidth: 86, frameWidth: 1280, range };
    expect(widthFromEdge({ ...base, deltaX: 0, edge: "right" })).toBe(86);
    expect(widthFromEdge({ ...base, deltaX: 32, edge: "right" })).toBe(91);
    expect(widthFromEdge({ ...base, deltaX: 64, edge: "right" })).toBe(96);
    expect(widthFromEdge({ ...base, deltaX: -64, edge: "right" })).toBe(76);
    expect(widthFromEdge({ ...base, deltaX: -64, edge: "left" })).toBe(96);
    expect(widthFromEdge({ ...base, deltaX: 64, edge: "left" })).toBe(76);
  });


  it("边手柄：夹在 55–96% 并对齐 1% 步长，零帧宽不产生 NaN", () => {
    const range = RANGES.MaxWidth;
    expect(widthFromEdge({ startWidth: 90, frameWidth: 1280, range, deltaX: 2000, edge: "right" })).toBe(96);
    expect(widthFromEdge({ startWidth: 60, frameWidth: 1280, range, deltaX: -2000, edge: "right" })).toBe(55);
    expect(widthFromEdge({ startWidth: 86, frameWidth: 1280, range, deltaX: 6.4, edge: "right" })).toBe(87);
    expect(widthFromEdge({ startWidth: 86, frameWidth: 0, range, deltaX: 100, edge: "right" })).toBe(86);
  });
});

/* 防漂移：画板投影必须与 overlayTemplate.ts 模板 CSS 同构，并校验 overlay.ts 的单位选择 */
const overlaySource = readFileSync(
  new URL("../../../../extension/src/content/overlayTemplate.ts", import.meta.url), "utf8",
);
const overlayStylesSource = readFileSync(
  new URL("../../../../extension/src/content/overlayStyles.ts", import.meta.url), "utf8",
);
const overlayControllerSource = readFileSync(
  new URL("../../../../extension/src/content/overlay.ts", import.meta.url), "utf8",
);
// 样式里的 ${SUBTITLE_LINE_GAP} 是运行时插值，解析前替换成参考帧下的 4px
const overlayCss = postcss.parse(
  /export const OVERLAY_CSS = `([\s\S]*?)`;/.exec(overlayStylesSource)![1]!.replace(/\$\{[^}]*\}/g, "4"),
);
function overlayRule(selector: string): Record<string, string> {
  const declarations: Record<string, string> = {};
  overlayCss.walkRules((rule) => {
    if (rule.selector.trim() !== selector) return;
    rule.walkDecls((declaration) => { declarations[declaration.prop] ??= declaration.value; });
  });
  return declarations;
}

describe("画板投影与运行时 CSS 防漂移", () => {
  const settings = make();
  const metrics = playerAppearance({ width: 1280, height: 720 }, settings);
  const style = lineStyle(settings, "primary");
  const container = containerStyle(settings, "primary", { top: 0, height: 40, clipped: false });

  it("内容盒：宽高语义、内边距、圆角、断行与描边绘制顺序逐项一致", () => {
    const base = overlayRule(".line");
    const playerLine = overlayRule(':host([data-coordinate-space="player"]) .line');
    const roleLine = overlayRule('.subtitle[data-role="primary"] .line');

    expect(style.width).toBe(base.width);
    expect(style.maxWidth).toBe(base["max-width"]);
    expect(style.marginInline).toBe(base["margin-inline"]);
    expect(style.overflowWrap).toBe(base["overflow-wrap"]);
    expect(style.whiteSpace).toBe(base["white-space"]);
    expect(style.boxSizing).toBe("content-box");

    for (const part of ["top", "inline", "bottom"]) {
      expect(playerLine.padding).toContain(`--player-line-padding-${part}`);
    }
    expect(style.padding).toBe(`${metrics.paddingTop} ${metrics.paddingInline} ${metrics.paddingBottom}`);
    expect(playerLine["border-radius"]).toContain("--player-line-radius");
    expect(style.borderRadius).toBe(metrics.radius);

    expect(roleLine["paint-order"]).toBe(style.paintOrder);
    expect(style.paintOrder).toBe("stroke fill");
    expect(roleLine["text-shadow"]).toBe(style.textShadow);
  });

  it("字体与颜色：投影解析的变量名与运行时写入点一致", () => {
    const roleLine = overlayRule('.subtitle[data-role="primary"] .line');
    const playerRole = overlayRule(':host([data-coordinate-space="player"]) .subtitle[data-role="primary"] .line');

    expect(playerRole["font-size"]).toContain("--player-primary-subtitle-size");
    expect(overlaySource).toMatch(/--player-primary-subtitle-size",\s*metrics\.primaryFontSize/);
    expect(playerRole["font-size"]).toContain("--primary-subtitle-size");
    expect(style.fontSize).toBe(metrics.primaryFontSize);

    expect(roleLine["font-weight"]).toBe("var(--primary-subtitle-weight, 700)");
    expect(style.fontWeight).toBe(String(settings.primaryFontWeight));
    expect(roleLine["line-height"]).toBe("var(--primary-subtitle-line-height, 1.28)");
    expect(style.lineHeight).toBe(String(settings.primaryLineHeight));
    expect(roleLine.color).toContain("--primary-subtitle-color");
    expect(style.color).toBe(colorWithOpacity(settings.primaryTextColor, settings.primaryTextOpacity));
    expect(roleLine.background).toContain("--primary-subtitle-background");
    expect(style.background).toBe(colorWithOpacity(settings.primaryBackgroundColor, settings.primaryBackgroundOpacity));
    expect(roleLine["-webkit-text-stroke"]).toContain("--primary-subtitle-stroke-width");
    expect(roleLine["-webkit-text-stroke"]).toContain("--primary-subtitle-stroke-color");
    expect(style.WebkitTextStroke).toBe(`${metrics.primaryStrokeWidth} ${settings.primaryStrokeColor}`);
  });

  it("容器：居中、grid、行距、最大宽度单位与运行时同构", () => {
    const base = overlayRule(".subtitle");
    const playerBase = overlayRule(':host([data-coordinate-space="player"]) .subtitle');
    const roleContainer = overlayRule('.subtitle[data-role="primary"]');

    expect(container.display).toBe(base.display);
    expect(container.width).toBe(base.width);
    expect(container.left).toBe(base.left);
    expect(container.transform).toBe("translateX(-50%)");
    expect(base["text-align"]).toBe("center");
    expect(container.textAlign).toBe(base["text-align"]);
    expect(playerBase.gap).toContain("--player-subtitle-line-gap");
    expect(container.gap).toBe(`${metrics.lineGap}px`);
    expect(roleContainer["max-width"]).toMatch(/^var\(--primary-subtitle-max-width,[^)]*\)$/);
    expect(container.maxWidth).toBe(`${settings.primaryMaxWidth}%`);
    expect(overlayControllerSource).toContain('const widthUnit = playerBound ? "%" : "vw";');
  });
});

describe("字段默认值", () => {
  it("双击重置读取与重置外观同一张默认表", () => {
    expect(defaultStyleValue("primary", "FontSize")).toBe(defaults().primaryFontSize);
    expect(defaultStyleValue("secondary", "FontSize")).toBe(defaults().secondaryFontSize);
    expect(defaultStyleValue("secondary", "StrokeWidth")).toBe(defaults().secondaryStrokeWidth);
    expect(defaultCenter("primary")).toBe(defaults().primaryCenterY);
    expect(defaultCenter("secondary")).toBe(defaults().secondaryCenterY);
  });
});
