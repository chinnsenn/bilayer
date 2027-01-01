// [INPUT]: 依赖字幕来源策略、播放会话和设置默认值。
// [OUTPUT]: 验证翻译指令和 AI 设置。
// [POS]: 设置页回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { describe, expect, it } from "vitest";
import { resolveSubtitles } from "../../../../extension/src/subtitleSourcePolicy";
import { createPlaybackSession } from "../../../../extension/src/content/playbackSession";
import { createDefaultSettings, DEFAULT_TRANSLATION_PROMPT, resolveTranslationStyleGuide } from "../../../../extension/src/settingsDefaults";
import type { NativeSelectionSnapshot } from "../../../../extension/src/runtimeTypes";
import { countMax } from "./counts";
import { isFollowingDefault, STYLE_GUIDE_MAX, storedValueFor, styleBytes } from "./styleGuide";

const tracks = [
  { key: "ja-1", language: "ja", label: "Japanese", type: "manual", format: "text", origin: "human" },
  { key: "en-1", language: "en", label: "English", type: "manual", format: "text", origin: "human" },
] as const;
const selected: NativeSelectionSnapshot = {
  contextKey: "netflix:1", revision: 1, state: "selected", trackKey: "ja-1",
  audioLanguage: "ja", recommendedTrackKey: "ja-1", siteLanguage: "ja",
};

describe("style guide: empty string follows the default prompt", () => {
  it("displays the effective guide and keeps the default represented by an empty string", () => {
    expect(isFollowingDefault("")).toBe(true);
    expect(isFollowingDefault("   ")).toBe(true);
    expect(isFollowingDefault(DEFAULT_TRANSLATION_PROMPT)).toBe(true);
    expect(isFollowingDefault("请口语化")).toBe(false);
    expect(resolveTranslationStyleGuide("")).toBe(DEFAULT_TRANSLATION_PROMPT);
    expect(resolveTranslationStyleGuide("  请口语化  ")).toBe("请口语化");
    expect(storedValueFor(DEFAULT_TRANSLATION_PROMPT)).toBe("");
    expect(storedValueFor("  请口语化  ")).toBe("请口语化");
  });

  it("accepts exactly 2000 UTF-8 bytes of Chinese text and rejects 2001 without truncation", () => {
    const boundary = "字".repeat(666) + "ab";
    expect(styleBytes(boundary)).toBe(STYLE_GUIDE_MAX);
    expect(storedValueFor(boundary)).toBe(boundary);
    expect(storedValueFor("字".repeat(667))).toBeNull();
    expect(storedValueFor("")).toBe("");
    expect(storedValueFor("  \n ")).toBe("");
  });

});

describe("count range", () => {
  it("bounds context subtitles at 4 and defaults to 2", () => {
    expect(countMax()).toBe(4);
    expect(createDefaultSettings("en").aiContextCount).toBe(2);
  });

  it("defaults the AI source to the first subtitle and the wait to on", () => {
    const settings = createDefaultSettings("en");
    expect(settings.aiSource).toEqual({ kind: "first" });
    expect(settings.aiWaitForFirstSubtitle).toBe(true);
  });
});

describe("second subtitle boundaries", () => {
  it("keeps Native only strict when no track matches My language", () => {
    const settings = { ...createDefaultSettings("zh-CN"), secondSubtitle: { kind: "native" as const } };
    settings.myLanguage = "fr";
    const session = { ...createPlaybackSession({ mediaId: "netflix:1", contextKey: "netflix:1" }, settings), nativeSelection: selected };
    const resolved = resolveSubtitles(settings, session, [...tracks], true);
    expect(resolved.secondChoice).toEqual({ kind: "native" });
    expect(resolved.secondMissing).toBe(true);
    expect(resolved.secondTrack).toBeNull();
    expect(resolved.second.source.kind).toBe("none");
  });


  it("同一行永远不选到第一字幕已占用的轨道", () => {
    const settings = createDefaultSettings("zh-CN");
    const session = { ...createPlaybackSession({ mediaId: "netflix:1", contextKey: "netflix:1" }, settings),
      nativeSelection: selected };
    const resolved = resolveSubtitles(settings, session, [...tracks], false);
    expect(resolved.secondTrack?.key ?? "").not.toBe("ja-1");
  });
});
