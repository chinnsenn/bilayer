import type { DiagnosticFailureClassification } from "../../../../extension/src/diagnosticsTypes";
import { failureInfo, recordStatus, type DiagnosticRecord } from "./reasons";


export type TimelineStepState = "done" | "active" | "failed" | "skipped";

export interface TimelineStep {
  id: "prepare" | "dispatch" | "firstLine" | "stream" | "repair" | "finish";
  labelKey: string;
  fallback: string;
  state: TimelineStepState;
  meta?: string;
}

const PREPARE_STAGES: Readonly<Record<string, true | undefined>> = {
  read_settings: true, resolve_context: true, identity: true, cache_prepare: true, before_dispatch: true,
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function fmtMs(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  return safe >= 1000 ? `${(safe / 1000).toFixed(1)} s` : `${safe} ms`;
}

/**
 * 从块诊断的 response.block 与摘要时间戳派生阶段时间轴。
 * 非块记录或缺少时间/阶段信息时返回空数组，不编造步骤。
 */
export function stageTimeline(record: DiagnosticRecord): TimelineStep[] {
  const response = asRecord(record.response);
  const block = asRecord(response?.block);
  const timing = asRecord(block?.timing);
  const stage = typeof block?.stage === "string"
    ? block.stage
    : typeof record.stage === "string" ? record.stage : null;
  if (!block && !stage) return [];

  const status = recordStatus(record);
  const startAt = num(block?.at) ?? num(record.at);
  const dispatchedAt = num(timing?.dispatchedAt);
  const firstAcceptedAt = num(timing?.firstAcceptedAt);
  const lastAcceptedAt = num(timing?.lastAcceptedAt);
  const completedAt = num(timing?.completedAt) ?? num(block?.completedAt) ?? num(record.completedAt);
  const repair = asRecord(block?.repair);
  const repairAttempts = num(repair?.attempts) ?? num(record.repairAttempts) ?? 0;
  const repairSkipped = typeof repair?.skipped === "string" ? repair.skipped : null;
  const normalizedDropped = num(block?.normalizedDropped) ?? num(record.normalizedDropped) ?? 0;
  const counts = asRecord(block?.counts);
  const acceptedCount = num(counts?.accepted) ?? num(record.acceptedCount);
  const expectedCount = num(counts?.expected) ?? num(record.expectedCount);
  const outcome = typeof block?.outcome === "string" ? block.outcome : null;
  const failedAtPrepare = status === "abnormal" && (
    record.error === "prepare_timeout"
    || (stage !== null && Object.hasOwn(PREPARE_STAGES, stage) && dispatchedAt === null)
  );

  const steps: TimelineStep[] = [];

  steps.push({
    id: "prepare",
    labelKey: "diagnosticsStagePrepare",
    fallback: "准备",
    state: failedAtPrepare ? "failed" : status === "pending" && dispatchedAt === null ? "active" : "done",
    meta: startAt !== null && dispatchedAt !== null ? fmtMs(dispatchedAt - startAt) : undefined,
  });

  const dispatchFailed = !failedAtPrepare && status === "abnormal" && firstAcceptedAt === null && stage === "dispatched";
  steps.push({
    id: "dispatch",
    labelKey: "diagnosticsStageDispatch",
    fallback: "发送请求",
    state: failedAtPrepare ? "skipped"
      : dispatchFailed ? "failed"
        : dispatchedAt !== null ? "done"
          : status === "pending" ? "active" : "skipped",
  });

  const firstLineMs = num(record.firstLineMs)
    ?? (firstAcceptedAt !== null && (dispatchedAt ?? startAt) !== null ? firstAcceptedAt - (dispatchedAt ?? startAt)! : null);
  const firstLineFailed = !failedAtPrepare && !dispatchFailed && status === "abnormal" && firstAcceptedAt === null
    && (record.error === "first_line_timeout" || outcome === "failed");
  steps.push({
    id: "firstLine",
    labelKey: "diagnosticsStageFirstLine",
    fallback: "首行",
    state: failedAtPrepare || dispatchFailed ? "skipped"
      : firstLineMs !== null ? "done"
        : firstLineFailed ? "failed"
          : status === "pending" && dispatchedAt !== null ? "active" : "skipped",
    meta: firstLineMs !== null ? fmtMs(firstLineMs) : undefined,
  });

  const streamMetaParts: string[] = [];
  if (acceptedCount !== null && expectedCount !== null && expectedCount > 0) {
    streamMetaParts.push(`${acceptedCount}/${expectedCount}`);
  }
  if (normalizedDropped > 0) streamMetaParts.push(`-${normalizedDropped}`);
  const streamDone = firstAcceptedAt !== null || (acceptedCount !== null && acceptedCount > 0);
  steps.push({
    id: "stream",
    labelKey: "diagnosticsStageStream",
    fallback: "流式归一",
    state: failedAtPrepare || dispatchFailed ? "skipped"
      : streamDone ? (status === "abnormal" && repairAttempts === 0 && acceptedCount !== expectedCount ? "failed" : "done")
        : status === "pending" ? "active" : "skipped",
    meta: streamMetaParts.length ? streamMetaParts.join(" · ") : undefined,
  });

  if (repairAttempts > 0 || repairSkipped) {
    const recovered = Array.isArray(repair?.recoveredIds) ? repair.recoveredIds.length : 0;
    const requested = Array.isArray(repair?.requestedIds) ? repair.requestedIds.length : 0;
    const repairMeta = repairSkipped
      ? repairSkipped
      : requested > 0 ? `${recovered}/${requested}` : `×${repairAttempts}`;
    steps.push({
      id: "repair",
      labelKey: "diagnosticsStageRepair",
      fallback: "补全修复",
      state: repairSkipped ? "skipped" : repair?.exhausted === true ? "failed" : "done",
      meta: repairMeta,
    });
  }

  const totalMs = num(record.durationMs)
    ?? (startAt !== null && completedAt !== null ? completedAt - startAt : null)
    ?? (startAt !== null && lastAcceptedAt !== null ? lastAcceptedAt - startAt : null);
  steps.push({
    id: "finish",
    labelKey: "diagnosticsStageFinish",
    fallback: status === "normal" ? "完成" : status === "pending" ? "等待结束" : "异常结束",
    state: status === "normal" ? "done" : status === "pending" ? "active" : "failed",
    meta: totalMs !== null ? fmtMs(totalMs) : undefined,
  });

  return steps;
}

export interface RemediationAction {
  targetGroup: "ai" | "subtitles";
  titleKey: string;
  titleFallback: string;
  actionKey: string;
  actionFallback: string;
}

const AI_CONFIG_REASONS: Readonly<Record<string, true | undefined>> = {
  authentication: true, credential_missing: true, provider_missing: true, model_invalid: true,
  endpoint_invalid: true, quota: true, ai_disabled: true, style_invalid: true, configuration: true,
};

export function remediationAction(record: DiagnosticRecord): RemediationAction | null {
  if (recordStatus(record) !== "abnormal") return null;
  const info = failureInfo(record);
  const codes = new Set([
    info?.reason,
    ...(info?.codes ?? []),
    typeof record.error === "string" ? record.error : undefined,
    typeof record.errorCode === "string" ? record.errorCode : undefined,
  ].filter((value): value is string => Boolean(value)));

  if (codes.has("host_permission_missing")) {
    return {
      targetGroup: "ai",
      titleKey: "diagnosticsFixSiteTitle",
      titleFallback: "当前站点缺少访问权限，需要重新授权后才能请求翻译。",
      actionKey: "diagnosticsFixSiteAction",
      actionFallback: "前往检查站点授权",
    };
  }
  for (const code of codes) {
    if (Object.hasOwn(AI_CONFIG_REASONS, code)) {
      return {
        targetGroup: "ai",
        titleKey: "diagnosticsFixAiTitle",
        titleFallback: "此异常属于服务配置、凭据或额度问题，自动重试不会解决。",
        actionKey: "diagnosticsFixAiAction",
        actionFallback: "前往 AI 翻译检查服务",
      };
    }
  }
  if (record.classification === "user_action") {
    return {
      targetGroup: "ai",
      titleKey: "diagnosticsFixAiTitle",
      titleFallback: "此异常需要调整服务配置或权限后才会恢复。",
      actionKey: "diagnosticsFixAiAction",
      actionFallback: "前往 AI 翻译检查服务",
    };
  }
  return null;
}

export function classificationTone(
  classification: DiagnosticFailureClassification | null | undefined,
): "error" | "warning" | "neutral" {
  if (classification === "user_action") return "error";
  if (classification === "rate_limit") return "warning";
  return "neutral";
}

export function classificationLabelKey(
  classification: DiagnosticFailureClassification | null | undefined,
): [string, string] | null {
  if (classification === "user_action") return ["diagnosticsClassUserAction", "需介入"];
  if (classification === "rate_limit") return ["diagnosticsClassRateLimit", "限流冷却"];
  if (classification === "transient") return ["diagnosticsClassTransient", "自动恢复"];
  return null;
}

const STAGE_LABEL_MAP: Record<string, [string, string]> = {
  read_settings: ["diagnosticsStage_read_settings", "读取设置"],
  resolve_context: ["diagnosticsStage_resolve_context", "解析上下文"],
  identity: ["diagnosticsStage_identity", "计算缓存身份"],
  cache_prepare: ["diagnosticsStage_cache_prepare", "准备缓存"],
  before_dispatch: ["diagnosticsStage_before_dispatch", "发送前检查"],
  dispatched: ["diagnosticsStage_dispatched", "等待模型响应"],
  repair_prepare: ["diagnosticsStage_repair_prepare", "准备补全修复"],
};

export function stageLabelKey(stage: string | null | undefined): [string, string] | null {
  if (!stage) return null;
  return STAGE_LABEL_MAP[stage] ?? null;
}
