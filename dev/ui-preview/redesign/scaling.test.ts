import { describe, expect, it } from "vitest";
import {
  computeScaledMetrics,
  FONT_MAP,
  SUBTITLE_SAMPLES_MAP,
  type FontFamilyKey,
  type SampleMode,
} from "./types";

describe("redesign/types: computeScaledMetrics 窄画板连续反馈验证", () => {
  const narrowWidths = [230, 300, 390];
  const REFERENCE_WIDTH = 1280;

  for (const width of narrowWidths) {
    const scale = width / REFERENCE_WIDTH;

    it(`在宽度 ${width}px 下，字号 24、25、26、28 均产生严格递增且互不相同的输出`, () => {
      const sizes = [24, 25, 26, 28];
      const outputs = sizes.map((s) => computeScaledMetrics(s, 0, scale).fontSizePx);

      // 验证无任何相邻值退化为相同数值
      for (let i = 0; i < outputs.length - 1; i++) {
        expect(outputs[i + 1]!).toBeGreaterThan(outputs[i]!);
      }
    });

    it(`在宽度 ${width}px 下，描边 0、0.5、1.0、1.5 均产生严格递增且互不相同的输出`, () => {
      const strokes = [0, 0.5, 1.0, 1.5];
      const outputs = strokes.map((st) => computeScaledMetrics(24, st, scale).strokeWidthPx);

      for (let i = 0; i < outputs.length - 1; i++) {
        expect(outputs[i + 1]!).toBeGreaterThan(outputs[i]!);
      }
    });
  }
});

describe("redesign/types: 样本模式与字体映射完整性（无内部静默回退）", () => {
  it("穷尽覆盖所有 SampleMode 且注音样本包含结构化 Ruby 片段", () => {
    const modes: SampleMode[] = ["regular", "long", "ruby"];
    for (const mode of modes) {
      const sample = SUBTITLE_SAMPLES_MAP[mode];
      expect(sample).toBeDefined();
      expect(sample.primaryText.length).toBeGreaterThan(0);
      expect(sample.secondaryText.length).toBeGreaterThan(0);
    }
    const rubySample = SUBTITLE_SAMPLES_MAP.ruby;
    expect(rubySample.primaryRuby).toBeDefined();
    expect(rubySample.primaryRuby!.some((seg) => Boolean(seg.ruby))).toBe(true);
  });

  it("穷尽覆盖所有 FontFamilyKey 且字体栈非空", () => {
    const families: FontFamilyKey[] = ["system", "sans", "serif", "rounded"];
    for (const family of families) {
      const fontStack = FONT_MAP[family];
      expect(fontStack).toBeDefined();
      expect(fontStack.length).toBeGreaterThan(0);
    }
  });
});
