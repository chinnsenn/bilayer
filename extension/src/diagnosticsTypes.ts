/**
 * [INPUT]: 翻译块、注音与后台诊断的安全元数据和按需句详情。
 * [OUTPUT]: 共享诊断、术语软检查、摘要与显式脱敏导出合同。
 * [POS]: 播放器、后台与设置页之间的诊断数据边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { MAX_BLOCK_ITEMS, TRANSLATION_MAX_IN_FLIGHT } from "./translationBlockLimits";

/** 仅用于已接受句事件及授权原始详情；不得进入默认摘要或脱敏导出。 */
export interface GlossaryMismatch { id: string; entityId: string; source: string; target: string }
/** 诊断任务类型；与后台摘要、注音派发和抽屉定位共用同一组值。 */
export type DiagnosticTask = "translation" | "annotation";
/** 可交给设置抽屉定位的单条记录；只有编号、generation 与任务，不含报文。 */
export interface DiagnosticRecordRef {
  id: number;
  generation: number;
  task: DiagnosticTask;
}
/** 抽屉授权内的一次性定位；token 只用于防止重复应用同一次请求。 */
export interface DiagnosticDrawerSelection {
  token: string;
  primary: DiagnosticRecordRef;
  related?: DiagnosticRecordRef;
  /** 播放器右键“查看本句请求”携带的非秘密 cue 编号，供详情页高亮定位。 */
  cueId?: string;
}
export interface DiagnosticContext {
  batchId: string;
  attempt: number;
  split: boolean;
  retryReason: "format" | "untranslated" | null;
  siteId: string | null;
  mediaId: string | null;
  subtitleRange: { firstIndex: number; lastIndex: number; startMs: number; endMs: number } | null;
}
export interface DiagnosticPayloadPart {
  [key: string]: unknown;
  url?: unknown;
  method?: unknown;
  status?: unknown;
}
export interface DiagnosticRecord {
  id?: IDBValidKey;
  generation?: number;
  at?: unknown;
  completedAt?: unknown;
  request?: DiagnosticPayloadPart | null;
  response?: DiagnosticPayloadPart | null;
  httpStatus?: unknown;
  model?: unknown;
  task?: unknown;
  validated?: unknown;
  error?: unknown;
  errorCode?: unknown;
  failure?: unknown;
  providerId?: string | null;
  providerName?: string | null;
  siteId?: string | null;
  mediaId?: string | null;
  sourceLanguage?: string | null;
  targetLanguage?: string | null;
  subtitleRange?: DiagnosticContext["subtitleRange"];
  batchId?: string | null;
  attempt?: number | null;
  split?: boolean | null;
  retryReason?: DiagnosticContext["retryReason"];
  failureCategory?: DiagnosticSummary["failureCategory"];
  stage?: string | null;
  classification?: DiagnosticFailureClassification | null;
  acceptedCount?: number | null;
  expectedCount?: number | null;
  firstLineMs?: number | null;
  repairAttempts?: number | null;
  normalizedDropped?: number | null;
  glossaryMismatchCount?: number | null;
  plotContextChars?: number;
  /** 只保留生成的 cue 编号，名称只在授权原始详情中出现。 */
  glossaryMismatchCueIds?: readonly string[];
  /** 仅使用生成的 cue 编号；不得附带正文。 */
  cueIds?: readonly string[];
  /** 用于汇总使用量，不直接写入诊断摘要。 */
  upstreamAttempts?: readonly unknown[];
}
export type DiagnosticFailureClassification = "transient" | "rate_limit" | "user_action";
export interface DiagnosticCluster {
  key: string;
  reason: string | null;
  classification: DiagnosticFailureClassification | null;
  stage: string | null;
  count: number;
  /** 近七天内最新异常记录的时间和已核验站点；不会带字幕标题或正文。 */
  latestAt: number | null;
  latestSiteId: string | null;
  latestProviderName?: string | null;
  latestRecordId?: number;
  /** 白名单安全检索词，点击聚簇时复用既有查询索引筛选。 */
  queryTerm: string;
}
export interface DiagnosticHandle { id: number; generation: number }
export type StoredDiagnostic = DiagnosticRecord & DiagnosticHandle;
export type DiagnosticState = "pending" | "normal" | "abnormal";
export interface ProviderUsageSummary {
  calls: number;
  reportedCalls: number;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
}
export interface DailyUsageRow {
  day: string;
  providerId: string;
  providerName: string | null;
  model: string;
  upstreamCalls: number;
  translatedCues: number;
  cacheHits: number;
  reportedCalls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  inputReportedCalls: number;
  outputReportedCalls: number;
  totalReportedCalls: number;
}
export type ActiveTranslationBlockStage = "waiting_first" | "streaming" | "repairing";
export interface ActiveTranslationBlock {
  blockId: string;
  startMs: number;
  endMs: number;
  expected: number;
  accepted: number;
  stage: ActiveTranslationBlockStage;
  startedAt: number;
  firstLineMs: number | null;
}

/** 仅供设置页按需读取的内存句流，独立于无正文的播放摘要。 */
export interface LiveTranslationCuePreview {
  key: string;
  timeMs: number;
  sourceText: string;
  translatedText: string | null;
  status: "translating" | "repairing" | "ready" | "cached";
}

/** BILAYER_GET_STATE 的无正文播放摘要；只暴露派生状态与安全计数。 */
export interface PlaybackDiagnosticsState {
  source: "site" | "cached" | "ai" | "none";
  cue: { id: string; status: "ready" | "waiting" } | null;
  inFlight: number;
  failure: { classification: DiagnosticFailureClassification; reason: string; batchId?: string } | null;
  retryAt: number | null;
  translatedAheadMs?: number | null;
  providerName?: string | null;
  newTranslatedCues?: number;
  cacheHits?: number;
  playbackHeadMs?: number | null;
  activeBlocks?: readonly ActiveTranslationBlock[];
  avgFirstLineMs?: number | null;
}

/** Plain-object guard shared by extension message boundaries. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isActiveTranslationBlock(value: unknown): value is ActiveTranslationBlock {
  return isRecord(value) && typeof value.blockId === "string" && value.blockId.length > 0
    && isNonNegativeNumber(value.startMs) && isNonNegativeNumber(value.endMs) && value.endMs >= value.startMs
    && isNonNegativeNumber(value.startedAt) && (value.firstLineMs === null || isNonNegativeNumber(value.firstLineMs))
    && Number.isSafeInteger(value.expected) && Number(value.expected) > 0 && Number(value.expected) <= MAX_BLOCK_ITEMS
    && Number.isSafeInteger(value.accepted) && Number(value.accepted) >= 0 && Number(value.accepted) <= Number(value.expected)
    && (value.stage === "waiting_first" || value.stage === "streaming" || value.stage === "repairing");
}

export function isPlaybackDiagnosticsState(value: unknown): value is PlaybackDiagnosticsState {
  if (!isRecord(value) || "liveTranslationPreview" in value || !["site", "cached", "ai", "none"].includes(String(value.source))
      || !Number.isSafeInteger(value.inFlight) || Number(value.inFlight) < 0
      || !(value.retryAt === null || (typeof value.retryAt === "number" && Number.isFinite(value.retryAt)))) return false;
  if (value.cue !== null && (!isRecord(value.cue) || typeof value.cue.id !== "string"
      || (value.cue.status !== "ready" && value.cue.status !== "waiting"))) return false;
  if (value.failure !== null && (!isRecord(value.failure)
      || !["transient", "rate_limit", "user_action"].includes(String(value.failure.classification))
      || typeof value.failure.reason !== "string" || value.failure.reason.length > 100
      || (value.failure.batchId !== undefined && (typeof value.failure.batchId !== "string" || value.failure.batchId.length > 200)))) return false;
  if (value.translatedAheadMs !== undefined && !(value.translatedAheadMs === null
      || (typeof value.translatedAheadMs === "number" && Number.isFinite(value.translatedAheadMs) && value.translatedAheadMs >= 0))) return false;
  if (value.providerName !== undefined && !(value.providerName === null || typeof value.providerName === "string")) return false;
  if (value.newTranslatedCues !== undefined && (!Number.isSafeInteger(value.newTranslatedCues) || Number(value.newTranslatedCues) < 0)) return false;
  if (value.cacheHits !== undefined && (!Number.isSafeInteger(value.cacheHits) || Number(value.cacheHits) < 0)) return false;
  if (value.playbackHeadMs !== undefined && value.playbackHeadMs !== null && !isNonNegativeNumber(value.playbackHeadMs)) return false;
  if (value.avgFirstLineMs !== undefined && value.avgFirstLineMs !== null && !isNonNegativeNumber(value.avgFirstLineMs)) return false;
  if (value.activeBlocks !== undefined) {
    if (!Array.isArray(value.activeBlocks) || value.activeBlocks.length > TRANSLATION_MAX_IN_FLIGHT || !value.activeBlocks.every(isActiveTranslationBlock)) return false;
    const [first, second] = value.activeBlocks;
    if (first && second && (first.startMs > second.startMs || first.blockId === second.blockId)) return false;
  }
  return true;
}
export interface DiagnosticSummary {
  id: IDBValidKey;
  generation: number;
  at: unknown;
  completedAt: unknown;
  state: DiagnosticState;
  url: unknown;
  method: unknown;
  httpStatus: unknown;
  model: unknown;
  task: string | null;
  validated: boolean | null;
  error: unknown;
  errorCode: unknown;
  failure: unknown;
  providerId: string | null;
  providerName: string | null;
  siteId: string | null;
  mediaId: string | null;
  sourceLanguage: string | null;
  targetLanguage: string | null;
  subtitleRange: { firstIndex: number; lastIndex: number; startMs: number; endMs: number } | null;
  durationMs: number | null;
  batchId: string | null;
  attempt: number | null;
  split: boolean | null;
  retryReason: "format" | "untranslated" | null;
  failureCategory: "request" | "format" | "untranslated" | null;
  stage?: string | null;
  classification?: DiagnosticFailureClassification | null;
  acceptedCount?: number | null;
  expectedCount?: number | null;
  firstLineMs?: number | null;
  repairAttempts?: number | null;
  normalizedDropped?: number | null;
  usage?: ProviderUsageSummary | null;
  glossaryMismatchCount?: number | null;
  plotContextChars?: number;
  glossaryMismatchCueIds?: readonly string[];
  cueIds?: readonly string[];
}
export type DiagnosticsFilter = "all" | "normal" | "abnormal";
export interface DiagnosticCounts { all: number; normal: number; abnormal: number; pending: number }
export interface DiagnosticCursor {
  generation: number;
  version: number;
  filter: DiagnosticsFilter;
  search: string;
  limit: number;
  beforeAt: number;
  beforeId: number;
}
export const DIAGNOSTIC_REASONS: Readonly<Record<string, true | undefined>> = {
  items_mismatch: true, translation_not_json: true, envelope_not_json: true, content_missing: true,
  finish_reason: true, untranslated: true, refusal: true, response_too_large: true, http_error: true,
  worker_interrupted: true, cancelled: true, timeout: true, network_error: true, host_permission_missing: true,
  credential_missing: true, provider_missing: true, model_invalid: true, model_not_found: true, endpoint_invalid: true, style_invalid: true,
  ai_disabled: true, storage_unavailable: true, cache_miss: true, annotation_anchor_mismatch: true,
  annotation_text_changed: true, annotation_readings_missing: true, annotation_surface_mismatch: true,
  annotation_reading_invalid: true, annotation_structure_invalid: true, candidate_identity_mismatch: true,
  identity_mismatch: true, selected_spans_overlap: true, candidate_payload_limit: true, candidate_snapshot_invalid: true,
  selection_structure_invalid: true, item_structure_invalid: true, payload_not_json: true, worker_exception: true,
  prepare_timeout: true, first_line_timeout: true, idle_timeout: true, guard_timeout: true,
  response_oversize: true, non_sse_response: true, port_disconnected: true, invalid_block: true,
  body_missing: true, authentication: true, quota: true, rate_limit: true, unavailable: true, context_changed: true,
};
export interface DiagnosticsChanged {
  type: "BILAYER_DIAGNOSTICS_CHANGED";
  generation: number;
  version: number;
  kind: "start" | "finish" | "prune" | "clear";
  changedIds: number[];
}
export interface QueryOptions {
  filter?: unknown;
  search?: unknown;
  limit?: unknown;
  cursor?: unknown;
  view?: unknown;
  ids?: unknown;
  enabled?: boolean;
  preferenceKnown?: boolean;
}
export type DiagnosticExportMode = "shareable" | "raw";
export interface ExportOptions { filter?: unknown; search?: unknown }
export interface DiagnosticExportScope { filter: DiagnosticsFilter; search: string; count: number }
export interface ShareableDiagnosticExportScope { filter: DiagnosticsFilter; hasSearch: boolean; count: number }
export interface ShareableDiagnosticStats {
  glossaryMismatchCount?: number;
  cueCount?: number;
  acceptedCount?: number;
  rejectedCount?: number;
  droppedCount?: number;
  repairAttempts?: number;
  repairedCount?: number;
}
export interface ShareableDiagnosticRecord {
  id: number | string;
  task: string | null;
  status: DiagnosticState;
  stage: string | null;
  reason: string | null;
  errorCode: string | null;
  failureCategory: DiagnosticSummary["failureCategory"];
  validated: boolean | null;
  httpStatus: number | null;
  attempt: number | null;
  split: boolean | null;
  retryReason: DiagnosticSummary["retryReason"];
  startedAt: number | null;
  finishedAt: number | null;
  durationMs: number | null;
  batchKey: string | null;
  siteId: string | null;
  sourceLanguage: string | null;
  targetLanguage: string | null;
  protocol: string | null;
  providerKind: string | null;
  model: string | null;
  endpointOrigin: string | null;
  stats: ShareableDiagnosticStats | null;
}
export interface ShareableDiagnosticSnapshot {
  exportMode: "shareable";
  schemaVersion: 2;
  exportedAt: string;
  scope: ShareableDiagnosticExportScope;
  generation: number;
  version: number;
  records: ShareableDiagnosticRecord[];
}
export interface DiagnosticSnapshot {
  exportMode?: "raw";
  schemaVersion: 2;
  exportedAt: string;
  scope: DiagnosticExportScope;
  generation: number;
  version: number;
  records: Array<DiagnosticSummary & { request: DiagnosticPayloadPart | null; response: DiagnosticPayloadPart | null }>;
}
export type DiagnosticExportRequest = { clientId: string; filter: DiagnosticsFilter; search: string; mode?: DiagnosticExportMode } |
  { clientId: string; cursor: string };
export interface DiagnosticExportChunk {
  ok: true;
  exportMode?: DiagnosticExportMode;
  snapshotId: string;
  offset: number;
  totalChars: number;
  chunk: string;
  nextCursor: string | null;
  schemaVersion: 2;
  generation: number;
  version: number;
  scope: DiagnosticExportScope | ShareableDiagnosticExportScope;
}
export const DIAGNOSTIC_EXPORT_CHUNK_CHARS = 128 * 1024;
