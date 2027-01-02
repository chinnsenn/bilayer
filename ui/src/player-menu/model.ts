// [INPUT]: 依赖播放菜单状态、字幕轨、语言注册表与翻译函数。
// [OUTPUT]: 按播放能力提供精简面板模型、提示和字幕轨标签。
// [POS]: 播放器精简面板与原生第二字幕列共享的显示逻辑。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { TFunction } from "i18next";
import type {
  PlayerMenuAction,
  PlayerMenuState,
  PlayerMenuReadiness,
  PlayerMenuGlossary,
} from "../contracts/playerMenu";
import type { SettingsTab, TargetLanguage } from "../../../extension/src/settingsTypes";
import { TARGET_LANGUAGE_CODES } from "../../../extension/src/settingsDefaults";
import { languageLabelKey } from "../settings/ai/languages";
import type { Track } from "../../../extension/src/runtimeTypes";
export type { SettingsTab };
export interface Choice {
  value: string;
  label: string;
  disabled?: boolean;
  badge?: string;
  action: PlayerMenuAction;
}
export interface NoticeModel {
  text: string;
  action: PlayerMenuAction | null;
  actionLabel: string;
  tone: "muted" | "warning" | "error";
}
export interface PanelModel {
  nativeOnly: boolean;
  first: Choice[];
  second: Choice[];
  firstValue: string;
  secondValue: string;
  target: TargetLanguage;
  targetVisible: boolean;
  languages: { value: string; label: string }[];
  sources: Choice[];
  sourceValue: string;
  ai: boolean;
  connectService: boolean;
  providerBlocked: boolean;
  translationOnly: boolean;
  visible: boolean;
  showVisibility: boolean;
  offset: number;
  notice: NoticeModel | null;
  /** 读取中 / 无视频 / 无轨道 / 读取失败：只留头部与一条消息，不渲染行。 */
  blocking: boolean;
  glossary?: PlayerMenuGlossary;
}
/* 就绪状态到提示文案键的显式查表：键名与 locale 单源一一对应，不做字符串拼接。 */
const NOTICE: Record<Exclude<PlayerMenuReadiness, "secondMissing">, string> = {
  noVideo: "playerMenuNoticeNoVideo",
  reading: "playerMenuNoticeReading",
  unread: "playerMenuNoticeUnread",
  noTracks: "playerMenuNoticeNoTracks",
  firstMissing: "playerMenuNoticeFirstMissing",
  bodyFailed: "playerMenuNoticeBodyFailed",
  providerMissing: "playerMenuNoticeProviderMissing",
  sourceNotText: "playerMenuNoticeSourceNotText",
  sourceUnavailable: "playerMenuNoticeSourceUnavailable",
};
const NOTICE_TONE: Record<Exclude<PlayerMenuReadiness, "secondMissing">, NoticeModel["tone"]> = {
  noVideo: "muted",
  reading: "muted",
  unread: "muted",
  noTracks: "muted",
  firstMissing: "muted",
  bodyFailed: "error",
  providerMissing: "warning",
  sourceNotText: "muted",
  sourceUnavailable: "error",
};
/** 没有字幕可操作时只显示状态与单一恢复动作。 */
const BLOCKING: Partial<Record<PlayerMenuReadiness, true>> = {
  noVideo: true,
  reading: true,
  unread: true,
  noTracks: true,
};
export interface PanelModelOptions {
  /** 适配器提供的具体读取受限文案键（如 Bilibili 登录限制），优先于通用 unread 文案。 */
  unreadNoticeKey?: string | null;
}
/** 嵌入帧的不可用偏好只影响本次显示，保留共用偏好。 */
function effectiveSecondChoice(state: PlayerMenuState) {
  const choice = state.resolved.secondChoice;
  return state.nativeOnly && (choice.kind === "auto" || choice.kind === "ai") ? { kind: "native" } as const : choice;
}
export function noticeOf(state: PlayerMenuState, t: TFunction, options?: PanelModelOptions): NoticeModel | null {
  const kind = state.readiness;
  if (!kind) return null;
  if (state.nativeOnly && (kind === "providerMissing" || kind === "sourceNotText" || kind === "sourceUnavailable")) return null;
  if (kind === "secondMissing") {
    const target = state.session.targetLanguageOverride ?? state.settings.myLanguage;
    return {
      text: effectiveSecondChoice(state).kind === "native"
        ? t("playbackNativeMissingBody", { p1: languageLabel(t, target) })
        : t("playbackTrackMissingBody"),
      action: null,
      actionLabel: "",
      tone: "muted",
    };
  }
  const action: PlayerMenuAction | null =
    kind === "providerMissing"
      ? { type: "connectProvider" }
      : ["unread", "noTracks", "bodyFailed"].includes(kind)
        ? { type: "reload" }
        : null;
  const unreadKey = kind === "unread" && options?.unreadNoticeKey ? options.unreadNoticeKey : null;
  return {
    text: t(unreadKey ?? NOTICE[kind]),
    action,
    actionLabel: action ? t(action.type === "reload" ? "playerMenuReadAgain" : "commonConnect") : "",
    tone: unreadKey ? "warning" : NOTICE_TONE[kind],
  };
}
export function languageOptions(t: TFunction): { value: TargetLanguage; label: string }[] {
  return TARGET_LANGUAGE_CODES.map((value) => ({ value, label: t(languageLabelKey(value)!) }));
}
export function languageLabel(t: TFunction, code: string): string {
  const key = languageLabelKey(code);
  return key ? t(key) : code;
}

/** 语言名按界面语言显示；来源后缀区分人工 / ASR / 站点翻译。 */
export function trackLabel(track: Track, t: TFunction, tracks: readonly Track[] = []): string {
  if (track.origin === "site-translation") {
    const base = tracks.find(item => item.key === track.baseTrackKey && item.origin !== "site-translation");
    if (base) return `${sourceLabel(base, t)} → ${languageLabel(t, track.language)}`;
  }
  return sourceLabel(track, t);
}

function sourceLabel(track: Track, t: TFunction): string {
  const key = languageLabelKey(track.language);
  const language = key ? t(key) : track.label || track.language;
  const origin = track.origin === "asr"
    ? t("playerMenuPlatformGenerated")
    : track.origin === "site-translation"
      ? t("playerMenuPlatformTranslation")
      : t("playerMenuTrackHuman");
  return `${language} · ${origin}`;
}

export function buildPanelModel(state: PlayerMenuState, t: TFunction, options?: PanelModelOptions): PanelModel {
  const tracks = state.tracks.filter((track) => track.format === "text");
  const nativeOnly = state.nativeOnly === true;
  const choice = effectiveSecondChoice(state);
  const target = state.session.targetLanguageOverride ?? state.settings.myLanguage;
  const source = state.session.aiSourceOverride ?? state.settings.aiSource;
  const languages = nativeOnly ? [] : languageOptions(t);
  const sourceTrackKey = source.kind === "track" ? source.trackKey : state.resolved.aiSourceTrackKey ?? state.nativeSelection.trackKey;
  const notText = !nativeOnly && (state.readiness === "sourceNotText"
    || state.tracks.find((track) => track.key === sourceTrackKey)?.format === "image");
  let sourceValue = "first";
  if (source.kind === "track") sourceValue = source.trackKey;
  if (source.kind === "language") sourceValue = `language:${source.language}`;

  const first = tracks.map((track) => ({
    value: track.key,
    label: trackLabel(track, t, tracks),
    action: { type: "firstSubtitle", trackKey: track.key } as PlayerMenuAction,
  }));
  const second: Choice[] = [
    { value: "off", label: t("playerMenuOff"), action: { type: "secondSubtitle", value: { kind: "off" } } },
    { value: "auto", label: `${t("playerMenuAuto")} · ${languageLabel(t, target)}`, action: { type: "secondSubtitle", value: { kind: "auto" } } },
    { value: "native", label: `${t("playerColumnNativeOnly")} · ${languageLabel(t, target)}`, action: { type: "secondSubtitle", value: { kind: "native" } } },
    {
      value: "ai",
      label: t("playerMenuAi"),
      badge: !state.providerReadiness.configured ? t("playerMenuNeedsService") : notText ? t("playerMenuNotTextShort") : undefined,
      disabled: notText,
      action: { type: "secondSubtitle", value: { kind: "ai" } },
    },
    ...tracks.map((track) => ({
      value: `track:${track.key}`,
      label: trackLabel(track, t, tracks),
      action: { type: "secondSubtitle", value: { kind: "track", trackKey: track.key } } as PlayerMenuAction,
    })),
  ];
  if (choice.kind === "track" && !tracks.some((track) => track.key === choice.trackKey)) {
    second.push({
      value: `track:${choice.trackKey}`,
      label: t("playbackTrackMissingBody"),
      disabled: true,
      action: { type: "secondSubtitle", value: choice },
    });
  }

  const ai = !nativeOnly && (choice.kind === "ai" || state.resolved.second.source.kind === "ai");
  const targetVisible = !nativeOnly && (choice.kind === "auto" || choice.kind === "native" || choice.kind === "ai");
  const sources: Choice[] = nativeOnly ? [] : [
    { value: "first", label: t("playerMenuFirst"), action: { type: "aiSource", value: { kind: "first" } } },
    ...tracks.map((track) => ({
      value: track.key,
      label: trackLabel(track, t, tracks),
      action: { type: "aiSource", value: { kind: "track", trackKey: track.key } } as PlayerMenuAction,
    })),
  ];
  if (!nativeOnly && source.kind === "language")
    sources.push({ value: `language:${source.language}`, label: t("playerMenuPreferred", { p1: languageLabel(t, source.language) }), action: { type: "aiSource", value: source } });

  const notice: NoticeModel | null = noticeOf(state, t, options) ?? (notText
    ? { text: t("playerMenuNoticeSourceNotText"), action: null, actionLabel: "", tone: "muted" }
    : null);
  const secondValue = choice.kind === "track" ? `track:${choice.trackKey}` : choice.kind;
  return {
    nativeOnly,
    first,
    second: nativeOnly ? second.filter(item => item.value !== "auto" && item.value !== "ai") : second,
    firstValue: state.nativeSelection.trackKey ?? "",
    secondValue,
    target,
    targetVisible,
    languages,
    sources,
    sourceValue,
    ai,
    connectService: ai && !state.providerReadiness.configured,
    providerBlocked: Boolean(ai && state.providerReadiness.configured && state.providerReadiness.blocked),
    translationOnly: state.session.translationOnly,
    visible: state.session.subtitlesVisible,
    showVisibility: state.siteId !== "netflix",
    offset: state.session.timingOffsetMs,
    notice,
    blocking: state.readiness !== null && BLOCKING[state.readiness] === true,
    ...(!nativeOnly && state.glossary ? { glossary: state.glossary } : {}),
  };
}
