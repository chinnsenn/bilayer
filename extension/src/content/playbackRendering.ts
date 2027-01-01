// [INPUT]: 字幕时间线、播放时钟与显示偏好。
// [OUTPUT]: 提供当前字幕区间查询和播放器渲染。
// [POS]: 顶层播放与嵌入播放共用的字幕区间选择。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { Cue } from "../runtimeTypes";
import type { PlaybackSession, ContentSettings } from "../settingsTypes";
import type { SubtitleResolution } from "../subtitleSourcePolicy";
import type {
  CueRequestRef,
  JapaneseAnnotationRowInput,
  JapaneseAnnotationScheduler,
  TranslationRenderProjection,
} from "./types";
import type { SubtitleOverlay } from "./overlay";
import { EXACT_TIME_LIMIT, cachedTimelineBounds, firstEnding, isStableTimeline, startBound, timelineBounds } from "./subtitleTimelineIndex";

type RenderCue = Cue & { sourceIndex?: number; request?: CueRequestRef };

/** 本片四条时间线：逻辑第一 / 第二行、AI 输入原文与站点机翻占位。 */
export interface PlaybackTimelines {
  first: readonly Readonly<Cue>[];
  second: readonly Readonly<Cue>[];
  source: readonly Readonly<Cue>[];
  placeholder: readonly Readonly<Cue>[];
}

export interface PlaybackRenderingInput {
  settings: ContentSettings;
  session: PlaybackSession;
  resolved: SubtitleResolution;
  timelines: PlaybackTimelines;
  timeMs: number;
  active: boolean;
  /** 播放速率只影响注音前瞻时长；缺省 1 倍速。 */
  rate?: number;
  translation: TranslationRenderProjection;
  annotation: JapaneseAnnotationScheduler;
  overlay: SubtitleOverlay;
  epoch: number;
}

type LogicalRow = "first" | "second";
/** 一条逻辑行的注音输入：时间线、当前显示子集与稳定轨道身份。 */
interface AnnotationLine {
  role: LogicalRow;
  timeline: readonly RenderCue[];
  visible: readonly RenderCue[];
  trackKey: string;
  language: string;
}

const JAPANESE = /^ja(?:-|$)/i;
/** 前瞻上界与倍速基准：与翻译调度同量级，避免一次准备整部影片。 */
const MAX_LEAD_MS = 120000;
const LEAD_PER_RATE_MS = 60000;

/** 注音只服务日语行；其他语言直接跳过，不产生行身份。 */
function isJapanese(language: string | null | undefined): language is string {
  return typeof language === "string" && JAPANESE.test(language);
}
/** 活动行与注音前瞻共用索引。乱序轨保留原渲染器的起点下界和停止顺序。 */
function visitWindow(timeline: readonly Cue[], timeMs: number, leadMs: number | null, visit: (index: number) => void) {
  if (!timeline.length) return;
  const bounds = timelineBounds(timeline, leadMs !== null);
  const floor = timeMs - bounds.maxDuration;
  // 时长和下界各有一次舍入。按操作数尺度放宽剪枝，再用实际端点判定闭区间。
  const scale = Math.max(Math.abs(timeMs), bounds.maxDuration, Number.MIN_VALUE / Number.EPSILON);
  const lowerStart = Number.isFinite(floor) ? floor - scale * (4 * Number.EPSILON) : floor;
  const from = startBound(timeline, lowerStart, false, bounds.starts);
  const lastStart = timeMs + (leadMs ?? 0);
  if (bounds.sorted && !bounds.monotoneEnds && Number.isFinite(timeMs)) {
    const to = startBound(timeline, lastStart, true);
    let index = firstEnding(timeline, bounds, from, to, timeMs, true);
    while (index >= 0) {
      visit(index);
      index = firstEnding(timeline, bounds, index + 1, to, timeMs, true);
    }
    return bounds;
  }
  for (let index = from; index < timeline.length; index++) {
    const cue = timeline[index]!;
    if (leadMs !== null && cue.endMs < timeMs) continue;
    if (cue.startMs > lastStart) break;
    if (leadMs !== null || cue.endMs >= timeMs) visit(index);
  }
  return bounds;
}

interface ActiveWindow {
  checkedAt: number;
  nextStart: number;
  earliestEnd: number;
  indices: readonly number[];
}

const activeWindows = new WeakMap<readonly Cue[], ActiveWindow>();

interface SourcePositions {
  ordered: boolean;
  indices: number[];
}

function firstActiveWindow(timeline: readonly Cue[], timeMs: number): ActiveWindow | undefined {
  const indices: number[] = [];
  const infinity = Infinity;
  let previousStart = -infinity;
  let nextStart = infinity;
  let earliestEnd = infinity;
  for (let i = 0, length = timeline.length; i < length; i++) {
    const cue = timeline[i]!;
    const start = cue.startMs;
    if (!(start >= previousStart && start < infinity)) return undefined;
    previousStart = start;
    if (start > timeMs) {
      if (nextStart === infinity) nextStart = start;
      continue;
    }
    const end = cue.endMs;
    if (!(end >= timeMs)) continue;
    if (end < earliestEnd) earliestEnd = end;
    indices.push(i);
  }
  return { checkedAt: timeMs, nextStart, earliestEnd, indices };
}

export function activeAt<T extends Cue>(timeline: readonly T[], timeMs: number, positions?: SourcePositions): T[] {
  if (!timeline.length) return [];
  // 保持调用方数组所在 realm。
  const active = timeline.slice(0, 0) as T[];
  const stable = isStableTimeline(timeline);
  let window = stable ? activeWindows.get(timeline) : undefined;
  const bounds = stable ? cachedTimelineBounds(timeline) : undefined;
  if (stable && !window && !bounds && Number.isFinite(timeMs)) {
    window = firstActiveWindow(timeline, timeMs);
    if (window) activeWindows.set(timeline, window);
  }
  if (window && timeMs >= window.checkedAt && timeMs < window.nextStart && timeMs <= window.earliestEnd) {
    if (positions) positions.ordered = true;
    for (const index of window.indices) {
      active.push(timeline[index]!);
      positions?.indices.push(index);
    }
    return active;
  }
  const indices: number[] | undefined = stable ? [] : undefined;
  let earliestEnd = Infinity;
  const visited = visitWindow(timeline, timeMs, null, (index) => {
    const cue = timeline[index]!;
    active.push(cue);
    if (indices) {
      indices.push(index);
      positions?.indices.push(index);
      if (cue.endMs < earliestEnd) earliestEnd = cue.endMs;
    }
  });
  if (indices && visited?.sorted && Number.isFinite(timeMs)) {
    if (positions) positions.ordered = true;
    const nextStart = timeline[startBound(timeline, timeMs, true)]?.startMs ?? Infinity;
    activeWindows.set(timeline, { checkedAt: timeMs, nextStart, earliestEnd, indices });
  }
  return active;
}

function lookahead(timeline: readonly RenderCue[], timeMs: number, rate: number) {
  const leadMs = Math.min(MAX_LEAD_MS, LEAD_PER_RATE_MS * Math.max(1, rate));
  const indices: number[] = [];
  const bounds = visitWindow(timeline, timeMs, leadMs, (index) => indices.push(index));
  return { indices, bounds };
}

interface KeyedLine {
  keyOf: (cue: RenderCue) => string | undefined;
  sourceIndexOf: (cue: RenderCue) => number | undefined;
}

/**
 * 行键只由轨道与 cue 序号决定，正文交给调度器指纹：同一 cue 重译不换行，正文变化即换缓存键重新准备。
 * 因此逐帧调用不会重复准备——行集合与正文不变时调度器看到的缓存键完全一致；隐藏或换轨由调用方先行拦截。
 */
function collectRows(
  lines: readonly AnnotationLine[],
  timeMs: number,
  rate: number,
  contextCount: number,
) {
  const rows: JapaneseAnnotationRowInput[] = [];
  const keyed = new Map<LogicalRow, KeyedLine>();
  for (const line of lines) {
    if (!line.trackKey || !isJapanese(line.language) || !line.timeline.length) continue;
    // 按对象与序号各存一份：原生行用对象身份，译文行用 sourceIndex（别名对象不共享引用）。
    const byObject = new Map<RenderCue, string>(),
      bySource = new Map<number, string>(),
      sourceByObject = new Map<RenderCue, number>();
    for (const index of lookahead(line.timeline, timeMs, rate).indices) {
      const cue = line.timeline[index]!;
      const sourceIndex = Number.isInteger(cue.sourceIndex) ? cue.sourceIndex! : index;
      // 键带逻辑行前缀：同一轨道同时占两行时也不会互相覆盖注音结果。
      const key = `${line.role}:${line.trackKey}:${sourceIndex}`;
      byObject.set(cue, key);
      bySource.set(sourceIndex, key);
      sourceByObject.set(cue, sourceIndex);
      rows.push({
        key,
        body: cue.text,
        active: line.visible.some(
          (entry) =>
            entry === cue ||
            (entry.startMs === cue.startMs && entry.endMs === cue.endMs && entry.text === cue.text),
        ),
        contextBefore: contextCount
          ? line.timeline.slice(Math.max(0, index - contextCount), index).map((entry) => entry.text)
          : [],
        contextAfter: contextCount
          ? line.timeline.slice(index + 1, index + 1 + contextCount).map((entry) => entry.text)
          : [],
      });
    }
    keyed.set(line.role, {
      keyOf: (cue) =>
        byObject.get(cue) ??
        (Number.isInteger(cue.sourceIndex) ? bySource.get(cue.sourceIndex!) : undefined),
      sourceIndexOf: (cue) =>
        sourceByObject.get(cue) ??
        (Number.isInteger(cue.sourceIndex) ? cue.sourceIndex! : undefined),
    });
  }
  return { rows, keyed };
}

/** 来源 cue → 首次索引时最后一次出现的序号。变更成员时由调用方交付新数组。 */
const sourceIndexCache = new WeakMap<readonly RenderCue[], Map<RenderCue, number>>();

function sourceIndexOf(timeline: readonly RenderCue[]): Map<RenderCue, number> {
  const cached = sourceIndexCache.get(timeline);
  if (cached) return cached;
  const index = new Map<RenderCue, number>();
  for (let position = 0; position < timeline.length; position++) index.set(timeline[position]!, position);
  sourceIndexCache.set(timeline, index);
  return index;
}

/** 已接受行投影缓存：按来源时间线身份保存逐序号正文与行对象，窗口移动时只增改进入窗口的条目。 */
interface AcceptedRow {
  sourceVersion: string;
  text: string;
  row: RenderCue | null;
}

const acceptedRowCache = new WeakMap<readonly RenderCue[], AcceptedRow[]>();

/**
 * 只读当前时间窗口（含前后语境）的已接受行；接受映射变化时按序号增量更新，
 * 不逐帧构建整部影片的 source-index 与 accepted 投影。
 */
function acceptedWindow(
  timeline: readonly RenderCue[],
  timeMs: number,
  rate: number,
  contextCount: number,
  translation: TranslationRenderProjection,
): RenderCue[] {
  const { indices: window, bounds } = lookahead(timeline, timeMs, rate);
  if (!window.length) return [];
  const from = Math.max(0, window[0]! - contextCount);
  const to = Math.min(timeline.length - 1, window[window.length - 1]! + contextCount);
  let cache = acceptedRowCache.get(timeline);
  if (!cache || cache.length !== timeline.length) {
    cache = new Array<AcceptedRow>(timeline.length);
    acceptedRowCache.set(timeline, cache);
  }
  const sourceVersion = translation.sourceVersion?.() ?? "";
  const rows = timeline.slice(0, 0) as RenderCue[];
  const entries = cache;
  function read(index: number): RenderCue | null {
    const text = translation.secondLine(index.toString());
    const cached = entries[index];
    if (cached && cached.sourceVersion === sourceVersion && cached.text === text) return cached.row;
    const cue = timeline[index]!;
    const row = text ? { startMs: cue.startMs, endMs: cue.endMs, text, sourceIndex: index } : null;
    entries[index] = { sourceVersion, text, row };
    return row;
  }
  function append(index: number): boolean {
    const row = read(index);
    if (row) rows.push(row);
    return row !== null;
  }
  // 只在已索引的精确整数域裁剪语境，其余输入按原序投影完整区间。
  const exact = bounds?.sorted && bounds.exactTimes && Number.isInteger(timeMs) && Math.abs(timeMs) <= EXACT_TIME_LIMIT;
  if (!exact) {
    for (let index = from; index <= to; index++) {
      const row = read(index);
      if (row) rows.push(row);
    }
    return rows;
  }
  // 在精确整数域，间隙中的行已经过期，只为两侧最近的注音行提供语境。
  function appendContext(start: number, end: number) {
    if (start >= end || !contextCount) return;
    let index = start;
    for (let count = 0; index < end && count < contextCount; index++) {
      if (append(index)) count++;
    }
    if (index === end) return;
    const tail: RenderCue[] = [];
    for (let last = end - 1; last >= index && tail.length < contextCount; last--) {
      const row = read(last);
      if (row) tail.push(row);
    }
    for (let last = tail.length - 1; last >= 0; last--) rows.push(tail[last]!);
  }
  let previous = from;
  for (const index of window) {
    appendContext(previous, index);
    append(index);
    previous = index + 1;
  }
  appendContext(previous, to + 1);
  return rows;
}

interface AnnotationIdentity {
  mediaId: string;
  epoch: number;
  firstKey: string;
  firstLanguage: string;
  secondKey: string;
  secondLanguage: string;
  aiKey: string;
  targetLanguage: string;
  identity: string;
}
const identities = new WeakMap<SubtitleResolution, AnnotationIdentity>();
const unkeyedCue = () => undefined;

export function renderPlayback(input: PlaybackRenderingInput): void {
  const { settings, session, resolved, timelines, timeMs, translation, annotation, overlay } = input;
  const { mediaId } = session;
  const { epoch } = input;
  const { firstTrack, secondTrack, aiSource, targetLanguage } = resolved;
  const firstKey = firstTrack?.key ?? "", firstLanguage = firstTrack?.language ?? "";
  const secondKey = secondTrack?.key ?? "", secondLanguage = secondTrack?.language ?? "";
  const aiKey = aiSource?.key ?? "";
  let previous = identities.get(resolved);
  if (!previous || previous.mediaId !== mediaId || previous.epoch !== epoch || previous.firstKey !== firstKey ||
      previous.firstLanguage !== firstLanguage || previous.secondKey !== secondKey || previous.secondLanguage !== secondLanguage ||
      previous.aiKey !== aiKey || previous.targetLanguage !== targetLanguage) {
    const identity = JSON.stringify([mediaId, epoch, firstKey, firstLanguage, secondKey, secondLanguage, aiKey, targetLanguage]);
    previous = { mediaId, epoch, firstKey, firstLanguage, secondKey, secondLanguage, aiKey, targetLanguage, identity };
    identities.set(resolved, previous);
  }
  const { identity } = previous;
  const contextCount =
    Number.isInteger(settings.aiContextCount) && settings.aiContextCount > 0
      ? Math.min(4, settings.aiContextCount)
      : 0;
  // 隐藏 / 停用只收起注音并重画空白：不切源轨、不清缓存、不重派 AI、不发注音请求。
  // 身份与语境计数保持原值，恢复可见时命中调度器会话缓存而不是重新准备。
  if (!input.active || !session.subtitlesVisible) {
    annotation.update({
      enabled: false,
      visible: false,
      identity,
      contextKey: session.contextKey,
      contextCount,
      rows: [],
    });
    overlay.render();
    return;
  }

  const ai = resolved.second.source.kind === "ai";

  const sharedSource = ai && timelines.first === timelines.source;
  const sourcePositions: SourcePositions = { ordered: false, indices: [] };
  const first = activeAt(timelines.first, timeMs, sharedSource ? sourcePositions : undefined);
  let second: RenderCue[];
  let accepted: RenderCue[] = [];
  let pending = false;
  let translationByCue: Map<RenderCue, CueRequestRef> | undefined;
  if (ai) {
    const sourceActive = sharedSource ? first : activeAt(timelines.source, timeMs, sourcePositions);
    // 乱序渲染可能提前停止，重复对象仍使用整轨最后一次出现的序号。
    let sourceIndex: Map<RenderCue, number> | undefined;
    if (!sourcePositions.ordered) {
      sourceIndex = sourceIndexOf(timelines.source);
    } else if (sourceActive.length > 1) {
      sourceIndex = new Map();
      for (let i = 0; i < sourceActive.length; i++) sourceIndex.set(sourceActive[i]!, sourcePositions.indices[i]!);
    }
    const indexAt = (cue: RenderCue, i: number) => sourceIndex ? sourceIndex.get(cue) : sourcePositions.indices[i];
    // 第二行只读渲染投影；站点机翻占位永远没有块请求来源。
    for (let i = 0; i < sourceActive.length; i++) {
      const cue = sourceActive[i]!;
      const index = indexAt(cue, i);
      if (index === undefined) continue;
      const text = translation.secondLine(String(index));
      if (!text) continue;
      const row: RenderCue = { startMs: cue.startMs, endMs: cue.endMs, text, sourceIndex: index };
      accepted.push(row);
    }
    for (const cue of accepted) {
      const request = translation.request(String(cue.sourceIndex));
      if (request) (translationByCue ??= new Map()).set(cue, request);
    }
    // 站点机翻只作为在途占位；失败 cue 的第二行必须留空，不回退原文或站点机翻。
    const fallback = activeAt(timelines.placeholder, timeMs).filter(
      (cue) => !accepted.some((entry) => entry.startMs < cue.endMs && cue.startMs < entry.endMs)
        && !sourceActive.some((source, i) => source.startMs < cue.endMs && cue.startMs < source.endMs
          && translation.isFailed(String(indexAt(source, i) ?? ""))),
    );
    second = fallback.length || accepted.length > 1
      ? [...accepted, ...fallback].sort((left, right) => left.startMs - right.startMs || left.endMs - right.endMs)
      : accepted;
    // 只有仍在途的 cue 才算等待；失败与冷却都不留下永久占位。
    pending = sourceActive.some((cue, i) => translation.isPending(String(indexAt(cue, i) ?? "")));
  } else {
    second = activeAt(timelines.second, timeMs);
  }
  // 纯译文只在第二行确为 AI 时藏掉源行；原生第二行时源行是唯一对照，不能拿源冒充译文。
  const hideFirst = session.translationOnly && ai;
  if (hideFirst) first.length = 0;
  const singleLine = hideFirst || resolved.second.source.kind === "none";
  const aiRole = session.firstSubtitleOnTop ? "secondary" : "primary";
  const visible = typeof document === "undefined" || document.hidden !== true;
  if (!settings.aiJapaneseRuby) {
    annotation.update({ enabled: settings.aiJapaneseRuby, visible, identity, contextKey: session.contextKey, contextCount, rows: [] });
    const firstRows = annotation.decorate(first, unkeyedCue).slice();
    const secondRows = annotation.decorate(second, unkeyedCue);
    const byCue = translationByCue;
    const output = byCue
      ? secondRows.map((cue, i) => withRequest(cue, byCue.get(second[i]!) ?? null))
      : secondRows.slice();
    overlay.render({ primaryCues: session.firstSubtitleOnTop ? firstRows : output,
      secondaryCues: session.firstSubtitleOnTop ? output : firstRows, pending: pending ? { [aiRole]: true } : {}, singleLine });
    if (visible && translation?.observeDisplayed) for (const cue of accepted) translation.observeDisplayed(String(cue.sourceIndex));
    return;
  }

  // 注音行跟随实际显示的逻辑行：源行独立准备，目标行只注音已接受译文。
  const rate = typeof input.rate === "number" && Number.isFinite(input.rate) && input.rate > 0 ? input.rate : 1;
  const lines: AnnotationLine[] = [];
  if (!hideFirst && firstTrack) {
    lines.push({ role: "first", timeline: timelines.first, visible: first, trackKey: firstKey, language: firstLanguage });
  }
  if (ai && aiSource && isJapanese(resolved.aiTargetLanguage)) {
    lines.push({ role: "second", timeline: acceptedWindow(timelines.source, timeMs, rate, contextCount, translation),
      visible: accepted, trackKey: `${aiKey}>${resolved.aiTargetLanguage}`, language: resolved.aiTargetLanguage });
  } else if (!ai && secondTrack) {
    lines.push({ role: "second", timeline: timelines.second, visible: second, trackKey: secondKey, language: secondLanguage });
  }
  const { rows, keyed } = collectRows(lines, timeMs, rate, contextCount);
  annotation.update({
    enabled: true,
    visible,
    identity,
    contextKey: session.contextKey,
    contextCount,
    rows,
  });

  const firstKeys = keyed.get("first"),
    secondKeys = keyed.get("second");
  const firstCues = annotation.decorate(first, (cue) => firstKeys?.keyOf(cue));
  const secondCues = annotation.decorate(second, (cue) => secondKeys?.keyOf(cue));
  const firstRequested = firstCues.map((cue, index) => {
    const key = firstKeys?.keyOf(first[index]!);
    return withRequest(cue, key === undefined ? null : annotation.requestFor(key));
  });
  // AI 源与第一行同轨时，只为当前显示的第一行建 sourceIndex → 注音请求；不逐帧扫整部时间线。
  const firstAnnotationBySource = new Map<number, CueRequestRef>();
  if (ai && resolved.firstTrack && resolved.aiSource?.key === resolved.firstTrack.key) {
    for (const cue of first) {
      const key = firstKeys?.keyOf(cue);
      const sourceIndex = firstKeys?.sourceIndexOf(cue);
      if (key === undefined || sourceIndex === undefined) continue;
      const request = annotation.requestFor(key);
      if (request) firstAnnotationBySource.set(sourceIndex, request);
    }
  }
  const secondRequested = secondCues.map((cue, index) => {
    const source = second[index]!;
    const key = secondKeys?.keyOf(source);
    const ownAnnotation = key === undefined ? null : annotation.requestFor(key);
    const sourceAnnotation = ai && Number.isInteger(source.sourceIndex)
      ? firstAnnotationBySource.get(source.sourceIndex!) ?? null : null;
    const translationRequest = translationByCue?.get(source) ?? null;
    // 译文自身有 ruby 时优先它；只有没有自己的注音请求才回落到同源原文。
    return withRequest(cue, combineRequests(translationRequest, ownAnnotation ?? sourceAnnotation));
  });
  // AI 占据逻辑第二行，换位后等待占位必须跟着走。
  overlay.render({
    primaryCues: session.firstSubtitleOnTop ? firstRequested : secondRequested,
    secondaryCues: session.firstSubtitleOnTop ? secondRequested : firstRequested,
    pending: pending ? { [aiRole]: true } : {},
    singleLine,
  });
  if (visible && translation?.observeDisplayed) for (const cue of accepted) translation.observeDisplayed(String(cue.sourceIndex));
}

function withRequest(cue: RenderCue, request: CueRequestRef | null): RenderCue {
  return request ? { ...cue, request } : cue;
}

function combineRequests(translation: CueRequestRef | null, annotation: CueRequestRef | null): CueRequestRef | null {
  if (translation) return annotation ? { ...translation, related: annotation } : translation;
  return annotation;
}
