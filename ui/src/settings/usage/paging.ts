import type { DiagnosticCluster, DiagnosticCursor, DiagnosticCounts, DiagnosticsFilter } from "../../../../extension/src/diagnosticsTypes";
export type { DiagnosticCursor } from "../../../../extension/src/diagnosticsTypes";
export interface Summary { id: number | string; [field: string]: unknown }
export type Counts = { [Key in keyof DiagnosticCounts]: number | null };

export interface QueryResult {
  ok?: boolean;
  error?: string;
  errorCode?: string;
  generation?: number;
  version?: number;
  records?: Summary[];
  nextCursor?: DiagnosticCursor | null;
  total?: number;
  counts?: Counts;
  matchingCounts?: Counts;
  clusters?: DiagnosticCluster[];
  preferenceKnown?: boolean;
  storageError?: { reason?: string } | null;
  nextExpiryAt?: number | null;
  matched?: Summary[];
  removedIds?: number[];
  [field: string]: unknown;
}

export interface ListState {
  summaries: Summary[];
  /** 下一页游标：null 表示没有更多 */
  cursor: DiagnosticCursor | null;
  /** 已加载超过首页；刷新时按此前阅读条数重新取页。 */
  hasLoadedPages: boolean;
  generation: number | null;
  version: number;
  total: number | null;
  counts: Counts;
  matchingCounts: Counts;
  clusters: DiagnosticCluster[];
}

export const PAGE_SIZE = 100;

export function initialListState(): ListState {
  return {
    summaries: [], cursor: null, hasLoadedPages: false, generation: null, version: -1, total: null,
    counts: { all: null, normal: null, abnormal: null, pending: null },
    matchingCounts: { all: null, normal: null, abnormal: null, pending: null },
    clusters: [],
  };
}

/** 过滤/搜索提交时重置分页，保留 generation 以识别外部清空。 */
export function resetPaging(state: ListState): ListState {
  return { ...state, summaries: [], cursor: null, hasLoadedPages: false, total: null };
}


export type QueryOutcome =
  | { kind: "ok"; state: ListState; generationChanged: boolean }
  | { kind: "error" | "stale"; state: ListState };

/** 刷新回包包含完整重取范围；带游标的回包禁止拼入另一版本。 */
export function applyQueryOutcome(state: ListState, result: QueryResult | null | undefined, nextPage: boolean): QueryOutcome {
  if (result?.errorCode === "stale_cursor" || (result?.ok && nextPage &&
      (result.generation !== state.generation || result.version !== state.version))) {
    return { kind: "stale", state: resetPaging(state) };
  }
  if (!result?.ok) return { kind: "error", state };
  const records = result.records ?? [];
  const generation = result.generation ?? null;
  const generationChanged = state.generation !== null && state.generation !== generation;
  const combined = nextPage ? [...state.summaries, ...records] : records;
  const indexes = new Map<string, number>();
  let unique: Summary[] | null = null;
  for (const record of combined) {
    const id = String(record.id);
    const index = indexes.get(id);
    if (index === undefined) {
      indexes.set(id, indexes.size);
      unique?.push(record);
    } else {
      unique ??= combined.slice(0, indexes.size);
      unique[index] = record;
    }
  }
  const summaries = unique ?? combined;
  return { kind: "ok", generationChanged, state: {
    summaries, cursor: result.nextCursor ?? null, hasLoadedPages: nextPage || records.length > PAGE_SIZE,
    generation, version: result.version ?? state.version, total: result.total ?? null,
    counts: result.counts ?? state.counts, matchingCounts: result.matchingCounts ?? state.matchingCounts,
    clusters: Array.isArray(result.clusters) ? result.clusters : state.clusters,
  } };
}

/** 轻量回包可更新计数，但不得将新请求插入阅读范围。旧游标保留，由显式加载动作重建范围。 */
export function applySummaryOutcome(state: ListState, result: QueryResult): ListState {
  if (!result.ok || typeof result.generation !== "number" || typeof result.version !== "number" ||
      result.version < state.version || (state.generation !== null && result.generation < state.generation)) return state;
  const generationChanged = state.generation !== null && state.generation !== result.generation;
  const byId = new Map((result.matched ?? []).map(row => [String(row.id), row]));
  const removed = new Set((result.removedIds ?? []).map(String));
  return { ...state, generation: result.generation, version: result.version,
    summaries: generationChanged ? [] : state.summaries
      .filter(row => !removed.has(String(row.id)))
      .map(row => byId.get(String(row.id)) ?? row),
    cursor: generationChanged ? null : state.cursor, total: result.total ?? state.total,
    counts: result.counts ?? state.counts, matchingCounts: result.matchingCounts ?? state.matchingCounts,
    clusters: Array.isArray(result.clusters) ? result.clusters : state.clusters };
}

export function canLoadMore(state: ListState): boolean {
  return state.cursor !== null;
}

export interface ScopeSummary { total: number | null; loaded: number }

/**
 * 列表上方的「N 条匹配 · M 已加载」：total 是当前分类+已提交搜索的真实匹配数，
 * loaded 是已进入阅读范围的条数；未知总数返回 null，调用方不得当成 0。
 */
export function scopeSummary(state: ListState, filter: DiagnosticsFilter, search: string): ScopeSummary {
  const loadedIds = new Set<string>();
  for (const record of state.summaries) loadedIds.add(String(record.id));
  return { total: scopeCount(state, filter, search), loaded: loadedIds.size };
}

/**
 * 当前分类 + 已提交搜索的真实匹配数（不是已加载条数）。
 * 无搜索时用全库分类计数；有搜索时用后台给出的搜索下各类计数；未知返回 null，调用方不得当成 0 或成功。
 */
export function scopeCount(state: ListState, filter: DiagnosticsFilter, search: string): number | null {
  const term = search.trim().toLowerCase();
  return term ? state.matchingCounts[filter] : state.counts[filter];
}
