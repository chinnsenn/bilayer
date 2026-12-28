// [INPUT]: 依赖字幕轨、播放会话与设置。
// [OUTPUT]: 提供语言匹配、首选轨和双语来源解析。
// [POS]: 字幕来源优先级与站点译文配对策略。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { Track } from "./runtimeTypes";
import type { PlaybackSession, ContentSettings, SecondSubtitleChoice } from "./settingsTypes";
import type { ResolvedSubtitle } from "../../ui/src/contracts/view";

/** 简繁分别匹配，显式脚本优先于地区，其他语言按语言族；宿主推荐只稳定同优先级选择。 */
export function languageMatches(left: string, right: string): boolean {
  const canonical = (value: string) => {
    const normalized = value.toLowerCase().replaceAll("_", "-");
    if (normalized.startsWith("zh")) {
      if (/-hant(?:-|$)/.test(normalized)) return "zh-hant";
      if (/-hans(?:-|$)/.test(normalized)) return "zh-hans";
      return /(?:hant|tw|hk|mo)/.test(normalized) ? "zh-hant" : "zh-hans";
    }
    return normalized.split("-")[0];
  };
  return canonical(left) === canonical(right);
}

/** 派生 AI 译文目标语言：默认继承 myLanguage，显式覆盖时只影响 AI 产出，不影响平台字幕轨匹配。 */
export function effectiveAiTarget(myLanguage: string, aiTargetLanguage?: string): string {
  const normalized = typeof aiTargetLanguage === "string" ? aiTargetLanguage.trim() : "";
  return !normalized || normalized === "inherit" ? myLanguage : normalized;
}

export interface SubtitleResolution {
  first: ResolvedSubtitle;
  second: ResolvedSubtitle;
  secondChoice: SecondSubtitleChoice;
  firstTrack: Track | null;
  secondTrack: Track | null;
  aiSource: Track | null;
  placeholder: Track | null;
  aiSourceFallsBackToFirst: boolean;
  secondMissing: boolean;
  /** 平台字幕轨匹配目标（本片目标覆盖优先于 myLanguage）。 */
  targetLanguage: string;
  /** AI 译文目标语言（本片目标覆盖优先，否则按 aiTargetLanguage 继承或覆盖 myLanguage）。 */
  aiTargetLanguage: string;
}
const absent = (reason: ResolvedSubtitle["reason"] = null): ResolvedSubtitle => ({ source: { kind: "none" }, status: reason ? "unavailable" : "off", reason });
const native = (track: Track): ResolvedSubtitle => ({ source: { kind: "track", key: track.key, language: track.language }, status: "ready", reason: null });

export function recommendedFirst(tracks: readonly Track[], session: PlaybackSession): Track | null {
  const text = tracks.filter((track) => track.format === "text" && track.origin !== "site-translation");
  const selection = session.nativeSelection;
  return text.find((track) => track.key === selection.recommendedTrackKey)
    ?? text.find((track) => selection.audioLanguage !== null && languageMatches(track.language, selection.audioLanguage))
    ?? text[0] ?? null;
}

export function resolveSubtitles(settings: ContentSettings, session: PlaybackSession, tracks: readonly Track[], configured: boolean): SubtitleResolution {
  const selection = session.nativeSelection;
  const firstTrack = selection.state === "selected" ? tracks.find((track) => track.key === selection.trackKey) ?? null : null;
  const targetLanguage = session.targetLanguageOverride ?? settings.myLanguage;
  const aiTargetLanguage = session.targetLanguageOverride
    ?? effectiveAiTarget(settings.myLanguage, settings.aiTargetLanguage);
  const secondChoice = session.secondOverride ?? settings.secondSubtitle;
  // 第一字幕尚未选回或不可用时，不加载独立第二轨，也不给 AI 提供来源。
  if (!firstTrack) return {
    first: absent("firstMissing"), second: absent("firstMissing"), secondChoice,
    firstTrack: null, secondTrack: null, aiSource: null, placeholder: null,
    aiSourceFallsBackToFirst: false, secondMissing: false, targetLanguage, aiTargetLanguage,
  };
  const text = tracks.filter((track) => track.format === "text");
  const preferred = (language: string, origin: Track["origin"]): Track | null => {
    const candidates = text.filter((track) => track.origin === origin && languageMatches(track.language, language));
    if (origin === "site-translation") {
      const sourceKey = firstTrack.origin === "site-translation" ? firstTrack.baseTrackKey : firstTrack.key;
      const paired = candidates.find(track => track.origin === "site-translation" && track.baseTrackKey === sourceKey);
      if (paired) return paired;
    }
    return candidates.find((track) => track.key === selection.recommendedTrackKey) ?? candidates[0] ?? null;
  };
  const base = (track: Track | null): Track | null => track?.origin === "site-translation"
    ? text.find((candidate) => candidate.key === track.baseTrackKey) ?? null : track?.format === "text" ? track : null;
  const requestedSource = session.aiSourceOverride ?? settings.aiSource;
  const explicitSource = requestedSource.kind === "track"
    ? tracks.find((track) => track.key === requestedSource.trackKey) ?? null
    : null;
  // D3：本片显式源轨消失时不回落第一字幕，第二行留空并由提示引导重新选择。
  const explicitSourceMissing = requestedSource.kind === "track" && !explicitSource;
  let aiSource = explicitSourceMissing ? null
    : requestedSource.kind === "first" ? base(firstTrack)
    : requestedSource.kind === "track" ? base(explicitSource)
    : preferred(requestedSource.language, "human") ?? preferred(requestedSource.language, "asr");
  const aiSourceFallsBackToFirst = !explicitSourceMissing && requestedSource.kind !== "first" && !aiSource;
  if (aiSourceFallsBackToFirst) aiSource = base(firstTrack);
  let secondTrack: Track | null = null;
  let second = absent();
  let secondMissing = false;
  const ai = (): ResolvedSubtitle => ({ source: { kind: "ai", language: aiTargetLanguage },
    status: !aiSource ? "unavailable" : configured ? "waiting" : "unavailable",
    reason: !aiSource ? (explicitSourceMissing ? "sourceUnavailable" : "sourceNotText") : configured ? null : "providerMissing" });
  if (secondChoice.kind === "auto" && languageMatches(firstTrack.language, targetLanguage)) second = absent("noTranslation");
  else if (secondChoice.kind === "auto" || secondChoice.kind === "native") {
    secondTrack = preferred(targetLanguage, "human") ?? preferred(targetLanguage, "asr") ?? preferred(targetLanguage, "site-translation");
    second = secondTrack ? native(secondTrack) : secondChoice.kind === "auto" ? ai() : absent("secondMissing");
  } else if (secondChoice.kind === "ai") second = ai();
  else if (secondChoice.kind === "track") {
    secondTrack = text.find((track) => track.key === secondChoice.trackKey) ?? null;
    second = secondTrack ? native(secondTrack) : absent("secondMissing");
  }
  secondMissing = (secondChoice.kind === "native" || secondChoice.kind === "track") && !secondTrack;
  return { first: firstTrack ? native(firstTrack) : absent("firstMissing"), second, secondChoice,
    firstTrack, secondTrack, aiSource, aiSourceFallsBackToFirst, secondMissing, targetLanguage, aiTargetLanguage,
    placeholder: second.source.kind === "ai" ? preferred(targetLanguage, "site-translation") : null };
}
