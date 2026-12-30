import { resolveSubtitles } from "../subtitleSourcePolicy";
import type { JapaneseAnnotationScheduler, TranslationRenderProjection, TimerHandle } from "./types";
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

const SUBTITLE_TRACKS_NOTICE_DURATION_MS = 5000;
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

/** 低优先级胶囊（失败 / 一般状态）：一次性卡片（入口 / AI 需求 / 费用 / 本片缺失 / 显式来源消失）始终优先于它们。 */
export function isLowerPriorityPrompt(key: string | undefined): boolean {
  if (!key) return false;
  return key.startsWith(FAILURE_PREFIX) || (key.startsWith(STATUS_PREFIX) && !key.startsWith(`${STATUS_PREFIX}vanished:`));
}

/** 提示控制器端口：playerPrompts 的 update 子集。 */
export interface PlaybackPromptsPort {
  update(view: PlaybackPromptView | null): void;
}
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
  getTranslation(): TranslationRenderProjection;
  getAnnotation(): JapaneseAnnotationScheduler;
  getToggle(): PlaybackTogglePort | null;
  getColumn(): PlaybackColumnPort;
  getButton(): PlaybackButtonPort;
  /** 错误提示的翻译源刷新动作；由翻译模块提供。 */
  refreshTranslator(): void;
  /** 用户修复类提示的设置入口。 */
  openSettings(): void;
  /** 打开当前播放对应的安全诊断记录或翻译状态页。 */
  openReason(request: { mediaId: string; contextKey: string; batchId: string | null }): Promise<void>;
  privateWindow?: boolean;
}

export interface PlaybackView {
  readonly prompts: PlaybackPromptsPort;
  active(): boolean;
  resolution(): SubtitleResolution;
  menuState(): PlayerMenuState;
  controls(): void;
  mountOverlay(): void;
  timeMs(): number;
  render(): void;
  setOverlayCueVisible(visible: boolean): void;
  dismissPrompt(): void;
  /** 首次引导评估落地后再允许隐身告知卡出场，避免抢在入口 / 缺失卡之前。 */
  enablePrivateWindowNotice(): void;
  text(key: string, values?: Record<string, unknown>): string;
}

export function createPlaybackView({
  state,
  adapter,
  overlay,
  prompts,
  getTranslation,
  getAnnotation,
  getToggle,
  getColumn,
  getButton,
  refreshTranslator,
  openSettings,
  openReason,
  privateWindow = false,
}: PlaybackViewDeps): PlaybackView {
  const noticedTracks = new Set<string>();
  let tracksNotice: { key: string; mediaId: string; visible: boolean; timer: TimerHandle } | null = null;
  let nativeHidden: boolean | undefined;
  let overlayCueVisible = false;
  let dismissedStatusMediaId = "";
  const dismissedStatusKeys = new Set<string>();

  function syncNativeVisibility(): void {
    if (state.disposal.disposed) return;
    const session = state.session;
    const hidden = Boolean(session && state.video && nativeSubtitleShouldHide({
      active: active(),
      nativeOff: session.nativeSelection.state === "off",
      subtitlesVisible: session.subtitlesVisible,
      hasActiveCue: overlayCueVisible,
    }));
    if (nativeHidden === hidden) return;
    adapter.setNativeSubtitlesHidden(hidden);
    nativeHidden = hidden;
  }

  function subtitleTracksNotice(mediaId: string, kind: "none" | "unread", noticeText: string) {
    // readiness 尚未返回文案时不消耗曝光；同媒体的两种提示分别去重，重复 render 不重新计时。
    if (!noticeText) return null;
    const key = `${kind}:${mediaId}`;
    if (!noticedTracks.has(key)) {
      noticedTracks.add(key);
      if (tracksNotice) clearTimeout(tracksNotice.timer);
      const notice = {
        key,
        mediaId,
        visible: true,
        timer: setTimeout(() => {
          if (state.disposal.disposed || tracksNotice !== notice) return;
          notice.visible = false;
          if (state.session?.mediaId === mediaId) render();
        }, SUBTITLE_TRACKS_NOTICE_DURATION_MS),
      };
      tracksNotice = notice;
    }
    return tracksNotice?.key === key && tracksNotice.visible ? noticeText : null;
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
    prompts.update(visiblePrompt());
  }
  function mountOverlay() {
    overlay.mount();
  }
  /** 提示只有一条：一次性卡片（入口 / AI 需求 / 费用 / 本片缺失）优先，其余按失败→状态排列。 */
  const PRIVATE_WINDOW_KEY = "private-window";
  let presentedKey = "";
  let privateWindowReady = false;
  let privateWindowDismissed = false;

  /** 隐身告知卡是最低优先级的兜底：从不占用 state.prompt，任何一次性卡片都能直接覆盖它。 */
  function privateWindowPrompt(): PlaybackPromptView | null {
    if (!privateWindow || !privateWindowReady || privateWindowDismissed || !state.session) return null;
    return {
      key: PRIVATE_WINDOW_KEY,
      title: text("privateWindowTitle"),
      message: text("privateWindowBody"),
      tone: "warning",
      close: dismissPrivateWindow,
    };
  }
  function visiblePrompt(): PlaybackPromptView | null {
    const fallback = privateWindowPrompt();
    return active() ? state.prompt ?? fallback : fallback;
  }
  function dismissPrivateWindow() {
    privateWindowDismissed = true;
    prompts.update(visiblePrompt());
  }
  function dismissPrompt() {
    presentedKey = "";
    state.prompt = null;
    prompts.update(visiblePrompt());
  }
  function dismissStatusPrompt(key: string): void {
    dismissedStatusKeys.add(key);
    dismissPrompt();
  }

  function ownsPrompt(key: string | undefined): boolean {
    return !key || key.startsWith(STATUS_PREFIX) || key.startsWith(FAILURE_PREFIX);
  }
  /** 只在身份变化时推送：逐帧重绘不得重建提示 DOM 或重新播报。 */
  function pushPrompt(view: PlaybackPromptView | null): void {
    const key = view?.key ?? "";
    if (key === presentedKey) return;
    presentedKey = key;
    state.prompt = view;
    prompts.update(visiblePrompt());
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
    return {
      label: copyAction.label,
      shortLabel: copyAction.shortLabel,
      run: () => openReason({ mediaId: session.mediaId, contextKey: session.contextKey, batchId }),
    };
  }
  function failurePrompt(session: PlaybackSession): PlaybackPromptView | null {
    const failure = getTranslation().failure();
    if (!failure) {
      state.presentedError = "";
      return null;
    }
    const errorKey = JSON.stringify([session.mediaId, state.generations.cacheRevision,
      failure.reason, failure.classification]);
    if (state.presentedError === errorKey) return state.prompt;
    state.presentedError = errorKey;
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
      close: dismissPrompt,
    };
  }
  /** 状态行：无文字轨 / 读取受限 / 来源回落 / 本片来源消失；与失败共用同一位置，绝不叠加。 */
  function statusPrompt(session: PlaybackSession, resolved: SubtitleResolution): PlaybackPromptView | null {
    if (!state.readiness.configured && state.readiness.notice && resolved.second.source.kind === "ai") {
      const key = `${STATUS_PREFIX}provider:${session.mediaId}`;
      const dismiss = () => dismissStatusPrompt(key);
      const copy = mapPlaybackStatus({ source: "ai", cue: null, inFlight: 0,
        failure: { classification: "user_action", reason: "provider_missing" }, retryAt: null }, text);
      return {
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
      };
    }
    if (state.availability === "none") {
      const noticeText = subtitleTracksNotice(session.mediaId, "none",
        resolved.secondChoice.kind === "ai" ? state.readiness.tracksNotice : state.readiness.noSubtitlesNotice);
      const copy = mapPlaybackStatus({ source: "none", cue: null, inFlight: 0, failure: null, retryAt: null }, text);
      const key = `${STATUS_PREFIX}tracks:${session.mediaId}:${noticeText}`;
      return noticeText ? {
        key,
        title: copy.title,
        shortTitle: copy.shortTitle,
        message: noticeText || copy.detail,
        shortMessage: copy.shortDetail,
        variant: "pill",
        tone: copy.tone === "error" ? "error" : "neutral",
        close: () => dismissStatusPrompt(key),
      } : null;
    }
    if (state.availability === "unread") {
      // 读取受限原因优先取适配器给出的具体键：登录限制、桥未安装等必须彼此可区分。
      const readNoticeKey = state.readDiagnostic?.noticeKey;
      const noticeText = subtitleTracksNotice(
        session.mediaId,
        "unread",
        readNoticeKey ? text(readNoticeKey) : state.readiness.unreadNotice,
      );
      const key = `${STATUS_PREFIX}unread:${session.mediaId}:${noticeText}`;
      return noticeText ? {
        key,
        title: noticeText,
        variant: "pill",
        tone: "error",
        close: () => dismissStatusPrompt(key),
      } : null;
    }
    if (resolved.second.reason === "sourceUnavailable") {
      // D3：显式本片来源消失时不回落第一字幕，第二行留空并要求重选。
      const key = `${STATUS_PREFIX}vanished:${session.mediaId}`;
      const dismiss = () => dismissStatusPrompt(key);
      return {
        key,
        title: text("playbackSourceVanishedTitle"),
        message: text("playbackSourceVanishedBody"),
        errorLabel: text("playbackSessionChangeFailed"),
        primary: { label: text("playbackReselectSource"), run: () => { dismiss(); openSettings(); } },
        close: dismiss,
      };
    }
    if (resolved.second.source.kind === "ai" && resolved.aiSourceFallsBackToFirst) {
      const key = `${STATUS_PREFIX}fallback:${session.mediaId}`;
      return {
        key,
        title: text("playbackSourceFallback"),
        variant: "pill",
        tone: "neutral",
        close: () => dismissStatusPrompt(key),
      };
    }
    return null;
  }
  function presentPrompt(session: PlaybackSession, resolved: SubtitleResolution, controlling: boolean): void {
    // 未接管（总开关 / 本站关闭 / 撤权）不显示任何提示，并把上一帧的状态撤掉。
    if (!controlling) {
      if (ownsPrompt(state.prompt?.key)) pushPrompt(null);
      return;
    }
    if (session.mediaId !== dismissedStatusMediaId) {
      dismissedStatusMediaId = session.mediaId;
      dismissedStatusKeys.clear();
    }
    // 一次性卡片在场时不消耗状态曝光：卡片关闭后的第一帧仍能看到状态。
    if (!ownsPrompt(state.prompt?.key)) return;
    const failure = failurePrompt(session);
    if (failure) {
      pushPrompt(failure);
      return;
    }
    const status = statusPrompt(session, resolved);
    if (!status && (resolved.second.source.kind !== "ai" || state.readiness.configured)) {
      dismissedStatusKeys.delete(`${STATUS_PREFIX}provider:${session.mediaId}`);
    }
    pushPrompt(status && dismissedStatusKeys.has(status.key) ? null : status);
  }
  function render() {
    if (state.disposal.disposed) return;
    const session = state.session;
    if (tracksNotice && tracksNotice.mediaId !== session?.mediaId) {
      clearTimeout(tracksNotice.timer);
      tracksNotice = null;
    }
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
    active,
    resolution,
    menuState,
    controls,
    mountOverlay,
    timeMs,
    render,
    setOverlayCueVisible(visible) {
      overlayCueVisible = visible;
      syncNativeVisibility();
    },
    dismissPrompt,
    enablePrivateWindowNotice() {
      if (!privateWindow || privateWindowReady) return;
      privateWindowReady = true;
      prompts.update(visiblePrompt());
    },
    text,
  };
}
