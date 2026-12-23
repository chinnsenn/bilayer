import { recommendedFirst } from "../subtitleSourcePolicy";
import { reducePlaybackSession } from "./playbackSession";
import type { NativeSelectionEvent } from "../runtimeTypes";
import type { PlaybackSessionEvent } from "./playbackSession";
import type { PlaybackSession } from "../settingsTypes";
import type { SiteAdapter } from "./siteAdapter";
import type { PlaybackState } from "./playbackState";
import type { PlaybackView } from "./playbackView";
import type { SubtitleLoading } from "./subtitleLoading";
import type { PlaybackTranslation } from "./playbackTranslation";
import type { TimerHandle } from "./types";

export interface PlaybackCoordinatorDeps {
  state: PlaybackState;
  adapter: SiteAdapter;
  view: PlaybackView;
  loading: SubtitleLoading;
  translation: PlaybackTranslation;
  /** 会话进入 / 换片 / 离开后通知引导：身份变化才作废旧许可。 */
  onSessionChange?(session: PlaybackSession | null): void;
}

export interface PlaybackCoordinator {
  dispatch(event: PlaybackSessionEvent): void;
  syncContext(): void;
  readSelection(): void;
  onSelection(event: NativeSelectionEvent): void;
  evaluateMissing(): void;
  selectFirst(key: string): Promise<boolean>;
  clearMedia(): void;
  clearMissingTimer(): void;
}

export function createPlaybackCoordinator({
  state,
  adapter,
  view,
  loading,
  translation,
  onSessionChange,
}: PlaybackCoordinatorDeps): PlaybackCoordinator {
  let missingTimer: TimerHandle | undefined;
  let wasPlaybackPage = false;

  function dispatch(event: PlaybackSessionEvent) {
    const previous = state.session;
    state.session = reducePlaybackSession(state.session, event);
    // 会话身份变化才通知引导：同片重建保留本片去重，换片 / 离开作废旧许可。
    if (state.session !== previous) onSessionChange?.(state.session);
  }
  function clearMissingTimer() {
    clearTimeout(missingTimer);
    missingTimer = undefined;
  }
  function clearMedia() {
    state.generations.media++;
    state.generations.load++;
    state.generations.subtitleEpoch++;
    state.selectionController?.abort();
    state.selectionController = null;
    clearMissingTimer();
    loading.clearReportTimer();
    loading.clearTrackQueries();
    translation.cancelWait();
    view.dismissPrompt();
    state.tracks = [];
    state.presentedError = "";
    loading.resetState();
    translation.clearSchedulers();
    loading.clearCache();
  }
  function syncContext() {
    const context = adapter.mediaContext(location.href);
    const leftPlaybackPage = wasPlaybackPage && !context?.isPlaybackPage;
    wasPlaybackPage = context?.isPlaybackPage === true;
    if (!context?.isPlaybackPage || !context.mediaId) {
      if (state.session) {
        clearMedia();
        dispatch({ type: "leave" });
        view.controls();
        view.render();
      }
      if (leftPlaybackPage) adapter.clearPlayerContext?.();
      return;
    }
    if (
      state.session?.mediaId === context.mediaId &&
      state.session.contextKey === context.contextKey
    )
      return;
    const previousContextKey = state.session?.contextKey;
    clearMedia();
    dispatch({
      type: "enter",
      identity: { mediaId: context.mediaId, contextKey: context.contextKey },
      defaults: state.settings,
    });
    if (previousContextKey)
      adapter.clearPlayerContext?.({
        routeTransition: true,
        previousContextKey,
        preserveContextKey: context.contextKey,
      });
    adapter.setTranslationLanguage?.(
      state.session!.targetLanguageOverride ?? state.settings.myLanguage,
    );
    view.mountOverlay();
    loading.armReportTimer();
    loading.startTrackQueries();
    view.controls();
    view.render();
    void translation.refreshReadiness();
    void adapter.injectBridge().then((ready) => {
      if (ready && state.session?.contextKey === context.contextKey) {
        adapter.requestTracks();
        readSelection();
      }
    });
  }
  function readSelection() {
    if (adapter.capabilities === "L0") return;
    const current = state.generations.media;
    void adapter.nativeSelection.read().then((snapshot) => {
      if (current === state.generations.media && !state.disposal.disposed)
        onSelection({ snapshot, cause: "extension" });
    });
  }
  function onSelection(event: NativeSelectionEvent) {
    if (!state.disposal.initialized || !state.session) return;
    const previous = state.session;
    dispatch({ type: "selection", event, observedAt: Date.now() });
    if (state.session === previous) return;
    if (event.cause === "external") {
      state.selectionController?.abort();
      state.selectionController = null;
    }
    clearMissingTimer();
    const selection = state.session!.nativeSelection;
    if (
      selection.state === "selected" &&
      (previous.nativeSelection.state !== "selected" || previous.nativeSelection.trackKey !== selection.trackKey)
    )
      view.dismissPrompt();
    void loading.refresh();
    evaluateMissing();
    view.controls();
  }
  function evaluateMissing() {
    clearMissingTimer();
    const session = state.session;
    if (!view.active() || !session) return;
    const selectionIsOff = session.nativeSelection.state === "off";
    const tracksArePending = state.availability === "unknown" || state.availability === "unread";
    if (!selectionIsOff || tracksArePending) return;
    const pendingNativeOff = session.pendingNativeOff;
    if (!pendingNativeOff && session.startup === "handled") return;
    const current = state.generations.media;
    const revision = session.nativeSelection.revision;
    missingTimer = setTimeout(
      () => {
        missingTimer = undefined;
        const live = state.session;
        if (
          current !== state.generations.media ||
          !live ||
          live.nativeSelection.state !== "off" ||
          live.nativeSelection.revision !== revision ||
          !view.active()
        )
          return;
        const candidate = (pendingNativeOff
          ? state.tracks.find((track) => track.key === live.previousFirstKey && track.format === "text")
          : null) ?? recommendedFirst(state.tracks, live);
        if (pendingNativeOff) {
          dispatch({ type: "visibility", value: false });
          view.controls();
          view.render();
        }
        if (candidate) {
          dispatch({ type: "startupHandled" });
          void selectFirst(candidate.key);
        }
      },
      pendingNativeOff ? Math.max(0, 300 - (Date.now() - pendingNativeOff.observedAt)) : 1000,
    );
  }
  async function selectFirst(key: string) {
    if (
      !state.session ||
      adapter.capabilities === "L0" ||
      !state.tracks.some((track) => track.key === key && track.format === "text")
    )
      return false;
    state.selectionController?.abort();
    const controller = new AbortController();
    state.selectionController = controller;
    const current = state.generations.media;
    const result = await adapter.nativeSelection.select(key, { signal: controller.signal });
    if (controller.signal.aborted || current !== state.generations.media || !result.ok) return false;
    state.selectionController = null;
    view.dismissPrompt();
    readSelection();
    return true;
  }
  return {
    dispatch,
    syncContext,
    readSelection,
    onSelection,
    evaluateMissing,
    selectFirst,
    clearMedia,
    clearMissingTimer,
  };
}
