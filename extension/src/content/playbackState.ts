import type { Track } from "../runtimeTypes";
import { providerCostInfo } from "../providerPresets";
import type { PlaybackSession, ContentSettings } from "../settingsTypes";
import type { PromptView as PlaybackPromptView } from "../../../ui/src/player-menu/promptView";
import type { PlaybackTimelines } from "./playbackRendering";
import type { AiReadiness, NormalizedReadDiagnostic, SubtitleAvailability } from "./types";
import type { NoticeReadDiagnostic } from "./playerPresentation";
import type { PlayerMenuGlossary } from "../../../ui/src/contracts/playerMenu";

/** 本片全部可变事实：谁写谁负责，跨模块只经此明确字段与 typed ports 合作。 */
export interface PlaybackState {
  settings: ContentSettings;
  session: PlaybackSession | null;
  tracks: Track[];
  video: HTMLVideoElement | null;
  availability: SubtitleAvailability;
  authoritativeTracks: boolean;
  readDiagnostic: NoticeReadDiagnostic | null;
  readiness: AiReadiness;
  timelines: PlaybackTimelines;
  loadErrors: Record<string, string>;
  loadDiagnostics: Partial<Record<keyof PlaybackTimelines, NormalizedReadDiagnostic>>;
  loadedTrackKeys: Partial<Record<keyof PlaybackTimelines, string>>;
  loadSignature: string;
  disposal: {
    disposed: boolean;
    initialized: boolean;
    permissionGranted: boolean;
  };
  generations: {
    media: number;
    load: number;
    subtitleEpoch: number;
    cacheRevision: number;
    readinessToken: number;
  };
  selectionController: AbortController | null;
  /** 播放器事件解绑与逐帧重绘句柄；换 video 时先解绑再重挂。 */
  unbindPlayback: (() => void) | null;
  frame: number;
  prompt: PlaybackPromptView | null;
  pendingSecondMissingPrompt: PlaybackPromptView | null;
  presentedError: string;
  nativeMenuStatus: "mounted" | "unavailable";
  glossary: PlayerMenuGlossary | null;
}

export function createPlaybackState(settings: ContentSettings): PlaybackState {
  return {
    settings,
    session: null,
    tracks: [],
    video: null,
    availability: "unknown",
    authoritativeTracks: false,
    readDiagnostic: null,
    readiness: {
      configured: false,
      providerName: null,
      cacheIdentity: null,
      billing: providerCostInfo(null),
      notice: null,
      tracksNotice: "",
      noSubtitlesNotice: "",
      unreadNotice: "",
    },
    timelines: { first: [], second: [], source: [], placeholder: [] },
    loadErrors: {},
    loadDiagnostics: {},
    loadedTrackKeys: {},
    loadSignature: "",
    disposal: { disposed: false, initialized: false, permissionGranted: false },
    generations: { media: 0, load: 0, subtitleEpoch: 0, cacheRevision: 0, readinessToken: 0 },
    selectionController: null,
    unbindPlayback: null,
    frame: 0,
    prompt: null,
    pendingSecondMissingPrompt: null,
    presentedError: "",
    nativeMenuStatus: "unavailable",
    glossary: null,
  };
}
