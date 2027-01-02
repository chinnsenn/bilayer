// [INPUT]: 播放身份、菜单动作与受信后台消息。
// [OUTPUT]: 提供字幕选择、术语表抽屉入口与无正文播放摘要。
// [POS]: content/ 的消息边界；播放状态包含术语表计数而不含词条正文。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import * as registry from "../siteRegistry";
import { recommendedFirst } from "../subtitleSourcePolicy";
import { TARGET_LANGUAGE_CODES } from "../settingsDefaults";
import type { PlaybackDiagnosticsState } from "../diagnosticsTypes";
import type { PlayerMenuAction } from "../../../ui/src/contracts/playerMenu";
import type { SiteAdapter } from "./siteAdapter";
import type { RuntimeMessageSender } from "./types";
import type { PlaybackState } from "./playbackState";
import type { PlaybackView } from "./playbackView";
import type { PlaybackCoordinator } from "./playbackCoordinator";
import type { SubtitleLoading } from "./subtitleLoading";
import type { PlaybackTranslation, PlaybackTranslationCache } from "./playbackTranslation";
import type { SubtitleResolution } from "../subtitleSourcePolicy";
import type { TranslationPipelineStatus } from "./types";
import type { ContentRuntime, RuntimeSend } from "./ports";
import { NETFLIX_PLOT_CONTEXT } from "../episodePlotContext";
import { isProviderHealthSnapshot, PROVIDER_HEALTH_CHANGED } from "../providerHealth";

export interface PlaybackMessagesDeps {
  state: PlaybackState;
  adapter: SiteAdapter;
  runtime: ContentRuntime;
  view: PlaybackView;
  coordinator: PlaybackCoordinator;
  loading: SubtitleLoading;
  translation: PlaybackTranslation;
  send: RuntimeSend;
  onGlossaryChanged?(action: Extract<PlayerMenuAction, { type: "glossaryChanged" }>): boolean;
  onOpenGlossary?(action: Extract<PlayerMenuAction, { type: "openGlossary" }>): Promise<boolean>;
}

export interface PlaybackMessages {
  action(value: PlayerMenuAction): Promise<boolean>;
  reload(): void;
  /** runtime.onMessage 的 content 侧处理器；只接受本扩展 id 的 sender。 */
  onMessage(message: unknown, sender: RuntimeMessageSender, respond: (response?: unknown) => void): boolean;
}

export function createPlaybackMessages({
  state,
  adapter,
  runtime,
  view,
  coordinator,
  loading,
  translation,
  send,
  onGlossaryChanged,
  onOpenGlossary,
}: PlaybackMessagesDeps): PlaybackMessages {

  async function action(value: PlayerMenuAction): Promise<boolean> {
    const session = state.session;
    if (!session || state.disposal.disposed) return false;
    switch (value.type) {
      case "glossaryChanged":
        return onGlossaryChanged?.(value) ?? false;
      case "openGlossary":
        return await onOpenGlossary?.(value) ?? false;
      case "firstSubtitle":
        return coordinator.selectFirst(value.trackKey);
      case "restoreFirstSubtitle": {
        const track =
          state.tracks.find(
            (entry) => entry.key === session.previousFirstKey && entry.format === "text",
          ) ?? recommendedFirst(state.tracks, session);
        return track ? coordinator.selectFirst(track.key) : false;
      }
      case "secondSubtitle":
        coordinator.dispatch({ type: "secondSubtitle", value: value.value });
        break;
      case "swap":
        coordinator.dispatch({ type: "swap" });
        view.controls();
        view.render();
        return true;
      case "targetLanguage":
        if (!TARGET_LANGUAGE_CODES.includes(value.language)) return false;
        coordinator.dispatch({ type: "targetLanguage", value: value.language });
        adapter.setTranslationLanguage?.(value.language);
        break;
      case "aiSource":
        coordinator.dispatch({ type: "aiSource", value: value.value });
        break;
      case "translationOnly":
        coordinator.dispatch({ type: "translationOnly", value: value.value });
        view.controls();
        view.render();
        return true;
      case "visibility":
        coordinator.dispatch({ type: "visibility", value: value.value });
        view.controls();
        view.render();
        return true;
      case "timingOffset":
        if (!Number.isFinite(value.value)) return false;
        coordinator.dispatch({ type: "timingOffset", value: value.value });
        view.render();
        return true;
      case "reload":
        void send({ type: "BILAYER_RELOAD" }).catch(() => null);
        reload();
        return true;
      case "connectProvider": {
        // 传输完成不等于导航成功：后台拒绝时动作必须失败，菜单才能进入重试。
        const response = await send({ type: "BILAYER_OPEN_SETTINGS_DRAWER", tab: "ai" }) as { ok?: boolean } | undefined;
        return response?.ok === true;
      }
      case "changeModel": {
        const response = await send({ type: "BILAYER_OPEN_SETTINGS_DRAWER", tab: "ai", action: "change-model" }) as { ok?: boolean } | undefined;
        return response?.ok === true;
      }
      case "retryProvider": {
        const response = await send({ type: "BILAYER_RETRY_PROVIDER" }) as { ok?: boolean } | undefined;
        if (response?.ok !== true) return false;
        void translation.refreshReadiness();
        return true;
      }
    }
    await loading.refresh();
    view.controls();
    view.render();
    return true;
  }
  function reload() {
    loading.resetReload();
    state.generations.media++;
    state.generations.subtitleEpoch++;
    translation.clearSchedulers();
    loading.clearCache();
    state.availability = "unknown";
    coordinator.clearMissingTimer();
    loading.armReportTimer();
    adapter.requestTracks({ force: true });
    coordinator.readSelection();
    void loading.refresh();
  }

  function currentPlaybackDiagnostics(resolved: SubtitleResolution, status: TranslationPipelineStatus, cache: PlaybackTranslationCache): PlaybackDiagnosticsState {
    const sourceKind = resolved.second.source.kind;
    const source = sourceKind === "ai" ? "ai" : sourceKind === "track" ? "site" : "none";
    const timeline = source === "ai" ? state.timelines.source : source === "site" ? state.timelines.second : [];
    const seconds = state.video?.currentTime;
    const playbackHeadMs = state.session && seconds !== undefined && Number.isFinite(seconds) ? Math.max(0, Math.round(seconds * 1000)) : null;
    const timeMs = (seconds ?? 0) * 1000 + (state.session?.timingOffsetMs ?? 0);
    const cueIndex = timeline.findIndex((cue) => cue.startMs <= timeMs && timeMs < cue.endMs);
    let cue: { id: string; status: "ready" | "waiting" } | null = null;
    let actualSource: PlaybackDiagnosticsState["source"] = source;
    let activeCueReady = false;
    if (cueIndex >= 0) {
      const id = String(cueIndex);
      const ready = source === "site" || translation.render.secondLine(id) !== "";
      activeCueReady = ready;
      cue = { id, status: ready ? "ready" : "waiting" };
      if (source === "ai" && ready && translation.render.request(id) === null) actualSource = "cached";
    }
    let translatedAheadMs: number | null = null;
    if (source === "ai") {
      let coveredUntil = timeMs;
      for (let index = Math.max(0, cueIndex); index < timeline.length; index++) {
        const item = timeline[index]!;
        if (item.startMs > coveredUntil) break;
        const ready = index === cueIndex ? activeCueReady : translation.render.secondLine(String(index)) !== "";
        if (!ready) break;
        coveredUntil = Math.max(coveredUntil, item.endMs);
      }
      translatedAheadMs = Math.max(0, Math.round(coveredUntil - timeMs));
    }
    const failure = status.failure ?? (source === "ai" && !state.readiness.configured && Boolean(state.readiness.notice)
      ? { classification: "user_action" as const, reason: "provider_missing" } : null);
    const blockTelemetry = source === "ai" ? translation.blockTelemetry() : { activeBlocks: [], avgFirstLineMs: null };
    return { source: actualSource, cue, inFlight: status.inFlight, failure, retryAt: status.retryAt,
      translatedAheadMs, providerName: source === "ai" ? state.readiness.providerName ?? null : null,
      newTranslatedCues: source === "ai" ? Math.max(0, status.accepted - cache.hits) : 0,
      cacheHits: source === "ai" ? cache.hits : 0, playbackHeadMs, ...blockTelemetry };
  }
  function stateSnapshot(includeLivePreview: boolean) {
    const menu = view.menuState();
    const resolved = view.resolution();
    const translationStatus = translation.status();
    const translationCache = translation.cache();
    return {
      ...menu,
      settings: {
        ...menu.settings,
        primaryCenterY: state.settings.primaryCenterY,
        secondaryCenterY: state.settings.secondaryCenterY,
      },
      mediaId: state.session?.mediaId ?? "",
      contextKey: state.session?.contextKey ?? "",
      watchId: adapter.mediaContext(location.href)?.watchId ?? "",
      siteName: registry.getSite(adapter.siteId)?.name ?? "",
      playbackUrl: adapter.mediaContext(location.href)?.playbackUrl ?? "",
      url: location.href,
      selectedTrackKeys: {
        primary: menu.session.firstSubtitleOnTop
          ? (resolved.firstTrack?.key ?? "")
          : (resolved.secondTrack?.key ?? ""),
        secondary: menu.session.firstSubtitleOnTop
          ? (resolved.secondTrack?.key ?? "")
          : (resolved.firstTrack?.key ?? ""),
        aiSource: resolved.aiSource?.key ?? "",
      },
      loadStatus: Object.fromEntries(
        (
          [
            ["primary", menu.session.firstSubtitleOnTop ? "first" : "second"],
            ["secondary", menu.session.firstSubtitleOnTop ? "second" : "first"],
            ["aiSource", "source"],
          ] as const
        ).map(([role, logical]) => [
          role,
          {
            cueCount: state.timelines[logical].length,
            error: state.loadErrors[logical] ?? "",
            ...(state.loadDiagnostics[logical]
              ? { readDiagnostic: state.loadDiagnostics[logical] }
              : {}),
          },
        ]),
      ),
      translationStatus,
      translationCache,
      playbackDiagnostics: currentPlaybackDiagnostics(resolved, translationStatus, translationCache),
      ...(includeLivePreview ? { liveTranslationPreview: resolved.second.source.kind === "ai" ? translation.livePreview() : [] } : {}),
      ...(adapter.siteId === "bilibili" || state.readDiagnostic ? { subtitleReadDiagnostic: state.readDiagnostic } : {}),
    };
  }
  function isBackgroundSender(sender: RuntimeMessageSender): boolean {
    if (sender.tab !== undefined || !sender.url) return false;
    const api = runtime.runtime;
    if (sender.url === api.getURL("background.js") || sender.url === api.getURL("_generated_background_page.html")) return true;
    // Safari and standalone WebKit report the service worker's base URL using different schemes.
    const base = api.getURL("").replace(/\/$/, "");
    const isWebKitBase = base.startsWith("safari-web-extension://") || base.startsWith("webkit-extension://");
    return isWebKitBase && (sender.url === base || sender.url === `${base}/`);
  }
  function onMessage(
    message: unknown,
    sender: RuntimeMessageSender,
    respond: (response?: unknown) => void,
  ): boolean {
    if (state.disposal.disposed || !message || typeof message !== "object") return false;
    const payload = message as Record<string, unknown>;
    if (sender.id !== runtime.runtime.id) return false;
    if (payload.type === "BILAYER_RELOAD") {
      reload();
      respond({ ok: true });
      return false;
    }
    if (payload.type === PROVIDER_HEALTH_CHANGED && isBackgroundSender(sender) && isProviderHealthSnapshot(payload.snapshot)) {
      translation.applyProviderHealth(payload.snapshot);
      return false;
    }
    if (payload.type === "BILAYER_GET_STATE") {
      const includeLivePreview = payload.includeLivePreview === true && isBackgroundSender(sender);
      respond(stateSnapshot(includeLivePreview));
      if (!includeLivePreview) void translation.refreshReadiness();
      return false;
    }
    if (payload.type === "BILAYER_CACHE_ACTION") return cacheAction(payload, sender, respond);
    if (payload.type === NETFLIX_PLOT_CONTEXT && isBackgroundSender(sender) && adapter.readEpisodePlot) {
      const isCurrent = () => state.disposal.initialized && !state.disposal.disposed && state.disposal.permissionGranted &&
        state.settings.enabled && state.settings.sites.netflix === true && state.settings.aiGlossaryEnabled === true &&
        state.settings.aiGlossaryPlotEnabled === true && adapter.siteId === "netflix" &&
        state.session?.mediaId === payload.mediaId && state.session?.contextKey === payload.contextKey &&
        adapter.mediaContext()?.contextKey === payload.contextKey && view.resolution().second.source.kind === "ai";
      if (typeof payload.mediaId !== "string" || typeof payload.contextKey !== "string" || !isCurrent()) return false;
      void adapter.readEpisodePlot().then(plot => respond(isCurrent() ? plot : undefined), () => respond());
      return true;
    }
    return false;
  }
  function cacheAction(
    payload: Record<string, unknown>,
    sender: RuntimeMessageSender,
    respond: (response?: unknown) => void,
  ): boolean {
    if (!isBackgroundSender(sender) || (payload.mediaId && payload.mediaId !== state.session?.mediaId))
      return false;
    if (
      payload.action !== "retranslate" &&
      payload.action !== "clear-current" &&
      payload.action !== "clear-all"
    )
      return false;
    const ok = translation.cacheAction(payload.action === "retranslate");
    respond({ ok, mediaId: state.session?.mediaId });
    return false;
  }
  return { action, reload, onMessage };
}
