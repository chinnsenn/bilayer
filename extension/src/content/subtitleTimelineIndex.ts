/*
 * [INPUT]: 加载器交付的 cue 和调度器的结束时间访问器。
 * [OUTPUT]: 提供不可变播放快照、时间线边界和按原序号定位的区间搜索。
 * [POS]: content 字幕渲染、首句等待及预取的时间索引。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import type { Cue } from "../runtimeTypes";

const END_BLOCK_SIZE = 32;
// 任意两个端点的差，以及查询时刻再减时长，都在安全整数范围。
export const EXACT_TIME_LIMIT = 2 ** 51;
const stableTimelines = new WeakSet<readonly Cue[]>();

/** 播放层拥有快照，站点与下载缓存保留自己的可变数组。重复 cue 仍共享同一个对象。 */
export function snapshotTimeline(timeline: readonly Cue[]): readonly Readonly<Cue>[] {
  const copies = new Map<Cue, Readonly<Cue>>();
  // map 生成新数组，同时保留 adapter 数组所属的 realm。
  const snapshot = Object.freeze(timeline.map((cue) => {
    let copy = copies.get(cue);
    if (!copy) {
      copy = Object.freeze({ ...cue });
      copies.set(cue, copy);
    }
    return copy;
  }));
  stableTimelines.add(snapshot);
  return snapshot;
}

export function isStableTimeline(timeline: readonly Cue[]): boolean {
  return stableTimelines.has(timeline);
}

/** 每个叶节点保存一组 cue 的最晚结束时刻。按原序号搜索，不重排 cue。 */
export class CueEndIndex {
  private readonly leafCount: number;
  private readonly maxima: Float64Array;
  private readonly minima?: Float64Array;

  constructor(length: number, private readonly endAt: (index: number) => number,
    private readonly startAt?: (index: number) => number) {
    this.leafCount = 2 ** Math.ceil(Math.log2(Math.max(1, Math.ceil(length / END_BLOCK_SIZE))));
    this.maxima = new Float64Array(this.leafCount * 2).fill(-Infinity);
    const minima = this.minima = startAt ? new Float64Array(this.leafCount * 2).fill(Infinity) : undefined;
    for (let from = 0, leaf = this.leafCount; from < length; from += END_BLOCK_SIZE, leaf++) {
      const to = Math.min(length, from + END_BLOCK_SIZE);
      let max = -Infinity;
      let min = Infinity;
      for (let i = from; i < to; i++) {
        const end = endAt(i);
        if (end > max) max = end;
        if (startAt) {
          const start = startAt(i);
          if (start < min) min = start;
        }
      }
      this.maxima[leaf] = max;
      if (minima) minima[leaf] = min;
    }
    for (let node = this.leafCount - 1; node > 0; node--) {
      this.maxima[node] = Math.max(this.maxima[node * 2]!, this.maxima[node * 2 + 1]!);
      if (minima) minima[node] = Math.min(minima[node * 2]!, minima[node * 2 + 1]!);
    }
  }

  hasEndAfter(time: number): boolean {
    return this.maxima[1]! > time;
  }

  first(from: number, to: number, time: number, inclusive = false): number {
    if (from >= to) return -1;
    return this.search(1, 0, this.leafCount * END_BLOCK_SIZE, from, to, time, inclusive);
  }

  private search(node: number, start: number, end: number, from: number, to: number,
    time: number, inclusive: boolean): number {
    const max = this.maxima[node]!;
    if (end <= from || to <= start || !(max > time || (inclusive && max === time)) ||
      (this.minima && this.minima[node]! > time)) return -1;
    if (node >= this.leafCount) {
      const last = Math.min(end, to);
      for (let i = Math.max(start, from); i < last; i++) {
        const candidate = this.endAt(i);
        if ((candidate > time || (inclusive && candidate === time)) && (!this.startAt || this.startAt(i) <= time)) return i;
      }
      return -1;
    }
    const mid = (start + end) >>> 1;
    const left = this.search(node * 2, start, mid, from, to, time, inclusive);
    return left >= 0 ? left : this.search(node * 2 + 1, mid, end, from, to, time, inclusive);
  }
}

interface TimelineBounds {
  stable: boolean;
  sorted: boolean;
  monotoneEnds: boolean;
  exactTimes: boolean;
  maxDuration: number;
  starts?: readonly number[];
  remainingScan: number;
  ends?: CueEndIndex;
  intervals?: CueEndIndex;
  lastExclusive?: { time: number; index: number };
}

const boundsByTimeline = new WeakMap<readonly Cue[], TimelineBounds>();
// 可变轨的活动与前瞻基线各自在首次查询时固定起点和最大时长。
const mutableActiveBounds = new WeakMap<readonly Cue[], TimelineBounds>();
const mutableLookaheadBounds = new WeakMap<readonly Cue[], TimelineBounds>();

export function cachedTimelineBounds(timeline: readonly Cue[]): TimelineBounds | undefined {
  return boundsByTimeline.get(timeline);
}

export function timelineBounds(timeline: readonly Cue[], lookahead = false): TimelineBounds {
  const stable = isStableTimeline(timeline);
  const cache = stable ? boundsByTimeline : lookahead ? mutableLookaheadBounds : mutableActiveBounds;
  let bounds = cache.get(timeline);
  if (bounds) return bounds;
  const length = timeline.length;
  if (!stable) {
    const starts = new Array<number>(length);
    let maxDuration = 0;
    for (let i = 0; i < length; i++) {
      const cue = timeline[i]!;
      starts[i] = cue.startMs;
      const duration = cue.endMs - cue.startMs;
      if (duration > maxDuration) maxDuration = duration;
    }
    bounds = { stable, starts, maxDuration, sorted: false, monotoneEnds: false, exactTimes: false, remainingScan: 0 };
    cache.set(timeline, bounds);
    return bounds;
  }
  let sorted = true;
  let monotoneEnds = true;
  let exactTimes = true;
  const infinity = Infinity;
  let previousStart = -infinity;
  let previousEnd = -infinity;
  let maxDuration = 0;
  for (let i = 0; i < length; i++) {
    const { startMs, endMs } = timeline[i]!;
    const duration = endMs - startMs;
    if (!(startMs >= previousStart && duration > -infinity && duration < infinity)) sorted = false;
    if (endMs < previousEnd) monotoneEnds = false;
    exactTimes &&= sorted && startMs >= -EXACT_TIME_LIMIT && startMs <= EXACT_TIME_LIMIT && startMs % 1 === 0 &&
      endMs >= -EXACT_TIME_LIMIT && endMs <= EXACT_TIME_LIMIT && endMs % 1 === 0;
    previousStart = startMs;
    previousEnd = endMs;
    if (duration > maxDuration) maxDuration = duration;
  }
  bounds = { stable, sorted, monotoneEnds, exactTimes, maxDuration, remainingScan: timeline.length };
  cache.set(timeline, bounds);
  return bounds;
}

export function startBound(timeline: readonly Cue[], time: number, afterEqual = false, starts?: readonly number[]): number {
  let low = 0;
  let high = starts?.length ?? timeline.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const start = starts ? starts[mid]! : timeline[mid]!.startMs;
    if (start < time || (afterEqual && start === time)) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function firstEnding(timeline: readonly Cue[], bounds: TimelineBounds, from: number, to: number,
  time: number, inclusive: boolean): number {
  if (bounds.stable && to - from > END_BLOCK_SIZE && bounds.remainingScan <= 0) {
    bounds.ends ??= new CueEndIndex(timeline.length, (index) => timeline[index]!.endMs);
    return bounds.ends.first(from, to, time, inclusive);
  }
  let i = from;
  for (; i < to; i++) {
    const end = timeline[i]!.endMs;
    if (end > time || (inclusive && end === time)) break;
  }
  // 只有累计遍历整轨后才支付建树成本；一次渲染或短窗口仍直接读取。
  if (bounds.stable && to - from > END_BLOCK_SIZE) bounds.remainingScan -= Math.min(i + 1, to) - from;
  return i < to ? i : -1;
}

/** 首句等待与占位共用搜索，但各自保留原有的区间端点约定。 */
export function firstCueAt(timeline: readonly Cue[], time: number, inclusive: boolean): number {
  if (timeline.length <= END_BLOCK_SIZE || !isStableTimeline(timeline)) {
    for (let i = 0; i < timeline.length; i++) {
      const cue = timeline[i]!;
      if (cue.startMs <= time && (cue.endMs > time || (inclusive && cue.endMs === time))) return i;
    }
    return -1;
  }
  if (Number.isNaN(time)) return -1;
  const bounds = timelineBounds(timeline);
  if (bounds.sorted) {
    const previous = bounds.lastExclusive;
    if (!inclusive && previous && time >= previous.time && timeline[previous.index]!.endMs > time) return previous.index;
    if (!bounds.monotoneEnds) return firstEnding(timeline, bounds, 0, startBound(timeline, time, true), time, inclusive);
    let low = 0;
    let high = timeline.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const end = timeline[mid]!.endMs;
      if (end < time || (!inclusive && end === time)) low = mid + 1;
      else high = mid;
    }
    if (low >= timeline.length || timeline[low]!.startMs > time) return -1;
    if (!inclusive) bounds.lastExclusive = { time, index: low };
    return low;
  }
  bounds.intervals ??= new CueEndIndex(timeline.length, (i) => timeline[i]!.endMs, (i) => timeline[i]!.startMs);
  return bounds.intervals.first(0, timeline.length, time, inclusive);
}
