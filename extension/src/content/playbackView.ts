import { resolveSubtitles } from "../subtitleSourcePolicy";
import type { JapaneseAnnotationScheduler, TranslationRenderProjection } from "./types";
import { mapPlaybackStatus, type PlaybackStatusActionCopy } from "../playbackStatusCopy";
import { translator as uiTranslator } from "../i18n";
import { createPlaybackSession } from "./playbackSession";
import { playerPresentation } from "./playerPresentation";
import { renderPlayback } from "./playbackRendering";
import { nativeSubtitleShouldHide } from "./nativeSubtitleVisibility";
import type { SubtitleResolution } from "../subtitleSourcePolicy";
import type { PlayerMenuState } from "../../../ui/src/contracts/playerMenu";
import type { PromptView as PlaybackPromptView } from "../../../ui/src/player-menu/promptView";
import type { SubtitleOverlay } from "./overlay";
import type { SiteAdapter, SubtitleToggleState } from "./siteAdapter";
import type { PlaybackState } from "./playbackState";
import type { PlaybackSession } from "../settingsTypes";
import type { PromptArbiter, PromptSink } from "./promptArbiter";

const STATUS_PREFIX = "status:";
const FAILURE_PREFIX = "translation:";

export type PlayerFailureReason = "network" | "timeout" | "quota" | "auth" | "parse";
export type PlayerNotice =
  | { kind: "needAi" }
  | { kind: "failure"; reason: PlayerFailureReason; batch: string }
  | null;

/** 后台白名单失败原因归类为五种播放器提示原因，永不暴露原始批次或异常文本。 */
export function classifyPlayerFailureReason(reason: string): PlayerFailureReason {
  switch (reason) {
    case "auth":
    case "permission_denied":
      return "auth";
    case "quota":
    case "rate_limit":
      return "quota";
    case "timeout":
    case "prepare_timeout":
    case "first_line_timeout":
    case "guard_timeout":
    case "idle_timeout":
      return "timeout";
    case "parse":
    case "invalid_block":
    case "missing_lines":
    case "malformed":
    case "response_oversize":
      return "parse";
    default:
      return "network";
  }
}

/** 提示控制器端口：playerPrompts 的 update 子集。 */
export type PlaybackPromptsPort = PromptSink;
/** CC / c 显示意愿控制器端口。 */
export interface PlaybackTogglePort {
  update(state: SubtitleToggleState): void;
  dispose(): void;
}

/** 原生第二字幕列端口。 */
export interface PlaybackColumnPort {
  readonly status: "mounted" | "unavailable";
  update(): void;
  dispose(): void;
}

/** 播放器设置按钮端口。 */
export interface PlaybackButtonPort {
  update(): void;
  refresh(): void;
  dispose(): void;
}

export interface PlaybackViewDeps {
  state: PlaybackState;
  adapter: SiteAdapter;
  overlay: SubtitleOverlay;
  prompts: PlaybackPromptsPort;
  arbiter: PromptArbiter;
  getTranslation(): TranslationRenderProjection;
  getAnnotation(): JapaneseAnnotationScheduler;
  getToggle(): PlaybackTogglePort | null;
  getColumn(): PlaybackColumnPort;
  getButton(): PlaybackButtonPort;
  /** 错误提示的翻译源刷新动作；由翻译模块提供。 */
  refreshTranslator(): void;
  /** 用户修复类提示的设置入口。 */
  openSettings(): void;
  /** 快捷直达当前服务的更换模型弹窗。 */
  openChangeModel?(): void;
  /** 用户在失败提示条点击“重试”时重置当前服务阻断态。 */
  retryProvider?(): Promise<void> | void;
  /** 打开当前播放对应的安全诊断记录或翻译状态页。 */
  openReason(request: { mediaId: string; contextKey: string; batchId: string | null }): Promise<void>;
}

export interface PlaybackView {
  readonly prompts: PlaybackPromptsPort;
  readonly arbiter: PromptArbiter;
  active(): boolean;
  resolution(): SubtitleResolution;
  menuState(): PlayerMenuState;
  controls(): void;
  mountOverlay(): void;
  timeMs(): number;
  render(): void;
  setOverlayCueVisible(visible: boolean): void;
  dismissPrompt(): void;
  resetPromptMedia(): void;
  /** 首次引导评估落地后再允许隐身告知卡出场，避免抢在入口 / 缺失卡之前。 */
  enablePrivateWindowNotice(): void;
  text(key: string, values?: Record<string, unknown>): string;
}

const NATIVE_RELEASE_GRACE_MS = 600;

export function createPlaybackView({
  state,
  adapter,
  overlay,
  prompts,
  arbiter,
  getTranslation,
  getAnnotation,
  getToggle,
  getColumn,
  getButton,
  refreshTranslator,
  openSettings,
  openChangeModel,
  retryProvider,
  openReason,
}: PlaybackViewDeps): PlaybackView {
  let nativeHidden: boolean | undefined;
  let overlayCueVisible = false;
  let holdingNativeAfterCue = false;
  let nativeReleaseTimer: ReturnType<typeof setTimeout> | undefined;

  function clearNativeReleaseGrace(): void {
    if (nativeReleaseTimer !== undefined) {
      clearTimeout(nativeReleaseTimer);
      nativeReleaseTimer = undefined;
    }
    holdingNativeAfterCue = false;
  }

  function syncNativeVisibility(): void {
    if (state.disposal.disposed) {
      clearNativeReleaseGrace();
      return;
    }
    const session = state.session;
    const isActive = active();
    const nativeOff = session?.nativeSelection.state === "off";
    if (!session || !state.video || !isActive || nativeOff) {
      clearNativeReleaseGrace();
    }
    const hidden = Boolean(session && state.video && nativeSubtitleShouldHide({
      active: isActive,
      nativeOff,
      subtitlesVisible: session.subtitlesVisible,
      hasActiveCue: overlayCueVisible,
      ownsRendering: holdingNativeAfterCue,
    }));
    if (nativeHidden === hidden) return;
    adapter.setNativeSubtitlesHidden(hidden);
    nativeHidden = hidden;
  }

  function text(key: string, values: Record<string, unknown> = {}) {
    return uiTranslator.instance.t(key, values) as string;
  }
  function active() {
    return state.session !== null && state.settings.enabled &&
      state.settings.sites[adapter.siteId] === true && state.disposal.permissionGranted;
  }
  function resolution() {
    const { settings, session, tracks, readiness: { configured } } = state;
    return resolveSubtitles(settings, session ?? createPlaybackSession({ mediaId: "", contextKey: "" }, settings), tracks, configured);
  }
  function menuState(): PlayerMenuState {
    const current =
      state.session ?? createPlaybackSession({ mediaId: "", contextKey: "" }, state.settings);
    const menu = playerPresentation(state.settings, current, state.tracks, resolution(), {
      siteId: adapter.siteId,
      availability: state.availability,
      configured: state.readiness.configured,
      nativeMenuStatus: state.nativeMenuStatus,
      loadErrors: state.loadErrors,
    });
    const failure = getTranslation().failure();
    const blocked = state.readiness.health?.status === "blocked"
      || (failure?.classification === "user_action" && failure.reason !== "provider_missing");
    menu.providerReadiness = { configured: state.readiness.configured, ...(blocked ? { blocked: true } : {}) };
    if (state.glossary) menu.glossary = state.glossary;
    return menu;
  }
  function timeMs() {
    return (state.video?.currentTime ?? 0) * 1000 + (state.session?.timingOffsetMs ?? 0);
  }
  function controls() {
    // 已卸载的 content 不得再改页面：迟到的订阅回调会把原生字幕重新藏起来。
    if (state.disposal.disposed) return;
    const controlling = active();
    adapter.nativeMenu?.setActive?.(controlling);
    getToggle()?.update({
      active: controlling,
      visible: state.session?.subtitlesVisible ?? true,
      siteLanguage: state.session?.nativeSelection.siteLanguage ?? "",
    });
    const column = getColumn();
    column.update();
    state.nativeMenuStatus = column.status;
    getButton().update();
    arbiter.flush();
  }
  function mountOverlay() {
    overlay.mount();
  }
  function dismissPrompt() {
    arbiter.dismiss();
  }
  function promptAction(
    copyAction: PlaybackStatusActionCopy | null,
    session: PlaybackSession,
    batchId: string | null,
    onDismiss = dismissPrompt,
  ) {
    if (!copyAction) return undefined;
    if (copyAction.kind === "open-ai-settings") return {
      label: copyAction.label,
      shortLabel: copyAction.shortLabel,
      run: () => { onDismiss(); openSettings(); },
    };
    if (copyAction.kind === "change-model") return {
      label: copyAction.label,
      shortLabel: copyAction.shortLabel,
      run: () => { onDismiss(); (openChangeModel ?? openSettings)(); },
    };
    return {
      label: copyAction.label,
      shortLabel: copyAction.shortLabel,
      run: () => openReason({ mediaId: session.mediaId, contextKey: session.contextKey, batchId }),
    };
  }
  function buildFailurePrompt(session: PlaybackSession, errorKey: string): PlaybackPromptView {
    const failure = getTranslation().failure()!;
    const copy = mapPlaybackStatus({ source: "ai", cue: null, inFlight: 0, failure,
      retryAt: failure.retryAt ?? null }, text, { nowMs: Date.now() });
    return {
      key: `${FAILURE_PREFIX}${errorKey}`,
      title: copy.title,
      shortTitle: copy.shortTitle,
      message: copy.detail,
      shortMessage: copy.shortDetail,
      variant: "pill",
      tone: copy.tone === "error" ? "error" : "warning",
      errorLabel: text("playbackViewReasonFailed"),
      ...(failure.batchId ? { batchId: failure.batchId } : {}),
      primary: promptAction(copy.primaryAction, session, failure.batchId ?? null),
      secondary: promptAction(copy.secondaryAction, session, failure.batchId ?? null),
      ...(failure.classification === "user_action" && failure.reason !== "provider_missing" && retryProvider ? {
        tertiary: {
          label: text("settingsRetry"),
          shortLabel: text("settingsRetry"),
          run: () => retryProvider(),
        },
      } : {}),
      close: dismissPrompt,
    };
  }
  /** 状态行：无文字轨 / 读取受限 / 来源回落 / 本片来源消失；与失败共用同一位置，绝不叠加。 */
  function buildStatusPrompt(
    session: PlaybackSession,
    resolved: SubtitleResolution,
  ): { slot: "vanished" | "status"; prompt: PlaybackPromptView } | null {
    if (
      !state.readiness.configured
      && state.readiness.notice
      && resolved.second.source.kind === "ai"
      && resolved.secondChoice.kind === "ai"
    ) {
      const key = `${STATUS_PREFIX}provider:${session.mediaId}`;
      const dismiss = () => arbiter.dismissStatus(key);
      const copy = mapPlaybackStatus({ source: "ai", cue: null, inFlight: 0,
        failure: { classification: "user_action", reason: "provider_missing" }, retryAt: null }, text);
      return {
        slot: "status",
        prompt: {
          key,
          title: copy.title,
          shortTitle: copy.shortTitle,
          message: copy.detail,
          shortMessage: copy.shortDetail,
          variant: "pill",
          tone: "error",
          errorLabel: text("playbackViewReasonFailed"),
          primary: promptAction(copy.primaryAction, session, null, dismiss),
          secondary: promptAction(copy.secondaryAction, session, null, dismiss),
          close: dismiss,
        },
      };
    }
    if (state.availability === "none") {
      const noticeText = arbiter.tracksNotice(session.mediaId, "none",
        resolved.secondChoice.kind === "ai" ? state.readiness.tracksNotice : state.readiness.noSubtitlesNotice);
      const copy = mapPlaybackStatus({ source: "none", cue: null, inFlight: 0, failure: null, retryAt: null }, text);
      const key = `${STATUS_PREFIX}tracks:${session.mediaId}:${noticeText}`;
      return noticeText ? {
        slot: "status",
        prompt: {
          key,
          title: copy.title,
          shortTitle: copy.shortTitle,
          message: noticeText || copy.detail,
          shortMessage: copy.shortDetail,
          variant: "pill",
          tone: copy.tone === "error" ? "error" : "neutral",
          close: () => arbiter.dismissStatus(key),
        },
      } : null;
    }
    if (state.availability === "unread") {
      // 读取受限原因优先取适配器给出的具体键：登录限制、桥未安装等必须彼此可区分。
      const readNoticeKey = state.readDiagnostic?.noticeKey;
      const noticeText = arbiter.tracksNotice(
        session.mediaId,
        "unread",
        readNoticeKey ? text(readNoticeKey) : state.readiness.unreadNotice,
      );
      const key = `${STATUS_PREFIX}unread:${session.mediaId}:${noticeText}`;
      return noticeText ? {
        slot: "status",
        prompt: {
          key,
          title: noticeText,
          variant: "pill",
          tone: "error",
          close: () => arbiter.dismissStatus(key),
        },
      } : null;
    }
    if (resolved.second.reason === "sourceUnavailable") {
      // D3：显式本片来源消失时不回落第一字幕，第二行留空并要求重选。
      const key = `${STATUS_PREFIX}vanished:${session.mediaId}`;
      const dismiss = () => arbiter.dismissStatus(key);
      return {
        slot: "vanished",
        prompt: {
          key,
          title: text("playbackSourceVanishedTitle"),
          message: text("playbackSourceVanishedBody"),
          errorLabel: text("playbackSessionChangeFailed"),
          primary: { label: text("playbackReselectSource"), run: () => { dismiss(); openSettings(); } },
          close: dismiss,
        },
      };
    }
    if (resolved.second.source.kind === "ai" && resolved.aiSourceFallsBackToFirst) {
      const key = `${STATUS_PREFIX}fallback:${session.mediaId}`;
      return {
        slot: "status",
        prompt: {
          key,
          title: text("playbackSourceFallback"),
          variant: "pill",
          tone: "neutral",
          close: () => arbiter.dismissStatus(key),
        },
      };
    }
    return null;
  }
  function presentPrompt(session: PlaybackSession, resolved: SubtitleResolution, controlling: boolean): void {
    const failure = controlling ? getTranslation().failure() : null;
    const failureKey = failure
      ? JSON.stringify([session.mediaId, state.generations.cacheRevision, failure.reason, failure.classification])
      : null;
    arbiter.syncDerived({
      controlling,
      mediaId: session.mediaId,
      failureKey,
      buildFailure: () => buildFailurePrompt(session, failureKey!),
      buildStatus: () => buildStatusPrompt(session, resolved),
      resetProviderDismissal: resolved.second.source.kind !== "ai" || state.readiness.configured,
    });
  }
  function render() {
    if (state.disposal.disposed) return;
    const session = state.session;
    arbiter.syncMedia(session?.mediaId ?? "");
    const video = state.video;
    if (!session || !video) {
      overlay.render();
      syncNativeVisibility();
      return;
    }
    const resolved = resolution();
    const translation = getTranslation();
    const controlling = active();
    renderPlayback({
      settings: state.settings,
      session,
      resolved,
      timelines: state.timelines,
      timeMs: timeMs(),
      rate: video.playbackRate,
      active: controlling,
      translation,
      annotation: getAnnotation(),
      overlay,
      epoch: state.generations.subtitleEpoch,
    });
    syncNativeVisibility();
    presentPrompt(session, resolved, controlling);
  }
  return {
    prompts,
    arbiter,
    active,
    resolution,
    menuState,
    controls,
    mountOverlay,
    timeMs,
    render,
    setOverlayCueVisible(visible) {
      const wasVisible = overlayCueVisible;
      overlayCueVisible = visible;
      if (visible) {
        clearNativeReleaseGrace();
      } else if (wasVisible && state.video && !state.video.paused && !state.video.seeking && active()) {
        holdingNativeAfterCue = true;
        if (nativeReleaseTimer !== undefined) clearTimeout(nativeReleaseTimer);
        nativeReleaseTimer = setTimeout(() => {
          nativeReleaseTimer = undefined;
          holdingNativeAfterCue = false;
          syncNativeVisibility();
        }, NATIVE_RELEASE_GRACE_MS);
      } else {
        clearNativeReleaseGrace();
      }
      syncNativeVisibility();
    },
    dismissPrompt,
    resetPromptMedia: () => {
      clearNativeReleaseGrace();
      arbiter.resetMedia();
    },
    enablePrivateWindowNotice: () => arbiter.enablePrivateWindowNotice(),
    text,
  };
}
