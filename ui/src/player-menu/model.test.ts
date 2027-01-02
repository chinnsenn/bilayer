// [INPUT]: 依赖播放会话、菜单模型与多语言文案。
// [OUTPUT]: 验证各站字幕入口、嵌入帧能力、选轨与面板状态。
// [POS]: 播放器精简面板的模型测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { describe, it, expect, vi } from "vitest";
import { createTranslator } from "../../../extension/src/i18n";
import englishCopy from "../../../extension/locales/en.json";
import chineseCopy from "../../../extension/locales/zh_CN.json";
const en: Record<string, string> = englishCopy;
const zh: Record<string, string> = chineseCopy;
import { createDefaultSettings } from "../../../extension/src/settingsDefaults";
import type { PlayerMenuState } from "../contracts/playerMenu";
import { buildPanelModel, noticeOf } from "./model";
import {
  createPlaybackSession,
  reducePlaybackSession,
} from "../../../extension/src/content/playbackSession";
import type { PlaybackSession } from "../../../extension/src/settingsTypes";
const { t } = createTranslator();
function state(): PlayerMenuState {
  const settings = createDefaultSettings("zh-CN");
  return {
    settings,
    session: {
      mediaId: "youtube:abc",
      contextKey: "abc",
      secondOverride: null,
      firstSubtitleOnTop: true,
      targetLanguageOverride: null,
      aiSourceOverride: null,
      translationOnly: false,
      subtitlesVisible: true,
      timingOffsetMs: 0,
    },
    tracks: [{ key: "en", language: "en", label: "English", type: "manual", origin: "human", format: "text" }],
    nativeSelection: {
      state: "selected", trackKey: "en", contextKey: "abc", revision: 1,
      audioLanguage: "en", recommendedTrackKey: "en", siteLanguage: "en",
    },
    resolved: {
      first: { source: { kind: "track", key: "en", language: "en" }, status: "ready", reason: null },
      second: { source: { kind: "none" }, status: "off", reason: null },
      secondChoice: { kind: "auto" },
      aiSourceTrackKey: "en",
      aiSourceFallsBackToFirst: false,
    },
    subtitleAvailability: "available",
    providerReadiness: { configured: true },
    siteId: "youtube",
    nativeMenuStatus: "unavailable",
    readiness: null,
  };
}
describe("本片菜单", () => {
  it("第一字幕、第二字幕和 AI 来源均标明站点译文的来源轨", () => {
    const input = state();
    input.tracks = [...input.tracks, {
      key: "en-zh", label: "English → Chinese", language: "zh-Hans", type: "translated",
      format: "text", origin: "site-translation", baseTrackKey: "en",
    }];
    const model = buildPanelModel(input, t);
    const expected = `${t("langEn")} · ${t("playerMenuTrackHuman")} → ${t("langZhHans")}`;
    expect(model.first[1].label).toBe(expected);
    expect(model.second.find(choice => choice.value === "track:en-zh")?.label).toBe(expected);
    expect(model.sources.find(choice => choice.value === "en-zh")?.label).toBe(expected);
  });
  it("本片目标语言与只显示译文优先于共用默认，不改输入设置", () => {
    const input = state();
    input.settings.translationOnly = true;
    input.resolved.secondChoice = { kind: "ai" };
    input.session.translationOnly = false;
    input.session.targetLanguageOverride = "ja";
    const before = structuredClone(input.settings);
    const model = buildPanelModel(input, t);
    expect(model.target).toBe("ja");
    expect(model.translationOnly).toBe(false);
    expect(model.ai).toBe(true);
    expect(input.settings).toEqual(before);
  });
  it("AI without a service remains an AI choice and exposes a separate connection action", () => {
    const input = state();
    input.providerReadiness.configured = false;
    input.resolved.secondChoice = { kind: "ai" };
    input.resolved.second = { source: { kind: "ai", language: "zh-Hans" }, status: "unavailable", reason: "providerMissing" };
    const model = buildPanelModel(input, t);
    const ai = model.second.find((item) => item.value === "ai")!;
    expect(ai.disabled).toBe(false);
    expect(ai.action).toEqual({ type: "secondSubtitle", value: { kind: "ai" } });
    expect(model.connectService).toBe(true);
  });
  it("图片第一字幕即使当前提示是缺服务，也禁止 AI", () => {
    const input = state();
    input.tracks = [{ ...input.tracks[0]!, format: "image" }];
    input.providerReadiness.configured = false;
    input.readiness = "providerMissing";
    expect(buildPanelModel(input, t).second.find((item) => item.value === "ai")!.disabled).toBe(
      true,
    );
  });
  it("只列文字轨并按真实选择高亮，不猜第一条", () => {
    const input = state();
    input.tracks = [
      ...input.tracks,
      {
        key: "img",
        language: "ja",
        label: "Japanese",
        type: "image",
        origin: "human",
        format: "image",
      },
    ];
    input.nativeSelection = { ...input.nativeSelection, state: "off", trackKey: null };
    const model = buildPanelModel(input, t);
    expect(model.first.map((item) => item.value)).toEqual(["en"]);
    expect(model.firstValue).toBe("");
  });
  it("highlights Native-only as a mode and concrete tracks by exact key", () => {
    const input = state();
    const french = { ...input.tracks[0]!, key: "fr", language: "fr", label: "French" };
    input.tracks = [...input.tracks, { ...french, key: "fr-other", label: "French alternate" }, french];
    input.resolved.secondChoice = { kind: "native" };
    input.resolved.second = { source: { kind: "none" }, status: "unavailable", reason: "secondMissing" };
    expect(buildPanelModel(input, t).secondValue).toBe("native");
    input.resolved.secondChoice = { kind: "track", trackKey: "fr" };
    input.resolved.second = { source: { kind: "track", key: "fr", language: "fr" }, status: "ready", reason: null };
    const model = buildPanelModel(input, t);
    expect(model.secondValue).toBe("track:fr");
    expect(model.second.find((choice) => choice.value === model.secondValue)?.action).toEqual({
      type: "secondSubtitle", value: { kind: "track", trackKey: "fr" },
    });
  });
  it("单个错误至多一个恢复动作；读取中不提供重复读取", () => {
    const input = state();
    input.readiness = "reading";
    expect(noticeOf(input, t)?.action).toBeNull();
    input.readiness = "bodyFailed";
    expect(noticeOf(input, t)?.action).toEqual({ type: "reload" });
    input.readiness = "providerMissing";
    expect(noticeOf(input, t)?.action).toEqual({ type: "connectProvider" });
  });

  it.each([
    ["noVideo", null],
    ["reading", null],
    ["unread", "reload"],
    ["noTracks", "reload"],
    ["firstMissing", null],
    ["bodyFailed", "reload"],
    ["providerMissing", "connectProvider"],
    ["sourceNotText", null],
    ["sourceUnavailable", null],
  ] as const)("状态 %s 提供唯一恢复动作", (readiness, action) => {
    const input = state();
    input.readiness = readiness;
    const notice = noticeOf(input, t)!;
    expect(notice.action?.type ?? null).toBe(action);
    if (!action) expect(notice.actionLabel).toBe("");
  });

  it("每种独立提示状态在中英文案包里都有真实文案", () => {
    for (const readiness of [
      "noVideo", "reading", "unread", "noTracks", "firstMissing",
      "bodyFailed", "providerMissing", "sourceNotText", "sourceUnavailable",
    ] as const) {
      const input = state();
      input.readiness = readiness;
      const key = noticeOf(input, t)!.text;
      expect(en[key], `en: ${readiness}`).toBeTruthy();
      expect(zh[key], `zh_CN: ${readiness}`).toBeTruthy();
    }
  });

  it.each([
    ["native", "No Spanish native subtitles are available for this video."],
    ["track", "The selected subtitle track is no longer available."],
  ] as const)("%s 缺失保留一条具体提示、状态与请求选择", async (kind, expected) => {
    const translator = createTranslator();
    translator.instance.addResourceBundle("en", "translation", en, true, true);
    await translator.instance.changeLanguage("en");
    const input = state();
    input.settings.myLanguage = "es";
    input.readiness = "secondMissing";
    input.resolved.secondChoice = kind === "native" ? { kind: "native" } : { kind: "track", trackKey: "gone" };
    input.resolved.second = { source: { kind: "none" }, status: "unavailable", reason: "secondMissing" };
    const model = buildPanelModel(input, translator.t);
    expect(model.notice?.text).toBe(expected);
    expect(model.notice?.action).toBeNull();
    expect(model.blocking).toBe(false);
    expect(model.secondValue).toBe(kind === "native" ? "native" : "track:gone");
    expect(input.readiness).toBe("secondMissing");
  });

  it("正常就绪不显示提示", () => {
    expect(noticeOf(state(), t)).toBeNull();
  });

  it("本片具体轨选择写入会话覆盖，不写默认或 storage", async () => {
    const storage = vi.fn();
    vi.stubGlobal("chrome", { storage: { local: { set: storage } } });
    const input = state();
    const defaults = createDefaultSettings("zh-CN");
    input.settings = defaults;
    const before = structuredClone(defaults);
    const session = createPlaybackSession({ mediaId: "youtube:abc", contextKey: "abc" }, defaults);
    const trackChoice = buildPanelModel(input, t).second.find((choice) => choice.value === "track:en")!;
    expect(trackChoice.action.type).toBe("secondSubtitle");
    if (trackChoice.action.type === "secondSubtitle") {
      input.session = reducePlaybackSession(session, trackChoice.action)!;
      input.resolved.secondChoice = trackChoice.action.value;
    }
    expect(buildPanelModel(input, t).secondValue).toBe("track:en");
    expect(input.settings).toEqual(before);
    expect(storage).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("换片会话初始化复制 translationOnly 默认，而已有本片覆盖独立", () => {
    const input = state();
    input.settings.translationOnly = true;
    const defaults = createDefaultSettings("zh-CN");
    defaults.translationOnly = true;
    input.session = createPlaybackSession({ mediaId: "youtube:abc", contextKey: "abc" }, defaults);
    expect(buildPanelModel(input, t).translationOnly).toBe(true);
    input.session = reducePlaybackSession(input.session as PlaybackSession, {
      type: "translationOnly",
      value: false,
    })!;
    expect(buildPanelModel(input, t).translationOnly).toBe(false);
    expect(input.settings.translationOnly).toBe(true);
  });

  it("AI 目标语言及来源默认可被本片精确文本轨覆盖", () => {
    const input = state();
    input.settings.aiSource = { kind: "language", language: "en" };
    expect(buildPanelModel(input, t).sourceValue).toBe("language:en");
    expect(buildPanelModel(input, t).target).toBe("zh-Hans");
    input.session.aiSourceOverride = { kind: "track", trackKey: "en" };
    input.session.targetLanguageOverride = "ko";
    const model = buildPanelModel(input, t);
    expect(model.sourceValue).toBe("en");
    expect(model.target).toBe("ko");
    expect(model.sources.find((choice) => choice.value === "en")?.action).toEqual({
      type: "aiSource",
      value: { kind: "track", trackKey: "en" },
    });
  });

  it.each([
    ["asr", "ai-zh", "playerMenuPlatformGenerated"],
    ["site-translation", "translated", "playerMenuPlatformTranslation"],
  ] as const)("平台 %s 字幕的来源写在本地化轨道名里", (origin, key, suffix) => {
    const input = state();
    const track = {
      key,
      label: "Chinese",
      language: "zh-Hans",
      type: key,
      format: "text" as const,
    };
    input.tracks =
      origin === "asr" ? [{ ...track, origin }] : [{ ...track, origin, baseTrackKey: "en" }];
    const model = buildPanelModel(input, t);
    const expected = `${t("langZhHans")} · ${t(suffix)}`;
    expect(model.first[0].label).toBe(expected);
    expect(model.second.find((choice) => choice.value === `track:${key}`)?.label).toBe(expected);
  });

  it.each([
    ["en", "Korean · ASR", "Japanese · human"],
    ["zh_CN", "韩语 · 自动生成", "日语 · 人工"],
  ] as const)("%s 界面的语言名按界面语言显示", async (locale, korean, japanese) => {
    const translator = createTranslator();
    translator.instance.addResourceBundle("en", "translation", en, true, true);
    translator.instance.addResourceBundle("zh_CN", "translation", zh, true, true);
    await translator.instance.changeLanguage(locale);
    const input = state();
    input.tracks = [
      { key: "ko-asr", language: "ko", label: "한국어", type: "asr", origin: "asr", format: "text" },
      { key: "ja-human", language: "ja", label: "日本語", type: "manual", origin: "human", format: "text" },
    ];
    input.nativeSelection = {
      state: "selected",
      trackKey: "ko-asr",
      contextKey: "abc",
      revision: 2,
      audioLanguage: "ja",
      recommendedTrackKey: "ko-asr",
      siteLanguage: "ja",
    };
    const model = buildPanelModel(input, translator.t);
    expect(model.first.find((choice) => choice.value === "ko-asr")?.label).toBe(korean);
    expect(model.first.find((choice) => choice.value === "ja-human")?.label).toBe(japanese);
    expect(model.second.find((choice) => choice.value === "track:ko-asr")?.label).toBe(korean);
    expect(model.sources.find((choice) => choice.value === "ja-human")?.label).toBe(japanese);
    expect(model.second.find((choice) => choice.value === "auto")?.label).toBe(
      `${translator.t("playerMenuAuto")} · ${translator.t("langZhHans")}`,
    );
  });

  it.each([
    ["bilibili", true], ["youtube", true], ["ted", true], ["vimeo", true], ["netflix", false],
  ] as const)("%s 的本片显示入口", (siteId, visible) => {
    const input = state();
    input.siteId = siteId;
    input.session.subtitlesVisible = false;
    const model = buildPanelModel(input, t);
    expect(model.showVisibility).toBe(visible);
    expect(model.visible).toBe(false);
  });

  it.each(["auto", "ai"] as const)("嵌入帧仅展示原生双轨，保留顶层 %s 偏好", (kind) => {
    const input = state();
    input.siteId = "vimeo";
    input.nativeOnly = true;
    input.providerReadiness.configured = false;
    input.resolved.secondChoice = { kind };
    input.resolved.second = { source: { kind: "ai", language: "zh-Hans" }, status: "unavailable", reason: "providerMissing" };
    input.session.aiSourceOverride = { kind: "language", language: "ja" };
    input.glossary = { mediaId: "vimeo:42", contextKey: "42", sourceLanguage: "en", targetLanguage: "ja" };
    for (const readiness of ["providerMissing", "sourceNotText", "sourceUnavailable"] as const) {
      input.readiness = readiness;
      const model = buildPanelModel(input, t);
      expect(model).toMatchObject({
        nativeOnly: true, ai: false, connectService: false, showVisibility: true, targetVisible: false,
        sources: [], languages: [], secondValue: "native", notice: null,
      });
      expect(model.glossary).toBeUndefined();
      expect(model.second.map(item => item.value)).toEqual(["off", "native", "track:en"]);
    }
    input.nativeOnly = false;
    const full = buildPanelModel(input, t);
    expect(full.secondValue).toBe(kind);
    expect(full.second.map(item => item.value)).toEqual(["off", "auto", "native", "ai", "track:en"]);
    expect(full.glossary).toEqual(input.glossary);
  });

  it("原生轨读取失败仍可重试，已消失的精确轨保留占位", () => {
    const input = state();
    input.nativeOnly = true;
    input.readiness = "bodyFailed";
    input.resolved.secondChoice = { kind: "track", trackKey: "gone" };
    const model = buildPanelModel(input, t);
    expect(model.notice?.action).toEqual({ type: "reload" });
    expect(model.secondValue).toBe("track:gone");
    expect(model.second.at(-1)).toMatchObject({ value: "track:gone", disabled: true });
  });

  it("只有读取中/无视频/无轨道/读取失败阻断整块，其余状态保留行", () => {
    for (const readiness of [
      "noVideo", "reading", "unread", "noTracks",
    ] as const) {
      const input = state();
      input.readiness = readiness;
      expect(buildPanelModel(input, t).blocking, readiness).toBe(true);
    }
    for (const readiness of [
      "firstMissing", "secondMissing", "bodyFailed", "providerMissing",
      "sourceNotText", "sourceUnavailable", null,
    ] as const) {
      const input = state();
      input.readiness = readiness;
      expect(buildPanelModel(input, t).blocking, String(readiness)).toBe(false);
    }
  });

  it("非文字源禁用 AI 并附说明，即使当前没有就绪提示", () => {
    const input = state();
    input.tracks = [{ ...input.tracks[0]!, format: "image" }];
    const model = buildPanelModel(input, t);
    const ai = model.second.find((choice) => choice.value === "ai")!;
    expect(ai.disabled).toBe(true);
    expect(ai.badge).toBe(t("playerMenuNotTextShort"));
    expect(model.notice).toEqual({
      text: t("playerMenuNoticeSourceNotText"),
      action: null,
      actionLabel: "",
      tone: "muted",
    });
  });

  it("显式选中的非文字来源同样禁用 AI", () => {
    const input = state();
    input.tracks = [
      ...input.tracks,
      { key: "cover", language: "ja", label: "画像", type: "image", origin: "human", format: "image" },
    ];
    input.resolved.secondChoice = { kind: "ai" };
    input.session.aiSourceOverride = { kind: "track", trackKey: "cover" };
    const model = buildPanelModel(input, t);
    const ai = model.second.find((choice) => choice.value === "ai")!;
    expect(ai.disabled).toBe(true);
    expect(ai.badge).toBe(t("playerMenuNotTextShort"));
  });

  it("非文字源同时缺少服务时，AI 项按原型标注需连接服务", () => {
    const input = state();
    input.tracks = [
      ...input.tracks,
      { key: "cover", language: "ja", label: "画像", type: "image", origin: "human", format: "image" },
    ];
    input.resolved.secondChoice = { kind: "ai" };
    input.session.aiSourceOverride = { kind: "track", trackKey: "cover" };
    input.providerReadiness.configured = false;
    const ai = buildPanelModel(input, t).second.find((choice) => choice.value === "ai")!;
    expect(ai.disabled).toBe(true);
    expect(ai.badge).toBe(t("playerMenuNeedsService"));
  });

  it("未连接服务时 AI 仍可选并标注需连接服务", () => {
    const input = state();
    input.providerReadiness.configured = false;
    input.readiness = "providerMissing";
    const model = buildPanelModel(input, t);
    const ai = model.second.find((choice) => choice.value === "ai")!;
    expect(ai.disabled).toBe(false);
    expect(ai.badge).toBe(t("playerMenuNeedsService"));
    expect(model.notice?.tone).toBe("warning");
    expect(model.notice?.action).toEqual({ type: "connectProvider" });
  });

  it("AI 来源的语言偏好使用首选<语言>文案，第一字幕沿用第一字幕标签", () => {
    const input = state();
    input.settings.aiSource = { kind: "language", language: "ja" };
    const model = buildPanelModel(input, t);
    expect(model.sources[0].label).toBe(t("playerMenuFirst"));
    expect(model.sources.find((choice) => choice.value === "language:ja")?.label).toBe(
      t("playerMenuPreferred"),
    );
    expect(model.sourceValue).toBe("language:ja");
  });

  it("第二字幕自动项写我的语言，AI 目标与第二轨解析共用本片覆盖", () => {
    const input = state();
    input.settings.myLanguage = "ja";
    input.tracks = [
      ...input.tracks,
      { key: "ja", language: "ja", label: "Japanese", type: "manual", origin: "human", format: "text" },
    ];
    expect(buildPanelModel(input, t).second.find((choice) => choice.value === "auto")?.label).toBe(
      `${t("playerMenuAuto")} · ${t("langJa")}`,
    );
    input.session.targetLanguageOverride = "ko";
    expect(buildPanelModel(input, t).second.find((choice) => choice.value === "auto")?.label).toBe(
      `${t("playerMenuAuto")} · ${t("langKo")}`,
    );
  });

  it("未读态透传 Bilibili 登录要求诊断键，不降级为泛化读取失败", () => {
    const input = state();
    input.siteId = "bilibili";
    input.readiness = "unread";
    const model = buildPanelModel(input, t, { unreadNoticeKey: "bilibiliUnreadLoginRequired" });
    expect(model.notice?.tone).toBe("warning");
    expect(model.notice?.text).toBe(t("bilibiliUnreadLoginRequired"));
    expect(model.notice?.action).toEqual({ type: "reload" });
  });

  it("仅在已配置且阻断时暴露 providerBlocked", () => {
    const configured = state();
    configured.resolved.secondChoice = { kind: "ai" };
    configured.providerReadiness = { configured: true, blocked: true };
    expect(buildPanelModel(configured, t).providerBlocked).toBe(true);

    configured.providerReadiness = { configured: true, blocked: false };
    expect(buildPanelModel(configured, t).providerBlocked).toBe(false);

    configured.providerReadiness = { configured: false, blocked: true };
    expect(buildPanelModel(configured, t).providerBlocked).toBe(false);
  });
});
