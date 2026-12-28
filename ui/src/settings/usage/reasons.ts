/**
 * [INPUT]: 已脱敏诊断记录与 i18next 翻译器。
 * [OUTPUT]: 诊断状态、异常分类、原因与计数文案。
 * [POS]: 设置诊断列表、详情与聚类共用的原因判定。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import type { TFunction } from "i18next";
import { DIAGNOSTIC_REASONS, type DiagnosticFailureClassification } from "../../../../extension/src/diagnosticsTypes";

export interface DiagnosticRecord {
  id: number | string;
  state?: string;
  validated?: boolean;
  error?: string;
  errorCode?: string;
  failure?: { reason?: string; errorCode?: string; expectedCount?: number; receivedCount?: number | null } | null;
  task?: string;
  failureCategory?: "request" | "format" | "untranslated" | null;
  stage?: string | null;
  classification?: DiagnosticFailureClassification | null;
  acceptedCount?: number | null;
  expectedCount?: number | null;
  firstLineMs?: number | null;
  repairAttempts?: number | null;
  normalizedDropped?: number | null;
  glossaryMismatchCount?: number | null;
  glossaryMismatchCueIds?: readonly string[];
  [field: string]: unknown;
}

export type RecordStatus = "pending" | "normal" | "abnormal";

export function recordStatus(record: DiagnosticRecord): RecordStatus {
  if (record.state === "pending") return "pending";
  if (record.state === "abnormal") return "abnormal";
  const clean = record.validated === true && !record.failure && !record.error && !record.errorCode;
  return clean ? "normal" : "abnormal";
}

/** 行首胶囊的五类结果；无法归类的异常仍显示「异常」，不硬塞进请求/格式/漏译 */
export type RecordBadge = "accepted" | "pending" | "request" | "format" | "untranslated" | "abnormal";

const REQUEST_REASONS: Readonly<Record<string, true | undefined>> = {
  http_error: true, timeout: true, network_error: true, worker_interrupted: true, cancelled: true,
  host_permission_missing: true, credential_missing: true, provider_missing: true, model_invalid: true, model_not_found: true,
  endpoint_invalid: true, style_invalid: true, ai_disabled: true, storage_unavailable: true, cache_miss: true,
  worker_exception: true, prepare_timeout: true, first_line_timeout: true, idle_timeout: true, guard_timeout: true,
  port_disconnected: true, body_missing: true, authentication: true, quota: true, rate_limit: true,
  unavailable: true, context_changed: true,
};
const FORMAT_REASONS: Readonly<Record<string, true | undefined>> = {
  items_mismatch: true, translation_not_json: true, envelope_not_json: true, content_missing: true,
  finish_reason: true, refusal: true, response_too_large: true, response_oversize: true, non_sse_response: true,
  invalid_block: true, identity_mismatch: true,
  selected_spans_overlap: true, selection_structure_invalid: true, item_structure_invalid: true,
  payload_not_json: true, annotation_anchor_mismatch: true, annotation_text_changed: true,
  annotation_readings_missing: true, annotation_surface_mismatch: true, annotation_reading_invalid: true,
  annotation_structure_invalid: true, candidate_identity_mismatch: true, candidate_payload_limit: true,
  candidate_snapshot_invalid: true,
};

/** 后台已给出 failureCategory 时以其为准；翻译记录没有该字段，按原因白名单派生 */
export function recordBadge(record: DiagnosticRecord): RecordBadge {
  const status = recordStatus(record);
  if (status === "pending") return "pending";
  if (status === "normal") return "accepted";
  const category = record.failureCategory;
  if (category === "request" || category === "format" || category === "untranslated") return category;
  const reason = failureInfo(record)?.reason;
  if (reason === "untranslated") return "untranslated";
  if (reason && Object.hasOwn(REQUEST_REASONS, reason)) return "request";
  if (reason && Object.hasOwn(FORMAT_REASONS, reason)) return "format";
  return "abnormal";
}

export function recordBadgeLabel(badge: RecordBadge, t: TFunction): string {
  switch (badge) {
    case "accepted": return t("diagnosticsBadgeAccepted");
    case "pending": return t("diagnosticsPending");
    case "request": return t("diagnosticsBadgeRequest");
    case "format": return t("diagnosticsBadgeFormat");
    case "untranslated": return t("diagnosticsBadgeUntranslated");
    default: return t("diagnosticsAbnormal");
  }
}

export interface FailureInfo {
  reason: string | undefined;
  /** 白名单命中返回 diagnosticsReason_*，否则 diagnosticsReasonUnknown */
  messageKey: string;
  /** invalid_annotation：译文已保留，仅读音被忽略 */
  partialAnnotation: boolean;
  counts: { expected: number; received: number | null } | null;
  /** 内部枚举，仅在详情中展示 */
  codes: string[];
}

function isItemCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

export function failureInfo(record: DiagnosticRecord): FailureInfo | null {
  if (recordStatus(record) !== "abnormal") return null;
  const failure = record.failure ?? {};
  const reason = failure.reason || record.error || failure.errorCode || record.errorCode;
  const known = reason !== undefined && Object.hasOwn(DIAGNOSTIC_REASONS, reason);
  const { expectedCount, receivedCount } = failure;
  const counts = reason === "items_mismatch" && isItemCount(expectedCount)
    && (receivedCount == null || (isItemCount(receivedCount) && receivedCount !== expectedCount))
    ? { expected: expectedCount, received: receivedCount ?? null } : null;
  const codes = [...new Set([failure.errorCode || record.errorCode, reason].filter((c): c is string => Boolean(c)))];
  return {
    reason,
    messageKey: known ? `diagnosticsReason_${reason}` : "diagnosticsReasonUnknown",
    partialAnnotation: failure.errorCode === "invalid_annotation",
    counts,
    codes,
  };
}


export function describeFailureCounts(counts: FailureInfo["counts"], t: TFunction, detail = false): string {
  if (!counts || (counts.received === null && !detail)) return "";
  return t("diagnosticsItemCounts", { count: counts.expected, p1: String(counts.expected), p2: counts.received?.toString() ?? "—" });
}

/** 自然语言原因；详情允许未知实际数并附内部枚举。 */
export function describeFailure(record: DiagnosticRecord, t: TFunction, detail = false): string {
  const info = failureInfo(record);
  if (!info) return "";
  let text = t(info.messageKey);
  if (info.partialAnnotation) text = `${t("diagnosticsAnnotationPartialPrefix")} ${text}`;
  const counts = describeFailureCounts(info.counts, t, detail);
  if (counts) text += ` ${counts}`;
  return detail && info.codes.length ? `${text} (${info.codes.join(" · ")})` : text;
}
