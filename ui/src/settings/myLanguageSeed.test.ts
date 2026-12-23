import { describe, expect, it } from "vitest";
import { createDefaultSettings, TARGET_LANGUAGE_CODES } from "../../../extension/src/settingsDefaults";

describe("我的语言初值取自浏览器语言", () => {
  it.each([
    ["zh-TW", "zh-Hant"],
    ["zh-HK", "zh-Hant"],
    ["zh-Hans-CN", "zh-Hans"],
    ["zh-CN", "zh-Hans"],
    ["pt-PT", "pt-BR"],
    ["ja-JP", "ja"],
    ["en-US", "en"],
    ["de-AT", "de"],
    ["xx-YY", "en"],
  ])("%s 归一为 %s", (browserLanguage, expected) => {
    expect(createDefaultSettings(browserLanguage).myLanguage).toBe(expected);
  });

  it("归一结果必定是下拉里能选到的一项", () => {
    for (const tag of ["zh-TW", "pt-PT", "ja-JP", "en-GB", "de", "xx-YY", ""]) {
      expect(TARGET_LANGUAGE_CODES).toContain(createDefaultSettings(tag).myLanguage);
    }
  });
});
