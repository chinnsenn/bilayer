// [INPUT]: 播放上下文、缓存、翻译调度与编辑暂停事实。
// [OUTPUT]: 提供译文投影、仅内容侧的逐句显示证据、诊断与首句等待。
// [POS]: content/ 的翻译运行协调器；编辑期间不重新领取暂停恢复权。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { TRANSLATION_MAX_IN_FLIGHT } from "../translationBlockLimits";
import { isTranslationCacheIdentity } from "../runtimeTypes";
import { buildCueContentDescriptors, translationSourceVersion } from "../translationCacheKey";
import { systemClock } from "../systemClock";
import { MODEL_PRICING_COMPARE_URL } from "../providerPresets";
import { isNewerProviderHealthSnapshot, isProviderHealthEntry, providerHealthToFailure, type ProviderHealthEntry, type ProviderHealthSnapshot } from "../providerHealth";
import { createTranslationDispatchCapacity } from "./translation_dispatch_capacity";
import { createTranslationPrefetchScheduler } from "./translation_prefetch_scheduler";
import type { PrefetchContext, PrefetchPrompt } from "./translation_prefetch_scheduler";
import { createTranslationRenderModel } from "./translation_render_model";
import { createFirstCueWait } from "./first_cue_wait";
import { createJapaneseAnnotationScheduler } from "./japaneseAnnotationScheduler";
import { firstCueAt } from "./subtitleTimelineIndex";
import type { ActiveTranslationBlock, LiveTranslationCuePreview } from "../diagnosticsTypes";
import type { TranslationCacheIdentity } from "../runtimeTypes";
import type { RuntimeSend } from "./ports";
import type { PortLike } from "./translation_prefetch_scheduler";
import type {
  AiReadiness,
  JapaneseAnnotationDispatchResponse,
  JapaneseAnnotationPrepareResponse,
  JapaneseAnnotationScheduler,
  TranslationFailureView,
  TranslationPipelineStatus,
  TranslationRenderProjection,
} from "./types";
import type { GuidancePort } from "../../../ui/src/player-menu/guidance";
import type { PlaybackState } from "./playbackState";
import type { PlaybackView } from "./playbackView";
import type { PromptArbiter } from "./promptArbiter";
import type { Cue } from "../runtimeTypes";
import type { GlossaryCueHitEvidence, GlossaryPlaybackCue } from "../glossary";

export interface PlaybackTranslationDeps {
  state: PlaybackState;
  send: RuntimeSend;
  /** 单块消息适配器：每次调用创建独立 PortLike，失效判定由注入的消息传输负责。 */
  openPort(): PortLike;
  getView(): PlaybackView;
  arbiter: PromptArbiter;
  /** 就绪度变化后重建字幕源；由加载模块提供。 */
  refreshSubtitles(): Promise<void>;
  /** 引导 IO：AI 需求卡次数由后台原子领取，保存失败不宣称记住。 */
  guidance: GuidancePort;
  isEditing?(): boolean;
  onGlossaryCueDisplayed?(cue: GlossaryPlaybackCue): void;
}

export interface PlaybackTranslationCache {
  hits: number;
  storageError: string | null;
}

export interface PlaybackTranslation {
  readonly render: TranslationRenderProjection;
  readonly annotation: JapaneseAnnotationScheduler;
  sync(): void;
  /** 服务或来源变更、重载时成对撤销翻译与注音。 */
  clearSchedulers(): void;
  refreshReadiness(): Promise<void>;
  applyProviderHealth(snapshot: ProviderHealthSnapshot): void;
  observeCurrent(seek?: boolean): void;
  onVideoPlay(): void;
  onVideoPause(): void;
  /** 首句等待进行中：播放器 play 事件据此区分“自己恢复”与“用户播放”。 */
  isWaiting(): boolean;
  cancelWait(): void;
  /** 重译跳过当前来源的缓存读取并替换新译 cue；没有可重译来源时拒绝。清除撤销译文和注音会话。 */
  cacheAction(retranslate: boolean): boolean;
  /** 终态卸载：释放端口、容量等待者与首句计时器。 */
  dispose(): void;
  status(): TranslationPipelineStatus;
  cache(): PlaybackTranslationCache;
  blockTelemetry(): { activeBlocks: readonly ActiveTranslationBlock[]; avgFirstLineMs: number | null };
  livePreview(): readonly LiveTranslationCuePreview[];
}

export function createPlaybackTranslation({
  state,
  send,
  openPort,
  getView,
  arbiter,
  refreshSubtitles,
  guidance,
  isEditing,
  onGlossaryCueDisplayed,
}: PlaybackTranslationDeps): PlaybackTranslation {
  const capacity = createTranslationDispatchCapacity(TRANSLATION_MAX_IN_FLIGHT);
  const model = createTranslationRenderModel();
  const firstCueWait = createFirstCueWait({ clock: systemClock });
  let aiCostPromptedGeneration = -1;
  let localCachePromptedGeneration = -1;
  let promptSource = "";
  let prompt: PrefetchPrompt = null;
  let sourceEpoch = 0;
  let hydrateToken = 0;
  let sourceSignature = "";
  let sourceVersion = "";
  let retranslation: { signature: string; version: string } | null = null;
  let hits = 0;
  let acceptedCount = 0;
  let storageError: string | null = null;
  let context: PrefetchContext | null = null;
  let timeline: readonly Cue[] = [];
  let liveChangeQueued = false;
  let hydrated: ReadonlyMap<string, string> = new Map();
  /** 逐 cue 的译文来源块；缓存命中不伪造，只有真实 block.accepted 才写入。 */
  const acceptedBlocks = new Map<string, string>();
  const glossaryHits = new Map<string, GlossaryCueHitEvidence>();
  const displayedGlossaryCues = new Map<string, GlossaryCueHitEvidence | undefined>();
  let displayedGlossaryWorkId = "";
  /** 已知最新的后台健康快照。来自就绪响应时只含当前服务这一项。 */
  let knownHealth: ProviderHealthSnapshot | null = null;
  /** 调度器当前的门禁是否来自后台健康态；本页自己的失败不算。 */
  let healthGated = false;

  /**
   * 把当前服务的健康态投影到调度器与失败提示。
   * 健康态为空时，只有后台确实变化过（lift）或门禁本就来自后台才放行：
   * 重复读取就绪度不能清掉后台没有记录的本页失败，否则会反复重试。
   */
  function projectHealth(lift: boolean): void {
    const gate = providerHealthToFailure(state.readiness.health, systemClock.now());
    if (gate === null && !healthGated && !lift) return;
    healthGated = gate !== null;
    scheduler.setProviderGate(gate);
    if (gate === null && (prompt?.classification === "user_action" || prompt?.classification === "rate_limit")) {
      prompt = null;
      arbiter.clearFailureDedup();
      arbiter.dismiss("failure");
    }
  }
  function applyProviderHealth(snapshot: ProviderHealthSnapshot): void {
    if (state.disposal.disposed) return;
    if (!isNewerProviderHealthSnapshot(knownHealth, snapshot)) return;
    knownHealth = snapshot;
    // 服务刚变更、身份还没读回：先记下快照，就绪响应到达时再按新服务取值。
    const providerId = state.readiness.cacheIdentity?.providerId;
    if (!providerId) return;
    state.readiness = { ...state.readiness, health: snapshot.entries[providerId] ?? null, healthBootId: snapshot.bootId };
    projectHealth(true);
    getView().controls();
    getView().render();
    invalidateLiveSnapshot();
  }
  /** 就绪响应带回当前服务的健康态。响应途中已收到更新的广播时，改从广播里取当前服务。 */
  function adoptReportedHealth(
    providerId: string | undefined,
    reported: { bootId: string; revision: number; health: ProviderHealthEntry | null },
  ): { health: ProviderHealthEntry | null; changed: boolean } {
    const { bootId, revision, health } = reported;
    if (!bootId) return { health, changed: false };
    if (knownHealth?.bootId === bootId && revision < knownHealth.revision) {
      return { health: (providerId && knownHealth.entries[providerId]) || null, changed: true };
    }
    const changed = isNewerProviderHealthSnapshot(knownHealth, reported);
    knownHealth = { bootId, revision, entries: health ? { [health.providerId]: health } : {} };
    return { health, changed };
  }

  function invalidateLiveSnapshot(): void {
    if (liveChangeQueued) return;
    liveChangeQueued = true;
    queueMicrotask(() => {
      liveChangeQueued = false;
      if (!state.disposal.disposed) void send({ type: "BILAYER_PLAYBACK_DIAGNOSTICS_CHANGED" }).catch(() => null);
    });
  }
  const scheduler = createTranslationPrefetchScheduler({
    capacity,
    maxInFlight: TRANSLATION_MAX_IN_FLIGHT,
    clock: systemClock,
    openPort,
    getAccepted: (_identity, id) => hydrated.get(id),
    getContextCount: () => state.settings.aiContextCount,
    onAccepted: (id, text, blockId, evidence) => {
      acceptedBlocks.set(id, blockId);
      if (evidence) glossaryHits.set(id, evidence);
      else glossaryHits.delete(id);
      if (model.accept(renderContextKey(), id, text).changed) acceptedCount++;
      firstCueWait.onAccepted(id);
      if (state.disposal.initialized) getView().render();
    },
    onPrompt: (next) => {
      prompt = next;
      if (next && next.classification !== "transient") firstCueWait.onBlockFailed(next.classification);
      if (state.disposal.initialized) getView().render();
    },
    onFailed: (ids) => {
      if (model.markFailed(renderContextKey(), ids).changed && state.disposal.initialized) getView().render();
    },
    onUpdate: () => {
      if (state.disposal.initialized) getView().render();
    },
    onLiveChange: invalidateLiveSnapshot,
  });

  const annotation = createJapaneseAnnotationScheduler({
    prepare: (message) => send<JapaneseAnnotationPrepareResponse>(message),
    dispatch: (message) => send<JapaneseAnnotationDispatchResponse>(message),
    cancel: (message) => send(message).catch(() => null),
    // 翻译与注音共用同一个容量实例：翻译有需求时注音排队，任何一方都不能另开并发。
    capacity,
    onUpdate: () => {
      if (state.disposal.initialized) getView().render();
    },
  });

  function timeSeconds() {
    return ((state.video?.currentTime ?? 0) * 1000 + (state.session?.timingOffsetMs ?? 0)) / 1000;
  }
  function renderContextKey() {
    return `${state.session?.contextKey ?? ""}#${state.generations.cacheRevision}#${sourceEpoch}#${sourceVersion}`;
  }
  /** 首句等待只在 AI 第二行、等待开启、字幕可见且接管生效时参与。 */
  function waitEnabled() {
    return !isEditing?.() && state.settings.aiWaitForFirstSubtitle
      && getView().resolution().second.source.kind === "ai"
      && state.session?.subtitlesVisible === true
      && getView().active();
  }
  /** 播放事件驱动调度水位、首句等待和当前缓存句的实况回显。 */
  function observeCurrent(seek = false) {
    if (state.disposal.disposed) return;
    const seconds = timeSeconds();
    if (seek) {
      scheduler.seek(seconds);
      firstCueWait.onSeek();
    } else scheduler.updatePlaybackHead(seconds);
    const video = state.video;
    if (!video) return;
    const waitingEnabled = waitEnabled();
    firstCueWait.setContext(state.session?.contextKey ?? "", sourceEpoch, waitingEnabled);
    const projected = currentProjection();
    if (!waitingEnabled && !projected) return;
    const timeMs = seconds * 1000;
    const index = firstCueAt(timeline, timeMs, false);
    if (projected) scheduler.observeCachedCue(index);
    if (!waitingEnabled) return;
    const current = timeline[index];
    const cue = current ? { id: String(index), start: current.startMs / 1000, end: current.endMs / 1000 } : null;
    if (firstCueAt(state.timelines.placeholder, timeMs, true) >= 0) return;
    firstCueWait.observe({
      video,
      playheadSeconds: seconds,
      firstCue: cue,
      accepted: cue ? model.secondLine(cue.id) !== "" : false,
    });
  }
  /** 丢弃当前来源的一切投影与在途块，保留播放上下文。 */
  function resetSource() {
    hydrateToken++;
    sourceEpoch++;
    sourceSignature = "";
    sourceVersion = "";
    hydrated = new Map();
    acceptedBlocks.clear();
    glossaryHits.clear();
    displayedGlossaryCues.clear();
    displayedGlossaryWorkId = "";
    hits = 0;
    acceptedCount = 0;
    storageError = null;
    if (context) scheduler.updateContext(context, []);
    model.setContext(renderContextKey());
  }
  /** 只读后台 cue 投影：token 由调用方持有，迟到的读取既不投影正文也不启动块。 */
  async function hydrateIdentity(token: number, renderKey: string, identity: TranslationCacheIdentity, request: Record<string, unknown>) {
    const response = await send<{ ok?: boolean; rows?: { id: string; text: string; glossaryHits?: unknown }[]; errorCode?: string }>({
      type: "BILAYER_READ_TRANSLATION_CUES",
      ...request,
      cacheIdentity: identity,
    }).catch(() => null);
    if (token !== hydrateToken || state.disposal.disposed) return false;
    if (response?.ok !== true) {
      storageError = response?.errorCode ?? "storage_unavailable";
      return false;
    }
    const rows = Array.isArray(response.rows) ? response.rows : [];
    model.hydrate(renderKey, rows);
    const accepted = new Map<string, string>();
    for (const row of rows) {
      accepted.set(row.id, row.text);
      const rawHits = row.glossaryHits as { workId?: unknown; entityIds?: unknown } | undefined;
      if (rawHits && typeof rawHits === "object" && typeof rawHits.workId === "string" && rawHits.workId
        && Array.isArray(rawHits.entityIds) && rawHits.entityIds.every((id) => typeof id === "string")) {
        glossaryHits.set(row.id, { workId: rawHits.workId, entityIds: rawHits.entityIds as string[] });
      }
    }
    hydrated = accepted;
    hits = rows.length;
    acceptedCount = rows.length;
    return true;
  }
  function sync() {
    const session = state.session;
    if (!session) return;
    const view = getView();
    const resolved = view.resolution();
    const nextPromptSource = JSON.stringify([
      session.mediaId,
      resolved.secondChoice,
      session.aiSourceOverride ?? state.settings.aiSource,
      resolved.aiTargetLanguage,
      resolved.aiSource?.key,
    ]);
    if (promptSource !== nextPromptSource) {
      promptSource = nextPromptSource;
      arbiter.clearFailureDedup();
      arbiter.dismiss("failure");
      clearTranslator();
    }
    const cacheIdentity = state.readiness.cacheIdentity;
    if (
      !view.active() ||
      !resolved.firstTrack ||
      resolved.second.source.kind !== "ai" ||
      !cacheIdentity ||
      !resolved.aiSource ||
      !state.readiness.configured ||
      !state.timelines.source.length
    ) {
      if (context || sourceSignature) clearTranslator(true);
      return;
    }
    // 费用告知只在真的会派发 AI 时出现：未配置服务不弹，避免与“连接服务”提示重复。
    if (
      !state.settings.guidance.aiCostAcknowledged &&
      aiCostPromptedGeneration !== state.generations.media &&
      !arbiter.hasBlocking()
    ) {
      aiCostPromptedGeneration = state.generations.media;
      // 首次 AI 费用告知只与本机状态绑定：后台确认保存成功后才收起并更新本地事实，失败留在卡片上可重试。
      const acknowledge = async () => {
        const result = await guidance.mark("aiCostAcknowledged");
        if (!result.ok) throw new Error("consent_not_saved");
        state.settings = {
          ...state.settings,
          guidance: { ...state.settings.guidance, aiCostAcknowledged: true },
        };
        arbiter.dismiss("aiCost");
      };
      const { billing } = state.readiness;
      arbiter.present("aiCost", {
        key: `aiCost:${session.mediaId}`,
        title: view.text("playbackAiCostTitle"),
        message: view.text({
          none: "aiCostNoService",
          local: "aiCostLocal",
          provider: "aiCostProvider",
        }[billing.kind]),
        link: { href: billing.pricingUrl, label: view.text("aiCostPricing") },
        errorLabel: view.text("playbackAiCostNotSaved"),
        primary: { label: view.text("playbackAiCostAgree"), run: acknowledge },
        close: () => arbiter.dismiss("aiCost"),
      });
    } else if (
      state.settings.guidance.aiCostAcknowledged &&
      state.settings.aiCacheMode === "session" &&
      state.settings.guidance.localCachePromptPending &&
      localCachePromptedGeneration !== state.generations.media &&
      !arbiter.hasBlocking()
    ) {
      localCachePromptedGeneration = state.generations.media;
      const enableLocal = async () => {
        const result = await send<{ ok?: boolean }>({ type: "BILAYER_ENABLE_LOCAL_CACHE" });
        if (!result?.ok) throw new Error("local_cache_not_saved");
        state.settings = {
          ...state.settings,
          aiCacheMode: "local",
          guidance: { ...state.settings.guidance, localCachePromptPending: false },
        };
        arbiter.dismiss("localCachePrompt");
      };
      const dismissLocal = async () => {
        const result = await send<{ ok?: boolean }>({ type: "BILAYER_DISMISS_LOCAL_CACHE_PROMPT" }).catch(() => null);
        if (result?.ok) {
          state.settings = {
            ...state.settings,
            guidance: { ...state.settings.guidance, localCachePromptPending: false },
          };
        }
        arbiter.dismiss("localCachePrompt");
      };
      arbiter.present("localCachePrompt", {
        key: `localCachePrompt:${session.mediaId}`,
        title: view.text("playbackLocalCacheTitle"),
        message: view.text("playbackLocalCacheBody"),
        errorLabel: view.text("playbackLocalCacheNotSaved"),
        primary: { label: view.text("playbackLocalCacheEnable"), run: enableLocal },
        dismiss: { label: view.text("playbackLocalCacheDismiss"), run: () => { void dismissLocal(); } },
        close: () => { void dismissLocal(); },
      });
    }
    const source = resolved.aiSource;
    const nextTimeline = state.timelines.source;
    const signature = JSON.stringify([
      session.contextKey,
      session.mediaId,
      source.key,
      source.language,
      resolved.aiTargetLanguage,
      cacheIdentity,
      state.generations.subtitleEpoch,
    ]);
    if (signature === sourceSignature && timeline === nextTimeline) {
      observeCurrent();
      return;
    }
    sourceSignature = signature;
    sourceEpoch++;
    timeline = nextTimeline;
    sourceVersion = "";
    if (context) scheduler.updateContext(context, []);
    context = null;
    hydrated = new Map();
    acceptedBlocks.clear();
    glossaryHits.clear();
    displayedGlossaryCues.clear();
    displayedGlossaryWorkId = "";
    hits = 0;
    acceptedCount = 0;
    storageError = null;
    model.setContext(renderContextKey());
    const token = ++hydrateToken;
    const epoch = sourceEpoch;
    void Promise.all([
      translationSourceVersion(nextTimeline),
      buildCueContentDescriptors(nextTimeline),
    ]).then(([version, cueDescriptors]) => {
      if (token !== hydrateToken || state.disposal.disposed || timeline !== nextTimeline) return;
      sourceVersion = version;
      // 重译只作用于确认时的媒体、来源、服务与时间线；换片或改译文身份时恢复正常缓存策略。
      const rerun = retranslation;
      const replaceCachedCues = rerun?.signature === signature && (!rerun.version || rerun.version === version);
      retranslation = replaceCachedCues ? { signature, version } : null;
      const current: PrefetchContext = {
        contextKey: session.contextKey,
        identity: { ...cacheIdentity },
        mediaId: session.mediaId,
        sourceTrackKey: source.key,
        sourceVersion: version,
        sourceLanguage: source.language,
        targetLanguage: resolved.aiTargetLanguage,
        ...(replaceCachedCues ? { replaceCachedCues: true as const } : {}),
      };
      context = current;
      const renderKey = renderContextKey();
      model.setContext(renderKey);
      const read = replaceCachedCues ? Promise.resolve(true) : hydrateIdentity(token, renderKey, cacheIdentity, {
        contextKey: session.contextKey,
        mediaId: session.mediaId,
        sourceTrackKey: source.key,
        sourceVersion: version,
        sourceLanguage: source.language,
        targetLanguage: resolved.aiTargetLanguage,
        cues: cueDescriptors,
      });
      void read.then((hydratedOk) => {
        // 身份已换：旧读取既不能投影正文，也不能启动旧块。
        if (token !== hydrateToken || context !== current || state.disposal.disposed) return;
        // 身份不一致说明 provider 已在读取途中变化：清空等下一次同步重建，不派发旧身份。
        if (!hydratedOk && storageError === "context_changed") {
          clearTranslator();
          return;
        }
        // 先对齐真实播放头再启用时间线：暂停在非零位置时不能先计划片头块。
        scheduler.updatePlaybackHead(timeSeconds());
        scheduler.updateContext(current, { source: nextTimeline }, hydrated.size ? hydrated : undefined);
        // 上面的更新清掉了门禁：按当前服务重新投影，不沿用上一个服务的状态。
        projectHealth(false);
        firstCueWait.setContext(current.contextKey, epoch, waitEnabled());
        observeCurrent();
        view.render();
      });
    });
  }
  async function refreshReadiness() {
    const token = ++state.generations.readinessToken;
    const mediaId = state.session?.mediaId;
    try {
      const response = await send<Record<string, unknown>>({ type: "BILAYER_AI_READINESS" });
      if (
        state.disposal.disposed ||
        token !== state.generations.readinessToken ||
        mediaId !== state.session?.mediaId ||
        response?.ok !== true
      )
        return;
      const identity: TranslationCacheIdentity | null = isTranslationCacheIdentity(
        response.cacheIdentity,
      )
        ? {
            providerId: response.cacheIdentity.providerId,
            model: response.cacheIdentity.model,
            modelParametersKey: response.cacheIdentity.modelParametersKey,
          }
        : null;
      const billing = response.billing && typeof response.billing === "object" ? response.billing as Record<string, unknown> : null;
      const healthBootId = typeof response.healthBootId === "string" ? response.healthBootId : "";
      const { health, changed: healthChanged } = adoptReportedHealth(identity?.providerId, {
        bootId: healthBootId,
        revision: typeof response.healthRevision === "number" ? response.healthRevision : 0,
        health: isProviderHealthEntry(response.health) ? response.health : null,
      });
      const readiness: AiReadiness = {
        configured: response.configured === true,
        providerName: typeof response.providerName === "string" && response.providerName.trim() ? response.providerName.trim() : null,
        cacheIdentity: identity,
        billing: {
          kind: billing?.kind === "none" || billing?.kind === "local" ? billing.kind : "provider",
          pricingUrl: MODEL_PRICING_COMPARE_URL,
        },
        notice: typeof response.notice === "string" ? response.notice : null,
        tracksNotice: typeof response.tracksNotice === "string" ? response.tracksNotice : "",
        noSubtitlesNotice: typeof response.noSubtitlesNotice === "string" ? response.noSubtitlesNotice : "",
        unreadNotice: typeof response.unreadNotice === "string" ? response.unreadNotice : "",
        health,
        healthBootId,
      };
      state.readiness = readiness;
      projectHealth(healthChanged);
      void refreshSubtitles();
      getView().controls();
      getView().render();
    } catch {
      /* 后台边界失败保留已知事实，下一次显式触发再读取。 */
    }
  }
  /** 同片停止等待：先按原上下文结束，只恢复扩展自己暂停的当前视频；换片 / 卸载不恢复旧视频。 */
  function clearTranslator(resumeWait = false) {
    if (resumeWait && state.session) firstCueWait.setContext(state.session.contextKey, sourceEpoch, false);
    resetSource();
    context = null;
    timeline = [];
    firstCueWait.setContext("", -1, false);
  }
  function clearSchedulers() {
    retranslation = null;
    clearTranslator(false);
    annotation.clear();
  }
  const currentProjection = () => timeline === state.timelines.source && sourceVersion !== "";
  const render: TranslationRenderProjection = {
    secondLine: (cueId) => (currentProjection() ? model.secondLine(cueId) : ""),
    isFailed: (cueId) => (currentProjection() ? model.isFailed(cueId) : false),
    isPending: (cueId) => currentProjection() && scheduler.isPending(cueId),
    request: (cueId) => {
      if (!currentProjection()) return null;
      const batchId = acceptedBlocks.get(cueId);
      return batchId ? { task: "translation", batchId, cueId } : null;
    },
    sourceVersion: () => (currentProjection() ? sourceVersion : ""),
    observeDisplayed: (cueId) => {
      const session = state.session;
      const glossary = state.glossary;
      if (!onGlossaryCueDisplayed || !currentProjection() || !context || !session || !glossary?.workId
        || context.mediaId !== session.mediaId || context.contextKey !== session.contextKey
        || glossary.sourceLanguage !== context.sourceLanguage || glossary.targetLanguage !== context.targetLanguage) return;
      if (displayedGlossaryWorkId !== glossary.workId) {
        displayedGlossaryWorkId = glossary.workId;
        displayedGlossaryCues.clear();
      }
      const evidence = glossaryHits.get(cueId);
      if (displayedGlossaryCues.has(cueId) && displayedGlossaryCues.get(cueId) === evidence) return;
      displayedGlossaryCues.set(cueId, evidence);
      onGlossaryCueDisplayed({ mediaId: session.mediaId, contextKey: session.contextKey,
        sourceLanguage: context.sourceLanguage, targetLanguage: context.targetLanguage,
        cueId, hits: evidence });
    },
    failure: () => prompt as TranslationFailureView | null,
    consecutiveFailures: () => scheduler.getState().consecutiveFailures,
  };
  return {
    render,
    annotation,
    sync,
    clearSchedulers,
    refreshReadiness,
    applyProviderHealth,
    observeCurrent,
    onVideoPlay() {
      if (state.video) firstCueWait.onVideoPlay(state.video);
    },
    onVideoPause() {
      if (state.video) firstCueWait.onVideoPause(state.video);
    },
    isWaiting() {
      return firstCueWait.isWaiting();
    },
    cancelWait() {
      firstCueWait.setContext("", -1, false);
    },
    cacheAction(retranslate) {
      if (retranslate) {
        sync();
        if (!sourceSignature || timeline !== state.timelines.source) return false;
      }
      retranslation = retranslate ? { signature: sourceSignature, version: sourceVersion } : null;
      state.generations.cacheRevision++;
      clearTranslator(true);
      if (!retranslate) annotation.clear();
      sync();
      return true;
    },
    status(): TranslationPipelineStatus {
      const schedulerState = scheduler.getState();
      return {
        phase: schedulerState.phase,
        accepted: acceptedCount,
        consecutiveFailures: schedulerState.consecutiveFailures,
        inFlight: scheduler.inFlightCount(),
        retryAt: scheduler.nextRetryAt(),
        failure: scheduler.lastFailure(),
      };
    },
    cache() {
      return { hits, storageError };
    },
    blockTelemetry() {
      return currentProjection()
        ? { activeBlocks: scheduler.activeBlocks(), avgFirstLineMs: scheduler.avgFirstLineMs() }
        : { activeBlocks: [], avgFirstLineMs: null };
    },
    livePreview: () => currentProjection() ? scheduler.livePreview() : [],
    dispose() {
      clearSchedulers();
      scheduler.dispose();
      capacity.dispose();
      firstCueWait.dispose();
    },
  };
}
