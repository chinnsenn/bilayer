import type { PlayerMenuState } from "../../../ui/src/contracts/playerMenu";
import type { PlaybackSession, ContentSettings } from "../settingsTypes";
import type { Track } from "../runtimeTypes";
import type { SubtitleResolution } from "../subtitleSourcePolicy";
import type { SubtitleAvailability, NormalizedReadDiagnostic } from "./types";

/** 冻结合同之外的 content 本地扩展：noticeKey 只由下面四个白名单原因产生。 */
export type NoticeReadDiagnostic = NormalizedReadDiagnostic & { noticeKey?: string };

export function playerPresentation(
  settings: ContentSettings,
  session: PlaybackSession,
  tracks: readonly Track[],
  resolved: SubtitleResolution,
  facts: {
    siteId: string;
    availability: SubtitleAvailability;
    configured: boolean;
    nativeMenuStatus: "mounted" | "unavailable";
    loadErrors: Readonly<Record<string, string>>;
  },
): PlayerMenuState {
  const first = facts.loadErrors.first
    ? { ...resolved.first, status: "error" as const, reason: "bodyFailed" as const }
    : resolved.first;
  const secondFailed = resolved.second.source.kind === "ai"
    ? facts.loadErrors.source
    : facts.loadErrors.second;
  const second = secondFailed
    ? { ...resolved.second, status: "error" as const, reason: "bodyFailed" as const }
    : resolved.second;
  return {
    settings: {
      enabled: settings.enabled,
      myLanguage: settings.myLanguage,
      aiTargetLanguage: settings.aiTargetLanguage,
      aiSource: settings.aiSource,
      secondSubtitle: settings.secondSubtitle,
      firstSubtitleOnTop: settings.firstSubtitleOnTop,
      translationOnly: settings.translationOnly,
      aiJapaneseRuby: settings.aiJapaneseRuby,
    },
    session: {
      mediaId: session.mediaId,
      contextKey: session.contextKey,
      secondOverride: session.secondOverride,
      firstSubtitleOnTop: session.firstSubtitleOnTop,
      targetLanguageOverride: session.targetLanguageOverride,
      aiSourceOverride: session.aiSourceOverride,
      translationOnly: session.translationOnly,
      subtitlesVisible: session.subtitlesVisible,
      timingOffsetMs: session.timingOffsetMs,
    },
    tracks: tracks.map((track): Track => ({
      key: track.key,
      language: track.language,
      label: track.label,
      type: track.type,
      format: track.format,
      ...(track.origin === "site-translation"
        ? { origin: track.origin, baseTrackKey: track.baseTrackKey }
        : { origin: track.origin }),
    })),
    nativeSelection:
      session.nativeSelection.state === "selected"
        ? {
            contextKey: session.nativeSelection.contextKey,
            revision: session.nativeSelection.revision,
            state: "selected",
            trackKey: session.nativeSelection.trackKey,
            audioLanguage: session.nativeSelection.audioLanguage,
            recommendedTrackKey: session.nativeSelection.recommendedTrackKey,
            siteLanguage: session.nativeSelection.siteLanguage,
          }
        : {
            contextKey: session.nativeSelection.contextKey,
            revision: session.nativeSelection.revision,
            state: session.nativeSelection.state,
            trackKey: null,
            audioLanguage: session.nativeSelection.audioLanguage,
            recommendedTrackKey: session.nativeSelection.recommendedTrackKey,
            siteLanguage: session.nativeSelection.siteLanguage,
          },
    resolved: {
      first,
      second,
      secondChoice: resolved.secondChoice,
      aiSourceTrackKey: resolved.aiSource?.key ?? null,
      aiSourceFallsBackToFirst: resolved.aiSourceFallsBackToFirst,
    },
    subtitleAvailability: facts.availability,
    providerReadiness: { configured: facts.configured },
    siteId: facts.siteId,
    nativeMenuStatus: facts.nativeMenuStatus,
    readiness: first.reason === "bodyFailed" || second.reason === "bodyFailed"
      ? "bodyFailed"
      : facts.availability === "none"
        ? "noTracks"
        : facts.availability === "unread"
          ? "unread"
          : facts.availability === "unknown"
            ? "reading"
            : !resolved.firstTrack
              ? "firstMissing"
              : resolved.secondMissing
                ? "secondMissing"
                : resolved.second.reason === "sourceUnavailable"
                  ? "sourceUnavailable"
                  : resolved.second.reason === "sourceNotText"
                    ? "sourceNotText"
                    : resolved.second.reason === "providerMissing"
                      ? "providerMissing"
                      : null,
  };
}

const DIAGNOSTIC_STAGES: Record<string, true> = {
  context: true,
  pagelist: true,
  player: true,
  tracks: true,
  subtitle: true,
  background: true,
};
const DIAGNOSTIC_REASONS: Record<string, true> = {
  route_mismatch: true,
  page_changed: true,
  request_failed: true,
  http_error: true,
  response_unreadable: true,
  api_rejected: true,
  page_unavailable: true,
  identity_mismatch: true,
  login_required: true,
  list_unreadable: true,
  login_state_unreadable: true,
  tracks_unrecognized: true,
  track_unavailable: true,
  subtitle_url_untrusted: true,
  subtitle_too_large: true,
  no_cues: true,
  none: true,
  available: true,
  native_unobserved: true,
  bridge_unavailable: true,
};

/** 读取原因到受限文案键：只有这四个原因有用户语言，其余沿用通用 unread 文案。 */
const READ_NOTICE_KEYS: Record<string, string> = {
  bridge_unavailable: "bilibiliUnreadBridgeUnavailable",
  native_unobserved: "bilibiliUnreadNativeUnobserved",
  identity_mismatch: "bilibiliUnreadIdentityMismatch",
  login_required: "bilibiliUnreadLoginRequired",
};

/** 页面读取的诊断属于不可信输入，只公开有限枚举与状态，不传原始响应或地址。 */
export function publicReadDiagnostic(raw: unknown): NoticeReadDiagnostic | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (
    typeof value.stage !== "string" ||
    !Object.hasOwn(DIAGNOSTIC_STAGES, value.stage) ||
    typeof value.reason !== "string" ||
    !Object.hasOwn(DIAGNOSTIC_REASONS, value.reason)
  )
    return null;
  const result: NoticeReadDiagnostic = { stage: value.stage, reason: value.reason };
  const noticeKey = READ_NOTICE_KEYS[value.reason];
  if (noticeKey) result.noticeKey = noticeKey;
  if (
    typeof value.httpStatus === "number" &&
    Number.isInteger(value.httpStatus) &&
    value.httpStatus >= 100 &&
    value.httpStatus <= 599
  )
    result.httpStatus = value.httpStatus;
  if (
    value.stage === "tracks" &&
    value.reason === "track_unavailable" &&
    value.trackLookup &&
    typeof value.trackLookup === "object"
  ) {
    const lookup = value.trackLookup as Record<string, unknown>;
    const keyPattern = /^bilibili:[\w.-]{1,80}:[\w-]{1,32}:[\w.-]{1,65}$/;
    if (
      lookup.source === "native-wbi" &&
      Number.isInteger(lookup.availableTrackCount) &&
      (lookup.availableTrackCount as number) >= 0 &&
      (lookup.availableTrackCount as number) <= 128 &&
      Array.isArray(lookup.availableTrackKeys)
    ) {
      result.trackLookup = {
        source: "native-wbi",
        availableTrackCount: lookup.availableTrackCount as number,
        availableTrackKeys: lookup.availableTrackKeys
          .filter((key): key is string => typeof key === "string" && keyPattern.test(key))
          .slice(0, 8),
        ...(typeof lookup.requestedTrackKey === "string" &&
        keyPattern.test(lookup.requestedTrackKey)
          ? { requestedTrackKey: lookup.requestedTrackKey }
          : {}),
      };
    }
  }
  return result;
}
