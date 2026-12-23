// [INPUT]: 已核验播放身份、站点作品线索和当前原/目标语言。
// [OUTPUT]: 多源状态、原文可用词条计数与当前播放的实际显示命中摘要。
// [POS]: 播放到作品解析的边界；实体证据仅在内存聚合，不投影正文或实体标识。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { PlayerMenuAction, PlayerMenuGlossary } from "../../../ui/src/contracts/playerMenu";
import type { GlossaryMessage, GlossaryPlaybackCue, GlossaryResponse } from "../glossary";
import type { SubtitleResolution } from "../subtitleSourcePolicy";
import type { SiteAdapter } from "./siteAdapter";
import type { PlaybackState } from "./playbackState";

interface PlaybackGlossaryOptions {
  state: PlaybackState;
  adapter: SiteAdapter;
  resolution(): SubtitleResolution;
  send<T>(message: GlossaryMessage): Promise<T>;
  update(): void;
}

type PlaybackGlossarySnapshot = PlayerMenuGlossary & Pick<GlossaryMessage,
  "year" | "originalLanguage" | "seasonCount" | "episodeCount" | "titles">;

/** 作品解析独立于翻译：按播放身份和语言对单飞，迟到回包不得改另一片的面板。 */
export function createPlaybackGlossary({ state, adapter, resolution, send, update }: PlaybackGlossaryOptions) {
  const attempted = new Set<string>();
  const flights = new Map<string, Promise<GlossaryResponse>>();
  let currentKey = "";
  let revision = 0;
  let hitIdentity = "";
  const hitIds = new Set<string>();
  const checkedCues = new Set<string>();
  const unknownCues = new Set<string>();
  function resetHits(value: PlayerMenuGlossary | null): void {
    const identity = value?.workId ? JSON.stringify([value.mediaId, value.contextKey, value.workId,
      value.sourceLanguage, value.targetLanguage]) : "";
    if (identity === hitIdentity) return;
    hitIdentity = identity;
    hitIds.clear(); checkedCues.clear(); unknownCues.clear();
  }
  function projectHits(value: PlayerMenuGlossary): void {
    resetHits(value);
    if (!value.workId) return;
    value.sessionHitCount = hitIds.size;
    value.sessionHitStatus = unknownCues.size || !checkedCues.size ? "unknown" : hitIds.size ? "observed" : "none";
  }
  function observeDisplayed(cue: GlossaryPlaybackCue): void {
    const live = snapshot(), value = state.glossary;
    if (!live?.ai || !value?.workId || value.mediaId !== cue.mediaId || value.contextKey !== cue.contextKey
      || value.sourceLanguage !== cue.sourceLanguage || value.targetLanguage !== cue.targetLanguage
      || live.mediaId !== cue.mediaId || live.contextKey !== cue.contextKey
      || live.sourceLanguage !== cue.sourceLanguage || live.targetLanguage !== cue.targetLanguage) return;
    const evidence = cue.hits?.workId === value.workId ? cue.hits : undefined;
    if (!evidence) {
      if (unknownCues.has(cue.cueId) || checkedCues.has(cue.cueId)) return;
      unknownCues.add(cue.cueId);
    } else {
      unknownCues.delete(cue.cueId);
      checkedCues.add(cue.cueId);
      for (const id of evidence.entityIds) hitIds.add(id);
    }
    const count = value.sessionHitCount, status = value.sessionHitStatus;
    projectHits(value);
    if (count !== value.sessionHitCount || status !== value.sessionHitStatus) update();
  }

  function snapshot(): PlaybackGlossarySnapshot | null {
    const session = state.session;
    if (state.disposal.disposed || !state.disposal.initialized || !state.disposal.permissionGranted
      || !state.settings.enabled || state.settings.aiGlossaryEnabled !== true
      || state.settings.sites[adapter.siteId] !== true || !session) return null;
    const context = adapter.mediaContext();
    if (!context?.isPlaybackPage || !context.mediaId || context.mediaId !== session.mediaId
      || context.contextKey !== session.contextKey) return null;
    const resolved = resolution();
    const source = session.aiSourceOverride ?? state.settings.aiSource;
    const ai = resolved.second.source.kind === "ai";
    const sourceLanguage = (ai ? resolved.aiSource?.language : undefined) ?? resolved.firstTrack?.language
      ?? (source.kind === "language" ? source.language : session.nativeSelection.audioLanguage) ?? "";
    const targetLanguage = ai ? resolved.aiTargetLanguage : resolved.targetLanguage;
    if (!sourceLanguage || !targetLanguage) return null;
    const documentTitle = adapter.getWorkTitle?.();
    const title = context.title || documentTitle;
    const titles = [...new Set([...(context.titles ?? []), title, documentTitle].filter((text): text is string => Boolean(text)))].slice(0, 4);
    return {
      mediaId: context.mediaId, contextKey: context.contextKey, sourceLanguage, targetLanguage, ai,
      ...(title ? { title } : {}), ...(titles.length ? { titles } : {}),
      ...(context.netflixId ? { netflixId: context.netflixId } : {}),
      ...(context.netflixKind ? { netflixKind: context.netflixKind } : {}),
      ...(context.year !== undefined ? { year: context.year } : {}),
      ...(context.seasonCount !== undefined ? { seasonCount: context.seasonCount } : {}),
      ...(context.episodeCount !== undefined ? { episodeCount: context.episodeCount } : {}),
      originalLanguage: context.originalLanguage || session.nativeSelection.audioLanguage || sourceLanguage,
    };
  }
  function lookupKey(value: PlaybackGlossarySnapshot): string {
    return JSON.stringify([value.mediaId, value.contextKey, value.sourceLanguage, value.targetLanguage,
      value.netflixId ?? "", value.netflixKind ?? "", value.title ?? "", value.titles ?? [],
      value.year, value.originalLanguage, value.seasonCount, value.episodeCount,
      state.settings.aiGlossarySources]);
  }
  function key(value: PlaybackGlossarySnapshot): string {
    return JSON.stringify([lookupKey(value), value.ai]);
  }
  function sync(): void {
    const next = snapshot();
    if (!next) {
      if (state.disposal.disposed || !state.disposal.permissionGranted || !state.settings.enabled
        || state.settings.aiGlossaryEnabled !== true || state.settings.sites[adapter.siteId] !== true) {
        attempted.clear();
        flights.clear();
      }
      if (currentKey || state.glossary) {
        currentKey = "";
        revision++;
        state.glossary = null;
        resetHits(null);
        update();
      }
      return;
    }
    const nextKey = key(next);
    if (nextKey === currentKey) return;
    const previous = state.glossary;
    currentKey = nextKey;
    const token = ++revision;
    state.glossary = { ...next, status: "loading" };
    // 元数据晚于轨道到达时，保留同一播放/语言对已经确认的作品名。
    const applicable = previous?.mediaId === next.mediaId && previous.contextKey === next.contextKey
      && previous.sourceLanguage === next.sourceLanguage && previous.targetLanguage === next.targetLanguage ? previous : null;
    if (applicable?.activeTitle) Object.assign(state.glossary, { activeTitle: applicable.activeTitle,
      workId: applicable.workId, entryCount: applicable.entryCount, sourceEntryCount: applicable.sourceEntryCount });
    const lookup = lookupKey(next);
    const action = !next.ai || attempted.has(lookup) ? "read" : "resolve";
    if (action === "read" && applicable) Object.assign(state.glossary, {
      queried: applicable.queried, failures: applicable.failures, errorCode: applicable.errorCode,
      missingSourceNames: applicable.missingSourceNames,
    });
    projectHits(state.glossary);
    update();
    // 非 AI 模式只读取绑定；不能消耗之后切换到 AI 模式的识别机会。
    const message: GlossaryMessage = { type: "glossary", action,
      mediaId: next.mediaId, contextKey: next.contextKey,
      sourceLanguage: next.sourceLanguage, targetLanguage: next.targetLanguage,
      ...(next.netflixId ? { netflixId: next.netflixId } : {}),
      ...(next.netflixKind ? { netflixKind: next.netflixKind } : {}),
      ...(action === "resolve" ? { title: next.title, titles: next.titles, year: next.year,
        originalLanguage: next.originalLanguage, seasonCount: next.seasonCount, episodeCount: next.episodeCount } : {}) };
    const flightKey = JSON.stringify([nextKey, action]);
    let flight = flights.get(flightKey);
    if (!flight) {
      flight = send<GlossaryResponse>(message);
      flights.set(flightKey, flight);
    }
    const request = flight;
    void request.then((response) => {
      if (token !== revision || currentKey !== nextKey) return;
      const live = snapshot();
      if (!live || key(live) !== nextKey) return;
      if (action === "resolve" && response?.ok && !response.errorCode) {
        attempted.add(lookup);
        if (attempted.size > 32) attempted.delete(attempted.values().next().value!);
      }
      const view = response?.view;
      const bound = Boolean(view?.workId);
      const candidates = response?.candidates ?? [];
      const errorCode = response?.errorCode ?? (!response?.ok ? "storage" : undefined);
      state.glossary = { ...next,
        status: bound ? "bound" : errorCode ? "error" : candidates.length ? "candidates" : "unbound",
        ...(bound && view ? { workId: view.workId, title: view.title, activeTitle: view.title,
          entryCount: view.entries.filter((entry) => !entry.deleted).length,
          sourceEntryCount: view.entries.filter((entry) => !entry.deleted &&
            [entry.names[next.sourceLanguage]?.label, ...(entry.names[next.sourceLanguage]?.aliases ?? [])]
              .some(label => typeof label === "string" && label.trim().length > 0)).length,
          recognition: view.manual ? "manual" : "automatic",
          ...(view.links ? { links: view.links } : {}),
          ...(view.missingSourceNames !== undefined ? { missingSourceNames: view.missingSourceNames } : {}) } : {}),
        candidateCount: candidates.length, candidates,
        ...(response?.queried ? { queried: response.queried } : {}),
        ...(response?.failures ? { failures: response.failures } : {}),
        ...(errorCode ? { errorCode } : {}) };
      if (action === "read" && applicable) {
        if (!response?.queried?.length && applicable.queried) state.glossary.queried = applicable.queried;
        if (applicable.failures) state.glossary.failures = { ...applicable.failures, ...response?.failures };
        if (!errorCode && applicable.errorCode) state.glossary.errorCode = applicable.errorCode;
      }
      projectHits(state.glossary);
      if (errorCode && action === "resolve") attempted.delete(lookup);
      update();
    }).catch(() => {
      if (action === "resolve" && flights.get(flightKey) === request) attempted.delete(lookup);
      if (token === revision && currentKey === nextKey) {
        state.glossary = { ...next, ...(applicable ?? {}), status: applicable?.workId ? "bound" : "error", errorCode: "network" };
        projectHits(state.glossary);
        update();
      }
      // 失败只留在术语表状态行，不占用播放器提示。
    }).finally(() => {
      if (flights.get(flightKey) === request) flights.delete(flightKey);
    });
  }
  function changed(action: Extract<PlayerMenuAction, { type: "glossaryChanged" }>): boolean {
    const live = snapshot();
    if (!live || live.mediaId !== action.mediaId || live.contextKey !== action.contextKey
      || live.sourceLanguage !== action.sourceLanguage || live.targetLanguage !== action.targetLanguage) return false;
    revision++;
    state.glossary = { ...state.glossary, ...live, title: action.title, activeTitle: action.title };
    update();
    refresh();
    return true;
  }
  /** 编辑保存后只重读本地状态；不重新识别或触发付费重译。 */
  function refresh(): void {
    const next = snapshot();
    if (next?.ai) attempted.add(lookupKey(next));
    currentKey = "";
    sync();
  }
  return { sync, changed, refresh, observeDisplayed };
}
