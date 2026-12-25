import { describe, expect, it } from "vitest";
import { resolveSubtitles } from "../../../../extension/src/subtitleSourcePolicy";
import { createPlaybackSession } from "../../../../extension/src/content/playbackSession";
import { createDefaultSettings, defaultTranslationPrompt } from "../../../../extension/src/settingsDefaults";
import type { NativeSelectionSnapshot } from "../../../../extension/src/runtimeTypes";
import { countMax } from "./counts";
import { editorText, isFollowingDefault, STYLE_GUIDE_MAX, storedValueFor, styleBytes } from "./styleGuide";

const tracks = [
  { key: "ja-1", language: "ja", label: "Japanese", type: "manual", format: "text", origin: "human" },
  { key: "en-1", language: "en", label: "English", type: "manual", format: "text", origin: "human" },
] as const;
const selected: NativeSelectionSnapshot = {
  contextKey: "netflix:1", revision: 1, state: "selected", trackKey: "ja-1",
  audioLanguage: "ja", recommendedTrackKey: "ja-1", siteLanguage: "ja",
};

describe("style guide: empty string follows the default prompt", () => {
  it("shows the current UI language default text while storage stays empty", () => {
    expect(isFollowingDefault("")).toBe(true);
    expect(isFollowingDefault("   ")).toBe(true);
    expect(isFollowingDefault(defaultTranslationPrompt())).toBe(false);
    expect(isFollowingDefault("请口语化")).toBe(false);
    expect(editorText("", "en")).toBe(defaultTranslationPrompt("en"));
    expect(editorText("", "zh_CN")).toBe(defaultTranslationPrompt("zh_CN"));
    expect(editorText("请口语化", "en")).toBe("请口语化");
  });

  it("treats a literal copy of either built-in default as following the default", () => {
    expect(storedValueFor(defaultTranslationPrompt("en"))).toBe("");
    expect(storedValueFor(defaultTranslationPrompt("zh"))).toBe("");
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

  it("provides localized default translation prompts for Chinese and English", () => {
    expect(defaultTranslationPrompt("en")).toContain("You are a professional film and TV subtitle translator");
    expect(defaultTranslationPrompt("en-US")).toContain("You are a professional film and TV subtitle translator");
    expect(defaultTranslationPrompt("ja")).toContain("You are a professional film and TV subtitle translator");
    expect(defaultTranslationPrompt("zh-CN")).toContain("你是一位专业的影视字幕翻译员");
    expect(defaultTranslationPrompt("zh_TW")).toContain("你是一位专业的影视字幕翻译员");
    expect(defaultTranslationPrompt()).toContain("You are a professional film and TV subtitle translator");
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
