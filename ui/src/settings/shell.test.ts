import { describe, expect, it, vi } from "vitest";
import en from "../../../extension/locales/en.json";
import zhCn from "../../../extension/locales/zh_CN.json";
import { DEFAULT_GUIDANCE } from "../../../extension/src/settingsDefaults";
import type { GuidanceState } from "../../../extension/src/settingsTypes";
import { DEFAULT_GROUP, GROUP_IDS, GROUPS, resolveGroupId } from "./groups";
import { SETTINGS_GUIDE_STEPS, createSettingsGuide, initialGroup, tabUrl, type SettingsGuidePort } from "./shell";

function port(guidance: GuidanceState = { ...DEFAULT_GUIDANCE }): SettingsGuidePort & { marks: string[] } {
  const marks: string[] = [];
  return {
    marks,
    read: async () => guidance,
    mark: async (mark) => {
      marks.push(mark);
      return true;
    },
  };
}

describe("五组导航", () => {
  it("顺序为字幕、外观、AI、数据、关于", () => {
    expect(GROUPS.map((group) => group.id)).toEqual(["subtitles", "appearance", "ai", "data", "about"]);
    expect(GROUP_IDS).toEqual(["subtitles", "appearance", "ai", "data", "about"]);
    expect(DEFAULT_GROUP).toBe("subtitles");
  });


  it("?tab= 只接受当前五组；旧组名不再解析", () => {
    expect(initialGroup("?tab=ai")).toBe("ai");
    expect(initialGroup("?tab=data")).toBe("data");
    expect(initialGroup("?tab=services")).toBe("subtitles");
    expect(initialGroup("?tab=cache")).toBe("subtitles");
    expect(initialGroup("")).toBe("subtitles");
    expect(resolveGroupId("usage")).toBeNull();
    expect(resolveGroupId(3)).toBeNull();
  });

  it("切组写回 ?tab= 并保留其它查询参数", () => {
    expect(tabUrl("https://example.test/settings.html?tab=ai&lang=zh", "about"))
      .toBe("https://example.test/settings.html?tab=about&lang=zh");
    expect(tabUrl("not a url", "data")).toBeNull();
  });
});

describe("settingsSeen 引导", () => {
  it("每步都有独立标题与正文，标题承接可访问名", () => {
    expect(SETTINGS_GUIDE_STEPS.map((step) => step.titleKey)).toEqual([
      "settingsGuideLanguageTitle",
      "settingsGuideSecondTitle",
      "settingsGuideAiTitle",
    ]);
    for (const step of SETTINGS_GUIDE_STEPS) {
      expect(Object.hasOwn(en, step.titleKey), step.titleKey).toBe(true);
      expect(Object.hasOwn(zhCn, step.titleKey), step.titleKey).toBe(true);
      expect(Object.hasOwn(en, step.messageKey), step.messageKey).toBe(true);
      expect(Object.hasOwn(zhCn, step.messageKey), step.messageKey).toBe(true);
    }
    expect(SETTINGS_GUIDE_STEPS.every((step) => step.messageKey !== step.titleKey)).toBe(true);
  });

  it("后台已看过时不显示，也不写入", async () => {
    const bridge = port({ ...DEFAULT_GUIDANCE, settingsSeen: true });
    const guide = createSettingsGuide(bridge);
    const snapshot = await guide.open();
    expect(snapshot.active).toBe(false);
    expect(snapshot.error).toBeNull();
    expect(bridge.marks).toEqual([]);
  });

  it("未看过时显示第一步；前进两次后最后一步直接保存", async () => {
    const bridge = port();
    const guide = createSettingsGuide(bridge);
    expect((await guide.open()).active).toBe(true);
    expect((await guide.advance()).step).toBe(1);
    expect((await guide.advance()).step).toBe(2);
    const done = await guide.advance();
    expect(done.active).toBe(false);
    expect(bridge.marks).toEqual(["settingsSeen"]);
  });

  it("保存失败不宣称已记住，可重试并只在成功后收起", async () => {
    const bridge = port();
    bridge.mark = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const guide = createSettingsGuide(bridge);
    await guide.open();
    await guide.advance();
    await guide.advance();
    const failed = await guide.advance();
    expect(failed.error).toBe("save");
    expect(failed.active).toBe(true);
    const retried = await guide.retry();
    expect(retried.error).toBeNull();
    expect(bridge.mark).toHaveBeenCalledTimes(2);
  });

  it("标记抛错按保存失败处理，不把异常当成功", async () => {
    const bridge = port();
    bridge.mark = vi.fn().mockRejectedValue(new Error("boom"));
    const guide = createSettingsGuide(bridge);
    await guide.open();
    await guide.skip();
    expect(guide.snapshot().error).toBe("save");
  });

  it("读取失败报错且不显示引导，也不当成已看过", async () => {
    const bridge = port();
    bridge.read = vi.fn().mockRejectedValue(new Error("unavailable"));
    const guide = createSettingsGuide(bridge);
    const snapshot = await guide.open();
    expect(snapshot.active).toBe(false);
    expect(snapshot.error).toBe("read");
    expect(bridge.marks).toEqual([]);
  });

  it("读取返回空时同样不显示，重试重新读取", async () => {
    const bridge = port();
    bridge.read = vi.fn().mockResolvedValueOnce(null).mockResolvedValue({ ...DEFAULT_GUIDANCE });
    const guide = createSettingsGuide(bridge);
    expect((await guide.open()).error).toBe("read");
    const retried = await guide.retry();
    expect(retried.error).toBeNull();
    expect(retried.active).toBe(true);
  });

  it("跳过同样走真实保存；保存中重复前进不并发写入", async () => {
    const bridge = port();
    const pending = Promise.withResolvers<boolean>();
    bridge.mark = vi.fn().mockImplementation(() => pending.promise);
    const guide = createSettingsGuide(bridge);
    await guide.open();
    const first = guide.skip();
    expect(guide.snapshot().busy).toBe(true);
    expect((await guide.advance()).busy).toBe(true);
    pending.resolve(true);
    expect((await first).active).toBe(false);
    expect(bridge.mark).toHaveBeenCalledTimes(1);
  });

  it("清除错误只动本地提示，不重复写后台", async () => {
    const bridge = port();
    bridge.mark = vi.fn().mockResolvedValue(false);
    const guide = createSettingsGuide(bridge);
    await guide.open();
    await guide.skip();
    expect(guide.clearError().error).toBeNull();
    expect(bridge.mark).toHaveBeenCalledTimes(1);
  });
});
