/**
 * [INPUT]: 依赖后台回包类型与服务延迟分档。
 * [OUTPUT]: 提供连接测试文案、失败摘录与模型筛选。
 * [POS]: 服务设置回包到界面文案的纯投影。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import type { BackgroundResult } from "@/lib/runtime";
import { providerLatencyTier, type ProviderLatencyTier } from "../../../../extension/src/aiTiming";

export interface ErrorCopy {
  state: "success" | "warning" | "error";
  /** 主文案键 */
  key: string;
  /** 主文案的 $1 替换值 */
  args?: string[];
}

export interface FailureTrace {
  errorCode: string;
  reason?: string;
  status?: number;
  detail?: string;
  /** 原始正文总字符数；大于 detail.length 时只保留了首尾。 */
  detailTotal?: number;
  /** 探测失败时模型已产出的助手文本与总长度。 */
  text?: string;
  textLength?: number;
  requestCount?: number;
  contentType?: string;
  stream?: boolean;
  fallback?: boolean;
  /** SSE 事件类型（带次数），最多 8 项 */
  events?: string[];
  /** JSON 直出时的顶层字段，最多 12 项 */
  jsonKeys?: string[];
  /** 服务端 JSON 自带的错误信息 */
  message?: string;
  /** 服务端 JSON 自带的 error.code / code */
  providerErrorCode?: string;
  /** 服务端 JSON 自带的 error.type / type */
  providerErrorType?: string;
}

export interface ConnectionTestCopy extends ErrorCopy {
  reasonKey?: string;
  /** 是否算测试通过：三档延迟都通过，失败与缺耗时的成功回包都不通过。 */
  passed: boolean;
  /** 仅在服务端确实回过内容或状态时存在；供失败结果展开查看。 */
  trace?: FailureTrace;
}

function strings(value: unknown, limit: number): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "").slice(0, limit)
    : [];
}

export function failureTraceFrom(result: BackgroundResult | null, fallbackCode: string): FailureTrace | undefined {
  const status = typeof result?.status === "number" ? result.status : undefined;
  const reason = typeof result?.reason === "string" ? result.reason.trim() : "";
  const detail = typeof result?.detail === "string" ? result.detail.trim() : "";
  const events = strings(result?.events, 8);
  const jsonKeys = strings(result?.jsonKeys, 12);
  const contentType = typeof result?.contentType === "string" ? result.contentType : "";
  const message = typeof result?.message === "string" ? result.message.trim() : "";
  const providerErrorCode = typeof result?.providerErrorCode === "string" ? result.providerErrorCode.trim() : "";
  const providerErrorType = typeof result?.providerErrorType === "string" ? result.providerErrorType.trim() : "";
  if (status === undefined && reason === "" && detail === "" && events.length === 0 && jsonKeys.length === 0
    && contentType === "" && message === "" && providerErrorCode === "" && providerErrorType === "") return undefined;
  const requestCount = typeof result?.requestCount === "number" ? result.requestCount : undefined;
  return {
    errorCode: typeof result?.errorCode === "string" ? result.errorCode : fallbackCode,
    ...(reason !== "" ? { reason } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(detail !== "" ? { detail } : {}),
    ...(requestCount !== undefined ? { requestCount } : {}),
    ...(contentType !== "" ? { contentType } : {}),
    ...(typeof result?.stream === "boolean" ? { stream: result.stream } : {}),
    ...(typeof result?.detailTotal === "number" ? { detailTotal: result.detailTotal } : {}),
    ...(typeof result?.text === "string" && result.text.trim() !== "" ? { text: result.text } : {}),
    ...(typeof result?.textLength === "number" ? { textLength: result.textLength } : {}),
    ...(typeof result?.fallback === "boolean" ? { fallback: result.fallback } : {}),
    ...(events.length > 0 ? { events } : {}),
    ...(jsonKeys.length > 0 ? { jsonKeys } : {}),
    ...(message !== "" ? { message } : {}),
    ...(providerErrorCode !== "" ? { providerErrorCode } : {}),
    ...(providerErrorType !== "" ? { providerErrorType } : {}),
  };
}

const ERROR_KEYS: Readonly<Record<string, string>> = {
  auth: "providerErrorAuth",
  rate_limit: "providerErrorRateLimit",
  quota: "providerErrorQuota",
  permission_denied: "providerErrorPermissionDenied",
  headers_unsupported: "providerErrorHeadersUnsupported",
  configuration: "providerErrorConfiguration",
  model_not_found: "providerErrorModelNotFound",
  unavailable: "providerErrorUnavailable",
  invalid_response: "providerErrorInvalidResponse",
};

/** errorCode -> 原因文案键；未知码退回通用失败 */
export function describeProviderError(errorCode: unknown): string {
  return (typeof errorCode === "string" && ERROR_KEYS[errorCode]) || "providerFailGeneric";
}

/** 毫秒按秒显示一位小数；不足 100ms 显示 "< 0.1"，避免误导性的 "0.0 秒"。 */
export function formatLatencySeconds(latencyMs: number): string {
  if (latencyMs < 100) return "< 0.1";
  return (latencyMs / 1000).toFixed(1);
}

const LATENCY_COPY: Readonly<Record<ProviderLatencyTier, { state: "success" | "warning" | "error"; key: string }>> = {
  suitable: { state: "success", key: "providerLatencySuitable" },
  slow: { state: "warning", key: "providerLatencySlow" },
  too_slow: { state: "error", key: "providerLatencyTooSlow" },
};

/** 运行时消息边界：成功回包必须带可用耗时，缺失或非法即无效回包，不能当已完成的测试。 */
function isUsableLatency(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** 连接测试：失败带原因前缀；成功按耗时相对首句等待分三档，三档都算通过（仍可保存）。 */
export function describeConnectionTest(result: BackgroundResult | null): ConnectionTestCopy {
  if (!result?.ok || !isUsableLatency(result.latencyMs)) {
    const trace = failureTraceFrom(result, result?.ok ? "invalid_response" : "unavailable");
    return {
      state: "error",
      key: "providerFailPrefix",
      reasonKey: result?.ok ? "providerErrorInvalidResponse" : describeProviderError(result?.errorCode),
      passed: false,
      ...(trace ? { trace } : {}),
    };
  }
  const tier = providerLatencyTier(result.latencyMs);
  return {
    ...LATENCY_COPY[tier],
    args: [formatLatencySeconds(result.latencyMs)],
    /* 超过首行窗口的模型在真实块里必然超时，测试不能冒充可用。 */
    passed: tier !== "too_slow",
  };
}

/** 模型发现失败的原因键：auth / permission_denied 单列，其余统一“获取模型失败” */
export function describeModelsFailure(errorCode: unknown): string {
  if (errorCode === "auth") return "providerErrorAuth";
  if (errorCode === "permission_denied") return "providerErrorPermissionDenied";
  if (errorCode === "headers_unsupported") return "providerErrorHeadersUnsupported";
  return "providerModelsFailedShort";
}

export type FailureGuidanceAction = "change-model" | "open-ai-settings";

export interface FailureGuidance {
  titleKey: string;
  hintKey: string;
  action?: FailureGuidanceAction;
}

const QUOTA_TOKENS = new Set([
  "insufficient_quota",
  "billing_hard_limit_reached",
  "insufficient_balance",
  "credit_balance_too_low",
  "payment_required",
  "quota_exceeded",
]);
const MODEL_TOKENS = new Set([
  "model_decommissioned",
  "model_deprecated",
  "model_not_found",
  "invalid_model",
  "unsupported_model",
]);
const AUTH_TOKENS = new Set([
  "invalid_api_key",
  "authentication_error",
  "invalid_authentication",
  "unauthorized",
]);
const RATE_LIMIT_TOKENS = new Set([
  "rate_limit_exceeded",
  "too_many_requests",
  "throttling",
]);
const QUOTA_MESSAGE = /insufficient[_ ]?(?:quota|balance|credit)|billing|quota exceeded|out of credit|余额不足/i;
const MODEL_MESSAGE = /decommission|deprecated|does not exist|model[_ ]?not[_ ]?found|no longer supported/i;
const AUTH_MESSAGE = /invalid[_ ]?api[_ ]?key|incorrect api key/i;

/** 将常见 HTTP 状态、错误码及服务商 error.code / error.type / message 映射为直观的根因分类与推荐跳转动作。 */
export function describeFailureGuidance(trace: FailureTrace): FailureGuidance | null {
  const tokens = [trace.providerErrorCode, trace.providerErrorType]
    .filter((value): value is string => typeof value === "string" && value.trim() !== "")
    .map((value) => value.trim().toLowerCase());
  const message = typeof trace.message === "string" ? trace.message : "";
  if (trace.status === 402 || tokens.some((token) => QUOTA_TOKENS.has(token)) || QUOTA_MESSAGE.test(message)) {
    return {
      titleKey: "providerErrorQuota",
      hintKey: "diagnosticsReason_http_error",
      action: "open-ai-settings",
    };
  }
  if (tokens.some((token) => MODEL_TOKENS.has(token)) || MODEL_MESSAGE.test(message)) {
    return {
      titleKey: "providerErrorModelNotFound",
      hintKey: "diagnosticsReason_model_not_found",
      action: "change-model",
    };
  }
  if (tokens.some((token) => AUTH_TOKENS.has(token)) || AUTH_MESSAGE.test(message)) {
    return {
      titleKey: "providerErrorAuth",
      hintKey: "diagnosticsReason_credential_missing",
      action: "open-ai-settings",
    };
  }
  if (tokens.some((token) => RATE_LIMIT_TOKENS.has(token))) {
    return {
      titleKey: "providerErrorRateLimit",
      hintKey: "playbackStatusRateLimitDetail",
      action: "change-model",
    };
  }
  if (trace.status === 401 || trace.errorCode === "auth" || trace.errorCode === "authentication") {
    return {
      titleKey: "providerErrorAuth",
      hintKey: "diagnosticsReason_credential_missing",
      action: "open-ai-settings",
    };
  }
  if (trace.status === 403 || trace.errorCode === "quota") {
    return {
      titleKey: trace.errorCode === "quota" ? "providerErrorQuota" : "providerErrorAuth",
      hintKey: "diagnosticsReason_http_error",
      action: "open-ai-settings",
    };
  }
  if (trace.status === 404 || trace.errorCode === "model_not_found") {
    return {
      titleKey: "providerErrorModelNotFound",
      hintKey: "diagnosticsReason_model_not_found",
      action: "change-model",
    };
  }
  if (trace.status === 429 || trace.errorCode === "rate_limit") {
    return {
      titleKey: "providerErrorRateLimit",
      hintKey: "playbackStatusRateLimitDetail",
      action: "change-model",
    };
  }
  if ((typeof trace.status === "number" && trace.status >= 500 && trace.status < 600)
    || trace.errorCode === "unavailable") {
    return {
      titleKey: "providerErrorUnavailable",
      hintKey: "diagnosticsReason_network_error",
      action: "change-model",
    };
  }
  if (trace.errorCode === "invalid_response") {
    const hintKey = trace.reason === "merged_output"
      ? "serviceTestLogMergedOutput"
      : trace.reason === "incomplete_output"
        ? "serviceTestLogIncompleteOutput"
        : trace.reason === "format_mismatch"
          ? "serviceTestLogFormatMismatch"
          : trace.text ? "serviceTestLogTextNotAccepted" : "serviceTestLogInvalidResponse";
    return {
      titleKey: "providerErrorInvalidResponse",
      hintKey,
      action: "change-model",
    };
  }
  return null;
}

/** 只取字符串模型 id，去重保序 */
export function modelsFromResult(result: BackgroundResult | null): string[] {
  const models = Array.isArray(result?.models) ? (result?.models as unknown[]) : [];
  return [...new Set(models.filter((m): m is string => typeof m === "string" && m.length > 0))];
}

/** 模型搜索：忽略大小写，可选限制展示条数（缺省返回全部匹配），并返回匹配总数。 */
export function filterModels(
  models: readonly string[],
  query: string,
  limit = models.length,
): { shown: string[]; total: number } {
  const needle = query.trim().toLocaleLowerCase();
  const hits = needle ? models.filter((m) => m.toLocaleLowerCase().includes(needle)) : [...models];
  return { shown: hits.slice(0, limit), total: hits.length };
}
