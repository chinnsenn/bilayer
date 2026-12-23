import { describe, expect, it } from "vitest";
import type { PlaybackSession } from "../../../extension/src/settingsTypes";
import { createDefaultSettings } from "../../../extension/src/settingsDefaults";
import { createPlaybackSession } from "../../../extension/src/content/playbackSession";
import { toView } from "../contracts/view";
import { applyUpdate, commitUpdate, createGenerationFence, revertOnFailure } from "./apply";

const session = (over: Partial<PlaybackSession> = {}): PlaybackSession => ({
  ...createPlaybackSession({ mediaId: "netflix:1", contextKey: "netflix:1" }, createDefaultSettings("zh-CN")),
  ...over,
});
const ready = { status: "ready" as const, reason: null };
const absent = { source: { kind: "none" as const }, status: "off" as const, reason: null };

describe("apply 与 generation fence", () => {
  it("保存失败整体恢复，不留半次交换", async () => {
    const before = createDefaultSettings("zh-CN");
    const update = { firstSubtitleOnTop: !before.firstSubtitleOnTop, translationOnly: !before.translationOnly };
    const result = await commitUpdate(before, update, async () => {
      throw new Error("quota");
    });
    expect(result.ok).toBe(false);
    expect(result.settings).toEqual(before);
  });

  it("保存成功返回应用后的设置", async () => {
    const before = createDefaultSettings("zh-CN");
    const result = await commitUpdate(before, { translationOnly: true }, async () => undefined);
    expect(result.ok).toBe(true);
    expect(result.settings.translationOnly).toBe(true);
    expect(before.translationOnly).toBe(false);
  });

  it("revertOnFailure 覆盖 update 涉及的全部字段", () => {
    const before = createDefaultSettings("zh-CN");
    const update = { firstSubtitleOnTop: false, primaryFontSize: 30, primaryCenterY: 72 };
    expect(revertOnFailure(before, update)).toEqual({
      firstSubtitleOnTop: before.firstSubtitleOnTop,
      primaryFontSize: before.primaryFontSize,
      primaryCenterY: before.primaryCenterY,
    });
  });

  it("applyUpdate 不改变原对象", () => {
    const before = createDefaultSettings("zh-CN");
    const next = applyUpdate(before, { primaryFontSize: 32 });
    expect(next.primaryFontSize).toBe(32);
    expect(before.primaryFontSize).toBe(24);
  });

  it("fence 丢弃旧 token", () => {
    const fence = createGenerationFence();
    const first = fence.issue();
    const second = fence.issue();
    expect(fence.isCurrent(first)).toBe(false);
    expect(fence.isCurrent(second)).toBe(true);
  });
});

describe("toView", () => {
  it("第一字幕在上时按逻辑顺序投影", () => {
    const view = toView(session({ firstSubtitleOnTop: true }), {
      first: { source: { kind: "track", key: "ja", language: "ja" }, ...ready },
      second: { source: { kind: "ai", language: "zh-Hans" }, status: "waiting", reason: null },
    });
    expect(view.primary.logicalSubtitle).toBe("first");
    expect(view.secondary.logicalSubtitle).toBe("second");
    expect(view.firstSubtitleOnTop).toBe(true);
    expect(view.primary.hidden).toBe(false);
  });

  it("上下行互换只换位置，不交换来源身份", () => {
    const resolved = {
      first: { source: { kind: "track" as const, key: "ja", language: "ja" }, ...ready },
      second: { source: { kind: "track" as const, key: "en", language: "en" }, ...ready },
    };
    const top = toView(session({ firstSubtitleOnTop: true }), resolved);
    const bottom = toView(session({ firstSubtitleOnTop: false }), resolved);
    expect(bottom.primary.logicalSubtitle).toBe("second");
    expect(bottom.primary.source).toEqual(top.secondary.source);
    expect(bottom.secondary.source).toEqual(top.primary.source);
  });

  it("只显示译文在有 AI 第二行时隐藏第一行", () => {
    const view = toView(session({ translationOnly: true }), {
      first: { source: { kind: "track", key: "ja", language: "ja" }, ...ready },
      second: { source: { kind: "ai", language: "zh-Hans" }, status: "waiting", reason: null },
    });
    const first = view.primary.logicalSubtitle === "first" ? view.primary : view.secondary;
    expect(first.hidden).toBe(true);
  });

  it("只显示译文在第二行不是 AI 时仍显示第一行", () => {
    const view = toView(session({ translationOnly: true }), {
      first: { source: { kind: "track", key: "ja", language: "ja" }, ...ready },
      second: { source: { kind: "track", key: "en", language: "en" }, ...ready },
    });
    const first = view.primary.logicalSubtitle === "first" ? view.primary : view.secondary;
    expect(first.hidden).toBe(false);
  });

  it("显示开关关闭隐藏两行", () => {
    const resolved = {
      first: { source: { kind: "track" as const, key: "ja", language: "ja" }, ...ready },
      second: { source: { kind: "track" as const, key: "en", language: "en" }, ...ready },
    };
    const view = toView(session({ subtitlesVisible: false }), resolved);
    expect(view.primary.hidden).toBe(true);
    expect(view.secondary.hidden).toBe(true);
  });

  it("无来源的行隐藏，不猜占位正文", () => {
    const view = toView(session(), { first: { ...absent }, second: { ...absent } });
    expect(view.primary.hidden).toBe(true);
    expect(view.secondary.hidden).toBe(true);
    expect(view.primary.source).toEqual({ kind: "none" });
  });

});

