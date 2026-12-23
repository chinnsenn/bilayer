import { describe, expect, it, vi } from "vitest";
import { DEFAULT_GUIDANCE } from "../../../extension/src/settingsDefaults";
import { coachProgress, createPlaybackGuidance, type GuidancePort } from "./guidance";

function port(): GuidancePort {
  return {
    read: async () => ({ ...DEFAULT_GUIDANCE }),
    mark: async () => ({ ok: true }),
    dismissAi: async () => ({ ok: true }),
  };
}

describe("播放器引导", () => {
  it("标记保存失败不宣称已看过，下一次可重试", async () => {
    const bridge = port();
    bridge.mark = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true });
    const guidance = createPlaybackGuidance(bridge);
    expect(await guidance.showOnce("panelSeen")).toBe(false);
    expect(await guidance.showOnce("panelSeen")).toBe(true);
    expect(await guidance.showOnce("panelSeen")).toBe(false);
  });
  it("读取或写入抛错不锁死一次性提示", async () => {
    const bridge = port();
    bridge.read = vi
      .fn()
      .mockRejectedValueOnce(new Error("read"))
      .mockResolvedValue({ ...DEFAULT_GUIDANCE });
    const guidance = createPlaybackGuidance(bridge);
    expect(await guidance.showOnce("entrySeen")).toBe(false);
    expect(await guidance.showOnce("entrySeen")).toBe(true);
  });
  it("后台已看过的标记不再曝光或重复写入", async () => {
    const bridge = port();
    bridge.read = async () => ({ ...DEFAULT_GUIDANCE, settingsSeen: true });
    bridge.mark = vi.fn();
    expect(await createPlaybackGuidance(bridge).showOnce("settingsSeen")).toBe(false);
    expect(bridge.mark).not.toHaveBeenCalled();
  });
  it("永久拒绝保存失败必须交还失败给视图", async () => {
    const bridge = port();
    bridge.dismissAi = async () => ({ ok: false });
    expect(await createPlaybackGuidance(bridge).dismissAi()).toEqual({ ok: false });
  });
});

describe("coach 进度", () => {
  it.each([0, 1, 2, 3, 4, 20])("最多展示三步：输入 %i 个目标", (count) => {
    const progress = coachProgress(0, count);
    expect(progress.total).toBe(Math.min(count, 3));
  });
  it("最后一步不能索引第四个目标", () => {
    expect(coachProgress(3, 4)).toEqual({ index: 2, total: 3, last: true });
    expect(coachProgress(1, 3).last).toBe(false);
  });
});
