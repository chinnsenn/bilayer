import { describe, expect, it } from "vitest";
import { availableHeights, bottomLineOf, pickDensity, placePanel, viewportFlags, type Density } from "./fit";

const player = { left: 100, top: 50, right: 740, bottom: 410 };
const button = { left: 690, right: 730, top: 370, bottom: 406 };
const heights: Record<Density, number> = { std: 330, compact: 200, min: 126, bar: 98, tiny: 98 };

describe("控制栏上方几何", () => {
  it("底线固定在图标上方 8px，可用高度扣除顶部 16px", () => {
    expect(bottomLineOf(button)).toBe(362);
    expect(availableHeights(player, bottomLineOf(button))).toEqual({ clear: 296, inside: 328 });
  });
  it("超出播放器底部的底线不增加可用高度", () => {
    expect(availableHeights(player, 500)).toEqual({ clear: 328, inside: 328 });
  });
  it("锚点上方没有空间时不借用控制栏下方空间", async () => {
    const limits = availableHeights(player, 50);
    expect(limits.clear).toBe(-16);
    expect(await pickDensity((d) => heights[d], { ...limits, playerHeight: 360 })).toBe("tiny");
  });
  it.each([
    [330, "std"], [329, "compact"], [200, "compact"], [199, "min"],
    [126, "min"], [125, "bar"], [98, "bar"], [97, "tiny"],
  ] as const)("可用高度 %s 选择 %s", async (clear, expected) => {
    expect(await pickDensity((d) => heights[d], { clear, inside: 360, playerHeight: 400 })).toBe(expected);
  });
  it("播放器矮于 60px 不测量直接 tiny", async () => {
    let called = 0;
    expect(await pickDensity(() => {
      called++;
      return 1;
    }, { clear: 100, inside: 100, playerHeight: 59 })).toBe("tiny");
    expect(called).toBe(0);
  });
  it("矮于 360px 的播放器只用最小档或更窄的退路", async () => {
    const seen: Density[] = [];
    expect(await pickDensity((density) => {
      seen.push(density);
      return heights[density];
    }, { clear: 340, inside: 340, playerHeight: 359 })).toBe("min");
    expect(seen).toEqual(["min"]);
    const narrow: Density[] = [];
    expect(await pickDensity((density) => {
      narrow.push(density);
      return heights[density];
    }, { clear: 100, inside: 100, playerHeight: 359 })).toBe("bar");
    expect(narrow).toEqual(["min", "bar"]);
    expect(await pickDensity((density) => heights[density], { clear: 340, inside: 340, playerHeight: 360 })).toBe("std");
  });
  it("按密度依次异步测量并在首个可用档停止", async () => {
    const seen: Density[] = [];
    expect(await pickDensity(async (density) => {
      seen.push(density);
      return heights[density];
    }, { clear: 210, inside: 348, playerHeight: 360 })).toBe("compact");
    expect(seen).toEqual(["std", "compact"]);
  });
  it("边缘入口水平夹在播放器内 16px，纵向仍保持 8px", () => {
    expect(placePanel(button, player, { width: 320, height: 200 })).toEqual({ left: 404, top: 162 });
    expect(placePanel({ ...button, left: 110, right: 150 }, player, { width: 320, height: 200 }).left).toBe(116);
  });
  it("播放器只够放下面板时，收窄左右边距并保持锚线", () => {
    const narrow = { ...player, right: 350 };
    expect(placePanel(button, narrow, { width: 240, height: 100 })).toEqual({ left: 105, top: 262 });
  });
  it("空间足够时以按钮中心对齐", () => {
    const center = { ...button, left: 380, right: 420 };
    expect(placePanel(center, player, { width: 200, height: 100 })).toEqual({ left: 300, top: 262 });
  });
  it("超高面板仍维持锚点底线，由选档控制高度", () => {
    expect(placePanel(button, player, { width: 320, height: 330 }).top).toBe(32);
  });
  it("640 起为宽，360 以下为窄", () => {
    expect(viewportFlags(640)).toEqual({ wide: true, narrow: false });
    expect(viewportFlags(639)).toEqual({ wide: false, narrow: false });
    expect(viewportFlags(359)).toEqual({ wide: false, narrow: true });
    expect(viewportFlags(360).narrow).toBe(false);
  });
});
