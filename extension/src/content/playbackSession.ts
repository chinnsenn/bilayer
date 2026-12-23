import type { NativeSelectionEvent, NativeSelectionSnapshot } from "../runtimeTypes";
import type { PlaybackSession, PlaybackPrompt, SecondSubtitleChoice, SessionAiSource, ContentSettings, TargetLanguage } from "../settingsTypes";

export interface PlaybackIdentity { mediaId: string; contextKey: string }
export type PlaybackSessionEvent =
  | { type: "enter"; identity: PlaybackIdentity; defaults: ContentSettings }
  | { type: "leave" }
  | { type: "selection"; event: NativeSelectionEvent; observedAt: number }
  | { type: "startupHandled" }
  | { type: "secondSubtitle"; value: SecondSubtitleChoice }
  | { type: "swap" }
  | { type: "targetLanguage"; value: TargetLanguage | null }
  | { type: "aiSource"; value: SessionAiSource | null }
  | { type: "translationOnly"; value: boolean }
  | { type: "visibility"; value: boolean }
  | { type: "toggleVisibility" }
  | { type: "timingOffset"; value: number }
  | { type: "promptShown"; prompt: PlaybackPrompt };

/** 协调器可持有此状态 / dispatch 表面；不规定监听器、DOM 或持久化实现。 */
export interface PlaybackSessionMachine {
  readonly state: PlaybackSession | null;
  dispatch(event: PlaybackSessionEvent): PlaybackSession | null;
}

function unknownSelection(contextKey: string): NativeSelectionSnapshot {
  return { contextKey, revision: -1, state: "unknown", trackKey: null, audioLanguage: null, recommendedTrackKey: null, siteLanguage: "" };
}

export function createPlaybackSession(identity: PlaybackIdentity, defaults: ContentSettings): PlaybackSession {
  return {
    ...identity, nativeSelection: unknownSelection(identity.contextKey),
    secondOverride: null,
    firstSubtitleOnTop: defaults.firstSubtitleOnTop,
    targetLanguageOverride: null, aiSourceOverride: null, translationOnly: defaults.translationOnly,
    subtitlesVisible: true, timingOffsetMs: 0, previousFirstKey: null,
    startup: "pending", pendingNativeOff: null,
    promptsShown: { secondMissing: false, aiDemand: false, entry: false },
  };
}

/** enter 必须使用已核验 mediaId；同片新 context 只作废宿主快照，保留本片覆盖与提示去重。 */
export function reducePlaybackSession(state: PlaybackSession | null, event: PlaybackSessionEvent): PlaybackSession | null {
  if (event.type === "leave") return null;
  if (event.type === "enter") {
    if (!state || state.mediaId !== event.identity.mediaId) return createPlaybackSession(event.identity, event.defaults);
    if (state.contextKey === event.identity.contextKey) return state;
    return { ...state, contextKey: event.identity.contextKey, nativeSelection: unknownSelection(event.identity.contextKey), pendingNativeOff: null };
  }
  if (!state) return null;
  switch (event.type) {
    case "selection": {
      const { snapshot, cause } = event.event;
      // context / revision 是状态机的先后约束；旧播放器和迟到事件不得覆盖当前选择。
      if (snapshot.contextKey !== state.contextKey || snapshot.revision <= state.nativeSelection.revision) return state;
      const selected = snapshot.state === "selected";
      const nativeOff = cause === "external" && snapshot.state === "off"
        && (state.nativeSelection.state === "selected" || state.pendingNativeOff !== null);
      return {
        ...state, nativeSelection: snapshot,
        previousFirstKey: selected ? snapshot.trackKey : state.previousFirstKey,
        startup: selected ? "handled" : state.startup,
        pendingNativeOff: nativeOff ? state.pendingNativeOff ?? { observedAt: event.observedAt } : null,
      };
    }
    case "startupHandled": return { ...state, startup: "handled" };
    case "secondSubtitle": return { ...state, secondOverride: { ...event.value } };
    case "swap": return { ...state, firstSubtitleOnTop: !state.firstSubtitleOnTop };
    case "targetLanguage": return { ...state, targetLanguageOverride: event.value };
    case "aiSource": return { ...state, aiSourceOverride: event.value === null ? null : { ...event.value } };
    case "translationOnly": return { ...state, translationOnly: event.value };
    case "visibility": return { ...state, subtitlesVisible: event.value };
    case "toggleVisibility": return { ...state, subtitlesVisible: !state.subtitlesVisible };
    case "timingOffset": return { ...state, timingOffsetMs: event.value };
    case "promptShown": return { ...state, promptsShown: { ...state.promptsShown, [event.prompt]: true } };
  }
}
