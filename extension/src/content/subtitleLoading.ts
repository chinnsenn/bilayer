// [INPUT]: 轨道报告、字幕 store、播放会话和呈现端口。
// [OUTPUT]: 收敛轨道发现与逐行读取，保留当前世代的白名单诊断。
// [POS]: 内容字幕装载边界。更换会话、重载与成功结算清除过期错误。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { publicReadDiagnostic, type NoticeReadDiagnostic } from "./playerPresentation";
import { languageLabelKey } from "../../../ui/src/settings/ai/languages";
import type { Cue } from "../runtimeTypes";
import type { SiteAdapter, SiteTrackReport } from "./siteAdapter";
import type { PlaybackState } from "./playbackState";
import { isLowerPriorityPrompt, type PlaybackView } from "./playbackView";
import type { PlayerMenuAction } from "../../../ui/src/contracts/playerMenu";
import type { SubtitleStore, TimerHandle } from "./types";
import type { PlaybackTimelines } from "./playbackRendering";

const TRACK_QUERY_INTERVAL_MS = 2500;
const MAX_TRACK_QUERIES = 8;

/** 轨道报告与加载只经这些入口改会话事实。 */
export interface SubtitleLoadingSessionPort {
  dispatch(event: { type: "promptShown"; prompt: "secondMissing" }): void;
  /** 第二字幕缺失卡的选择走完整菜单动作（与列/按钮同一路径），不只是 reducer。 */
  action(value: PlayerMenuAction): Promise<boolean>;
  /** 路由上下文复核；报告到达先同步上下文再判断过期。 */
  syncContext(): void;
  /** 报告声明上下文已切换时重读原生选择。 */
  readSelection(): void;
  evaluateMissing(): void;
}

/** 加载层对翻译层的最小依赖。 */
export interface SubtitleLoadingTranslationPort {
  sync(): void;
  clearSchedulers(): void;
}

export interface SubtitleLoadingDeps {
  state: PlaybackState;
  adapter: SiteAdapter;
  store: SubtitleStore;
  view: PlaybackView;
  /** 翻译与注音端口：加载结算后同步调度源、换源时清调度世代。 */
  translation: SubtitleLoadingTranslationPort;
  session: SubtitleLoadingSessionPort;
  /** 展示既有播放器第二字幕选择，不提交字幕或目标语言动作。 */
  openSubtitlePicker(): void;
}

export interface SubtitleLoading {
  startTrackQueries(): void;
  clearTrackQueries(): void;
  clearReportTimer(): void;
  armReportTimer(): void;
  resetState(): void;
  /** 显式重载：只清签名与已加载键；可用性在调度器清空之后由调用方重置，保持原重绘时序。 */
  resetReload(): void;
  clearCache(): void;
  refresh(): Promise<void>;
  onReport(report: SiteTrackReport): void;
}

export function createSubtitleLoading({
  state,
  adapter,
  store,
  view,
  translation,
  session,
  openSubtitlePicker,
}: SubtitleLoadingDeps): SubtitleLoading {
  let reportTimer: TimerHandle | undefined;
  let trackQueryTimer: TimerHandle | undefined;

  function clearTrackQueries() {
    clearInterval(trackQueryTimer);
    trackQueryTimer = undefined;
  }
  function startTrackQueries() {
    clearTrackQueries();
    let remaining = MAX_TRACK_QUERIES;
    trackQueryTimer = setInterval(() => {
      if (--remaining === 0) clearTrackQueries();
      adapter.requestTracks();
    }, TRACK_QUERY_INTERVAL_MS);
  }

  function clearReportTimer() {
    clearTimeout(reportTimer);
    reportTimer = undefined;
  }
  function armReportTimer() {
    clearReportTimer();
    if (!state.session || !state.video || state.availability !== "unknown") return;
    const current = state.generations.media;
    const contextKey = state.session.contextKey;
    reportTimer = setTimeout(() => {
      reportTimer = undefined;
      if (current !== state.generations.media || state.disposal.disposed || state.availability !== "unknown") return;
      if (adapter.siteId === "netflix") {
        if (adapter.mediaContext()?.contextKey !== contextKey) return;
        state.readDiagnostic = { stage: "tracks", reason: "request_failed" };
      }
      state.availability = "unread";
      view.controls();
      view.render();
    }, 20000);
  }
  function resetState() {
    state.loadSignature = "";
    state.loadedTrackKeys = {};
    state.timelines = { first: [], second: [], source: [], placeholder: [] };
    state.loadErrors = {};
    state.availability = "unknown";
    state.authoritativeTracks = false;
    state.loadDiagnostics = {};
    state.readDiagnostic = null;
    state.pendingSecondMissingPrompt = null;
  }
  function resetReload() {
    state.loadSignature = "";
    state.loadedTrackKeys = {};
    state.generations.media++;
    state.generations.subtitleEpoch++;
    state.availability = "unknown";
    state.loadDiagnostics = {};
    state.readDiagnostic = null;
    clearReportTimer();
    translation.clearSchedulers();
    store.clear();
  }
  function clearCache() {
    store.clear();
  }
  async function refresh() {
    const playing = state.session;
    if (!playing) return;
    const resolved = view.resolution();
    const selected = {
      first: resolved.firstTrack,
      second: resolved.secondTrack,
      source: resolved.aiSource,
      placeholder: resolved.placeholder,
    };
    const signature = JSON.stringify([
      playing.mediaId,
      resolved.secondChoice,
      resolved.targetLanguage,
      ...Object.values(selected).map((track) => track?.key ?? ""),
    ]);
    if (signature === state.loadSignature) {
      translation.sync();
      view.render();
      view.controls();
      return;
    }
    state.loadSignature = signature;
    const token = ++state.generations.load;
    const nextKeys = Object.fromEntries(
      Object.entries(selected).map(([role, track]) => [role, track?.key ?? ""]),
    ) as Record<keyof PlaybackTimelines, string>;
    if (nextKeys.source !== state.loadedTrackKeys.source) {
      state.generations.subtitleEpoch++;
      translation.clearSchedulers();
    }
    const previousKeys = state.loadedTrackKeys;
    state.loadedTrackKeys = nextKeys;
    for (const role of Object.keys(selected) as Array<keyof PlaybackTimelines>) {
      if (nextKeys[role] !== previousKeys[role]) {
        state.timelines[role] = [];
        delete state.loadErrors[role];
        delete state.loadDiagnostics[role];
      }
    }
    view.render();
    await Promise.all(
      Object.entries(selected).map(async ([role, track]) => {
        const timelineRole = role as keyof PlaybackTimelines;
        if (nextKeys[timelineRole] === previousKeys[timelineRole] && state.timelines[timelineRole].length)
          return;
        if (!track || track.format !== "text") return;
        let cues: readonly Readonly<Cue>[] = [];
        let failed = false;
        let diagnostic: NoticeReadDiagnostic | null = null;
        try {
          cues = await store.load(track);
        } catch (error) {
          if (token !== state.generations.load || state.disposal.disposed) return;
          failed = true;
          diagnostic = publicReadDiagnostic(error && typeof error === "object" && "readDiagnostic" in error ? error.readDiagnostic : null);
        }
        if (token !== state.generations.load || state.disposal.disposed) return;
        if (failed) state.loadErrors[role] = "subtitle_unavailable";
        else delete state.loadErrors[role];
        if (diagnostic) state.loadDiagnostics[timelineRole] = diagnostic;
        else delete state.loadDiagnostics[timelineRole];
        state.timelines[timelineRole] = cues;
        translation.sync();
        view.render();
        view.controls();
      }),
    );
    const live = state.session;
    if (token !== state.generations.load || !live) return;
    translation.sync();
    view.render();
    const currentResolution = view.resolution();
    const missingKey = `secondMissing:${live.mediaId}`;
    const ownedPrompt = state.prompt?.key === missingKey ? state.prompt
      : state.pendingSecondMissingPrompt?.key === missingKey ? state.pendingSecondMissingPrompt : null;
    if (currentResolution.secondMissing && (ownedPrompt || !live.promptsShown.secondMissing)) {
      const targetLabelKey = languageLabelKey(currentResolution.targetLanguage);
      const targetLabel = targetLabelKey ? view.text(targetLabelKey) : currentResolution.targetLanguage;
      const title = currentResolution.secondChoice.kind === "track"
        ? view.text("playbackTrackMissingTitle")
        : view.text("playbackNativeMissingTitle", { p1: targetLabel });
      const message = view.text("playbackChooseSubtitleBody");
      const aiLabel = view.text("playbackTranslateToLanguage", { p1: targetLabel });
      const aiAction = {
        label: aiLabel,
        run: () => {
          view.dismissPrompt();
          void session.action({ type: "secondSubtitle", value: { kind: "ai" } });
        },
      };
      if (ownedPrompt) {
        const refreshed = { ...ownedPrompt, title, message, secondary: aiAction };
        if (state.prompt === ownedPrompt) state.prompt = refreshed;
        else state.pendingSecondMissingPrompt = refreshed;
      } else {
        const prompt = {
          key: missingKey,
          title,
          message,
          errorLabel: view.text("playbackSessionChangeFailed"),
          close: view.dismissPrompt,
          primary: {
            label: view.text("playbackChooseOtherSubtitle"),
            run: () => {
              view.dismissPrompt();
              openSubtitlePicker();
            },
          },
          secondary: aiAction,
        };
        if (state.prompt && !isLowerPriorityPrompt(state.prompt.key)) state.pendingSecondMissingPrompt = prompt;
        else {
          session.dispatch({ type: "promptShown", prompt: "secondMissing" });
          state.prompt = prompt;
          state.pendingSecondMissingPrompt = null;
        }
      }
    }
    view.controls();
  }
  function onReport(report: SiteTrackReport) {
    if (!state.disposal.initialized || state.disposal.disposed) return;
    session.syncContext();
    const current = state.session;
    if (!current) {
      if (report.playerApi && report.tracksComplete && report.tracksUnread) {
        state.availability = "unread";
        state.readDiagnostic = publicReadDiagnostic(report.readDiagnostic);
        view.controls();
        view.render();
      }
      return;
    }
    const staleContext = report.contextKey && report.contextKey !== current.contextKey;
    const staleMedia = report.mediaId && report.mediaId !== current.mediaId;
    if (staleContext || staleMedia) return;
    if (adapter.siteId === "netflix" && state.authoritativeTracks && !report.playerApi) return;
    if (report.playerApi && report.tracksComplete) state.authoritativeTracks = true;
    const selectionReady = adapter.siteId !== "netflix" || current.nativeSelection.state !== "unknown";
    if (report.tracksComplete && report.tracks.length > 0 && selectionReady) clearTrackQueries();
    if (report.contextChanged) {
      state.loadSignature = "";
      state.loadedTrackKeys = {};
      state.generations.load++;
      store.clear();
      session.readSelection();
    }
    state.tracks = report.tracksComplete
      ? report.tracks
      : [
          ...new Map(
            [...state.tracks, ...report.tracks].map((track) => [track.key, track]),
          ).values(),
        ];
    if (report.playerApi) {
      state.readDiagnostic = publicReadDiagnostic(report.readDiagnostic);
      clearReportTimer();
      if (report.tracksComplete || state.availability !== "available")
        state.availability = report.tracksUnread
          ? "unread"
          : state.tracks.length
            ? "available"
            : "none";
    }
    void refresh();
    session.evaluateMissing();
    view.controls();
  }
  return {
    startTrackQueries,
    clearTrackQueries,
    clearReportTimer,
    armReportTimer,
    resetState,
    resetReload,
    clearCache,
    refresh,
    onReport,
  };
}
