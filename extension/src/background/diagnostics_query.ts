import { DIAGNOSTIC_REASONS, type DiagnosticCluster, type DiagnosticFailureClassification, type DiagnosticSummary, type DiagnosticState, type DiagnosticsFilter,
  type DiagnosticCounts, type DiagnosticCursor } from "../diagnosticsTypes";

export interface DiagnosticDelta {
  generation: number;
  version: number;
  upserts: DiagnosticSummary[];
  removed: number[];
  clear: boolean;
}
interface Projection {
  id: number;
  at: number;
  state: DiagnosticState;
  text: string;
  reason: string | null;
  classification: DiagnosticFailureClassification | null;
  stage: string | null;
  failureCategory: DiagnosticSummary["failureCategory"];
  siteId: string | null;
  providerName: string | null;
}
const STATE_ALIASES: Record<DiagnosticState, string> = { pending: "进行中", normal: "正常", abnormal: "异常" };
const TASK_ALIASES: Record<string, string | undefined> = { translation: "翻译", annotation: "日语注音", connectivity: "连通性" };
const CATEGORY_ALIASES: Record<string, string | undefined> = { request: "请求失败", format: "格式失败", untranslated: "漏译" };
const CLASSIFICATION_ALIASES: Record<DiagnosticFailureClassification, string> = {
  user_action: "需介入",
  rate_limit: "限流",
  transient: "自动恢复",
};
const ERROR_CODES: Record<string, true | undefined> = { invalid_response: true, invalid_annotation: true, unavailable: true,
  configuration: true, context_changed: true, quota: true, rate_limit: true, authentication: true };
const SAFE_STAGE_RE = /^[a-z0-9_.-]{1,48}$/i;
const RECENT_CLUSTER_MS = 7 * 24 * 60 * 60 * 1000;
const scalar = (value: unknown): string => typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value) : "";
const code = (value: unknown): string => typeof value === "string" &&
  (Object.hasOwn(DIAGNOSTIC_REASONS, value) || Object.hasOwn(ERROR_CODES, value)) ? value : "";
const iso = (value: unknown): string => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 8.64e15 ? new Date(value).toISOString() : "";
const counts = (): DiagnosticCounts => ({ all: 0, normal: 0, abnormal: 0, pending: 0 });
const order = (a: Projection, b: Projection): number => b.at - a.at || b.id - a.id;
export const normalizeSearch = (value: unknown): string => typeof value === "string" ? value.trim().toLowerCase() : "";

function project(row: DiagnosticSummary): Projection {
  const failure = row.failure && typeof row.failure === "object" ? row.failure as Record<string, unknown> : {};
  const state = row.state === "normal" && (row.errorCode || row.error || row.failure) ? "abnormal" : row.state;
  const safeReason = code(failure.reason) || code(row.error) || code(failure.errorCode) || code(row.errorCode) || null;
  const stageRaw = typeof row.stage === "string" ? row.stage : typeof failure.stage === "string" ? failure.stage : null;
  const stage = stageRaw && SAFE_STAGE_RE.test(stageRaw) ? stageRaw : null;
  const classification: DiagnosticFailureClassification | null =
    row.classification === "user_action" || row.classification === "rate_limit" || row.classification === "transient"
      ? row.classification : null;
  return {
    id: Number(row.id),
    at: Number(row.at),
    state,
    reason: safeReason,
    classification,
    stage,
    failureCategory: row.failureCategory ?? null,
    siteId: typeof row.siteId === "string" ? row.siteId : null,
    providerName: typeof row.providerName === "string" ? row.providerName : null,
    text: [row.id, row.at, iso(row.at), row.completedAt, iso(row.completedAt),
      row.task, TASK_ALIASES[row.task ?? ""], row.providerId, row.providerName, row.model, row.url, row.method,
      state, STATE_ALIASES[state], row.httpStatus, row.durationMs, code(row.error), code(row.errorCode), code(failure.reason), code(failure.errorCode),
      row.failureCategory, CATEGORY_ALIASES[row.failureCategory ?? ""], row.retryReason,
      stage, classification, classification ? CLASSIFICATION_ALIASES[classification] : "",
      row.siteId, row.mediaId, row.sourceLanguage, row.targetLanguage, row.batchId, row.attempt, row.split].map(scalar).join(" ").toLowerCase(),
  };
}
function grams(text: string, width?: number): Set<string> {
  const points = Array.from(text), result = new Set<string>();
  for (let n = width ?? 1; n <= (width ?? 3); n++) {
    for (let i = 0; i + n <= points.length; i++) result.add(points.slice(i, i + n).join(""));
  }
  return result;
}

export class DiagnosticIndex {
  private readonly rows = new Map<number, Projection>();
  private readonly buckets = new Map<string, Set<number>>();
  private readonly states: Record<DiagnosticState, Set<number>> = { normal: new Set(), abnormal: new Set(), pending: new Set() };
  private readonly sorted: Projection[] = [];
  constructor(public generation: number, public version: number, rows: DiagnosticSummary[]) {
    for (const row of rows) this.put(row);
  }
  private remove(id: number): void {
    const row = this.rows.get(id);
    if (!row) return;
    for (const gram of grams(row.text)) {
      const bucket = this.buckets.get(gram);
      bucket?.delete(id);
      if (!bucket?.size) this.buckets.delete(gram);
    }
    this.states[row.state].delete(id);
    this.rows.delete(id);
    this.sorted.splice(this.sorted.indexOf(row), 1);
  }
  private put(summary: DiagnosticSummary): void {
    const row = project(summary);
    this.remove(row.id);
    this.rows.set(row.id, row);
    this.states[row.state].add(row.id);
    let low = 0, high = this.sorted.length;
    while (low < high) { const mid = (low + high) >>> 1; if (order(this.sorted[mid], row) < 0) low = mid + 1; else high = mid; }
    this.sorted.splice(low, 0, row);
    for (const gram of grams(row.text)) {
      let bucket = this.buckets.get(gram);
      if (!bucket) { bucket = new Set(); this.buckets.set(gram, bucket); }
      bucket.add(row.id);
    }
  }
  apply(delta: DiagnosticDelta): boolean {
    if (delta.version <= this.version) return true;
    if (delta.version !== this.version + 1 || (!delta.clear && delta.generation !== this.generation)) return false;
    if (delta.clear) { this.rows.clear(); this.buckets.clear(); this.sorted.length = 0; for (const set of Object.values(this.states)) set.clear(); }
    for (const id of delta.removed) this.remove(id);
    for (const row of delta.upserts) this.put(row);
    this.generation = delta.generation; this.version = delta.version;
    return true;
  }
  query(filter: DiagnosticsFilter, search: string, limit: number, cursor: DiagnosticCursor | null = null, now = Date.now()) {
    const term = normalizeSearch(search);
    const matchingCounts = counts();
    let candidate: ReadonlySet<number> | undefined;
    if (term) {
      const keys = grams(term, Math.min(3, Array.from(term).length));
      for (const key of keys) {
        const bucket = this.buckets.get(key);
        if (!bucket) { candidate = new Set(); break; }
        if (!candidate || bucket.size < candidate.size) candidate = bucket;
      }
    }
    const matched = new Set<number>();
    for (const id of candidate ?? this.rows.keys()) {
      const row = this.rows.get(id)!;
      if (term && !row.text.includes(term)) continue;
      matchingCounts.all++; matchingCounts[row.state]++;
      if (filter === "all" || row.state === filter) matched.add(id);
    }
    const ids: number[] = [];
    for (const row of this.sorted) {
      if (!matched.has(row.id) || (cursor && (row.at > cursor.beforeAt || (row.at === cursor.beforeAt && row.id >= cursor.beforeId)))) continue;
      ids.push(row.id);
      if (ids.length > limit) break;
    }
    const hasMore = ids.length > limit;
    if (hasMore) ids.pop();
    const last = this.rows.get(ids.at(-1) ?? -1);
    const nextCursor: DiagnosticCursor | null = hasMore && last ? { generation: this.generation, version: this.version,
      filter, search: term, limit, beforeAt: last.at, beforeId: last.id } : null;
    const clusterCutoff = now - RECENT_CLUSTER_MS;
    const clusterMap = new Map<string, {
      reason: string | null;
      classification: DiagnosticFailureClassification | null;
      stageCounts: Map<string, number>;
      count: number;
      latest: Projection;
      queryTerm: string;
    }>();
    for (const id of this.states.abnormal) {
      const row = this.rows.get(id);
      if (!row || !Number.isFinite(row.at) || row.at < clusterCutoff) continue;
      const token = row.reason ?? row.failureCategory ?? "unknown";
      const key = `${row.classification ?? "none"}:${token}`;
      let entry = clusterMap.get(key);
      if (!entry) {
        const queryTerm = row.reason ?? row.failureCategory ?? row.classification ?? "";
        entry = { reason: row.reason ?? row.failureCategory, classification: row.classification, stageCounts: new Map(),
          count: 0, latest: row, queryTerm };
        clusterMap.set(key, entry);
      }
      entry.count++;
      if (order(row, entry.latest) < 0) entry.latest = row;
      if (row.stage) entry.stageCounts.set(row.stage, (entry.stageCounts.get(row.stage) ?? 0) + 1);
    }
    const clusters: DiagnosticCluster[] = [...clusterMap.entries()]
      .map(([key, entry]) => {
        let topStage: string | null = null;
        let topStageCount = 0;
        for (const [stageName, count] of entry.stageCounts) {
          if (count > topStageCount) { topStage = stageName; topStageCount = count; }
        }
        return { key, reason: entry.reason, classification: entry.classification, stage: topStage, count: entry.count,
          latestAt: entry.latest.at, latestSiteId: entry.latest.siteId, latestProviderName: entry.latest.providerName,
          latestRecordId: entry.latest.id, queryTerm: entry.queryTerm };
      })
      .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
      .slice(0, 6);
    return { ids, total: matched.size, counts: { all: this.rows.size, normal: this.states.normal.size,
      abnormal: this.states.abnormal.size, pending: this.states.pending.size }, matchingCounts, nextCursor, clusters };
  }
}
