/**
 * [INPUT]: Playback diagnostics state and the caller's translator.
 * [OUTPUT]: Shared playback status copy and settings actions for provider failures.
 * [POS]: Maps diagnostics into player and settings status without DOM dependencies.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import type { PlaybackDiagnosticsState } from "./diagnosticsTypes";

export type PlaybackStatusTone = "neutral" | "success" | "warning" | "error" | "pending";
export type PlaybackStatusActionKind = "open-ai-settings" | "change-model" | "view-reason";
export interface PlaybackStatusActionCopy {
  kind: PlaybackStatusActionKind;
  label: string;
  shortLabel: string;
}
export interface PlaybackStatusCopy {
  tone: PlaybackStatusTone;
  title: string;
  shortTitle: string;
  detail: string;
  shortDetail: string;
  primaryAction: PlaybackStatusActionCopy | null;
  secondaryAction: PlaybackStatusActionCopy | null;
}
export type PlaybackStatusTranslate = (key: string, values?: Record<string, unknown>) => string;
export interface PlaybackStatusOptions {
  nowMs?: number;
}


function action(kind: PlaybackStatusActionKind, label: string, shortLabel: string): PlaybackStatusActionCopy {
  return { kind, label, shortLabel };
}

function failureReasonKey(reason: string): string {
  switch (reason) {
    case "auth":
    case "authentication":
    case "credential_missing": return "playbackStatusReasonAuth";
    case "quota": return "playbackStatusReasonQuota";
    case "permission_denied":
    case "host_permission_missing": return "playbackStatusReasonPermission";
    case "configuration":
    case "model_invalid":
    case "endpoint_invalid":
    case "ai_disabled": return "playbackStatusReasonConfiguration";
    case "model_not_found": return "playbackStatusReasonModelNotFound";
    default: return "playbackStatusReasonUnknown";
  }
}

function failureTitleKey(reason: string): string {
  switch (reason) {
    case "auth":
    case "authentication":
    case "credential_missing": return "playbackTranslationAuth";
    case "quota": return "playbackTranslationQuota";
    case "permission_denied":
    case "host_permission_missing": return "playbackTranslationPermission";
    case "provider_missing": return "promptAiDemand";
    case "configuration":
    case "model_invalid":
    case "endpoint_invalid":
    case "model_not_found":
    case "ai_disabled": return "playbackTranslationConfiguration";
    default: return "playbackStatusNeedsActionTitle";
  }
}

/** Copy is resolved by each surface's translator; action kinds stay independent of DOM and navigation APIs. */
export function mapPlaybackStatus(
  state: PlaybackDiagnosticsState,
  t: PlaybackStatusTranslate,
  options: PlaybackStatusOptions = {},
): PlaybackStatusCopy {
  const settings = action("open-ai-settings", t("playbackOpenSettings"), t("playbackOpenSettingsShort"));
  const changeModel = action("change-model", t("serviceChangeModel"), t("serviceChangeModel"));
  const viewReason = action("view-reason", t("playbackViewReason"), t("playbackViewReasonShort"));
  const empty = { primaryAction: null, secondaryAction: null } as const;
  const failure = state.failure;

  if (failure?.classification === "user_action") {
    const providerMissing = failure.reason === "provider_missing";
    const reason = providerMissing ? "" : t(failureReasonKey(failure.reason));
    const preferChangeModel = !providerMissing && ![
      "auth",
      "authentication",
      "credential_missing",
      "permission_denied",
      "host_permission_missing",
      "endpoint_invalid",
      "ai_disabled",
    ].includes(failure.reason);
    const primary = providerMissing
      ? action("open-ai-settings", t("promptConnect"), t("promptConnectShort"))
      : preferChangeModel ? changeModel : settings;
    return {
      tone: "error",
      title: t(failureTitleKey(failure.reason)),
      shortTitle: t(providerMissing ? "promptAiDemandShort" : "playbackStatusNeedsActionShortTitle"),
      detail: providerMissing ? t("playbackStatusProviderMissingDetail") : t("playbackStatusNeedsActionDetail", { p1: reason }),
      shortDetail: providerMissing ? t("playbackStatusProviderMissingShortDetail") : t("playbackStatusNeedsActionShortDetail", { p1: reason }),
      primaryAction: primary,
      secondaryAction: providerMissing ? null : viewReason,
    };
  }
  if (failure?.classification === "rate_limit") {
    const retryAt = state.retryAt;
    const remaining = typeof retryAt === "number" && typeof options.nowMs === "number"
      ? Math.max(0, Math.ceil((retryAt - options.nowMs) / 1000)) : null;
    return {
      tone: "warning",
      title: t("playbackTranslationRateLimited"),
      shortTitle: t("playbackStatusRateLimitShortTitle"),
      detail: remaining === null
        ? t("playbackStatusRateLimitDetail")
        : t("playbackStatusRateLimitRetryDetail", { count: remaining, p1: remaining }),
      shortDetail: remaining === null
        ? t("playbackStatusRateLimitShortDetail")
        : t("playbackStatusRateLimitRetryShortDetail", { count: remaining, p1: remaining }),
      primaryAction: changeModel,
      secondaryAction: viewReason,
    };
  }
  if (failure?.classification === "transient") {
    return {
      tone: "warning",
      title: t("playbackTranslationTemporarilyUnavailable"),
      shortTitle: t("playbackStatusTransientShortTitle"),
      detail: state.retryAt === null ? t("playbackStatusTransientDetail") : t("playbackStatusTransientRetryDetail"),
      shortDetail: state.retryAt === null ? t("playbackStatusTransientShortDetail") : t("playbackStatusTransientRetryShortDetail"),
      primaryAction: changeModel,
      secondaryAction: viewReason,
    };
  }
  if (state.source === "ai" && state.cue?.status === "waiting" && state.inFlight > 0) {
    return {
      tone: "pending",
      title: t("playbackStatusWaitingTitle"),
      shortTitle: t("playbackStatusWaitingShortTitle"),
      detail: t("playbackStatusWaitingDetail"),
      shortDetail: t("playbackStatusWaitingShortDetail"),
      ...empty,
    };
  }
  if (state.source === "site") {
    return { tone: "success", title: t("playbackStatusSiteTitle"), shortTitle: t("playbackStatusSiteShortTitle"),
      detail: t("playbackStatusSiteDetail"), shortDetail: t("playbackStatusSiteShortDetail"), ...empty };
  }
  if (state.source === "cached") {
    return { tone: "success", title: t("playbackStatusCachedTitle"), shortTitle: t("playbackStatusCachedShortTitle"),
      detail: t("playbackStatusCachedDetail"), shortDetail: t("playbackStatusCachedShortDetail"), ...empty };
  }
  if (state.source === "ai") {
    return { tone: "success", title: t("playbackStatusAiTitle"), shortTitle: t("playbackStatusAiShortTitle"),
      detail: t("playbackStatusAiDetail"), shortDetail: t("playbackStatusAiShortDetail"), ...empty };
  }
  return { tone: "neutral", title: t("playbackStatusNoneTitle"), shortTitle: t("playbackStatusNoneShortTitle"),
    detail: t("playbackStatusNoneDetail"), shortDetail: t("playbackStatusNoneShortDetail"), ...empty };
}
